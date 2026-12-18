import { useMemo } from 'react'
import type { Draft, PushModule } from '../../center/catalog.ts'
import { HostProvider, useHostData } from './session.tsx'
import { Workspace } from './Workspace.tsx'
import { dailyReport } from './daily.ts'
import { dailyDraft } from './DailyMessage.tsx'
import { addDays, periods, rangeFor, titles, type Period } from '../../center/common.ts'
import { timeStamp } from './display.ts'

type HostResult = Exclude<Draft, { status: 'ready' }> |
  { status: 'ready'; report: ReturnType<typeof dailyReport>; source: string; warning: string }

function useHostReport(date: string, end: string) {
  const { roster, hours, archive, files, busy, pending, error, failedSources, state } = useHostData()
  return useMemo<HostResult>(() => {
    if (busy) return { status: 'loading', message: busy }
    if (pending) return { status: 'loading', message: '千川采集尚未结束，请在主播业绩中查看进度或继续采集。' }
    if (!roster.name || !hours.length) {
      if (error) return { status: 'error', message: error }
      return { status: 'empty', message: '请在主播业绩中添加排班表和千川小时明细。' }
    }
    const report = dailyReport(roster.slots, hours, date, end, 'calendar')
    const manualHours = report.shops.some(shop => files[shop.store] && shop.matched)
    const usesArchive = report.shops.some(shop => !files[shop.store])
    const source = roster.manual || manualHours ? '含手动导入数据'
      : report.collectedAt ? '最近采集 ' + timeStamp(report.collectedAt) : '本机归档'
    const stopped = state?.state === 'stopped' && state.completed < 3 && state.start <= end && state.end >= date
    const warning = [
      failedSources.roster && '排班更新失败，沿用上次的排班。',
      report.shops.some(shop => failedSources[shop.store]) && '明细导入失败，沿用上次的明细。',
      usesArchive && failedSources.archive && '归档读取失败，沿用上次成功读取的数据。',
      usesArchive && failedSources.collection && '采集未能启动，使用已有归档。',
      usesArchive && stopped && '采集已停止，未完成的店铺使用已有归档。',
      usesArchive && archive.warning && '部分归档无法读取，请核对数据。',
    ].filter(Boolean).join('')
    return { status: 'ready', report, source, warning }
  }, [date, end, roster, hours, archive, files, busy, pending, error, failedSources, state])
}

export function useStudioDocument(date: string, period: Period) {
  const range = period === 'day' ? { start: date, end: date } : rangeFor(date, period)
  const host = useHostReport(range?.start ?? date, range?.end ?? date)
  if (!range) return { status: 'empty' as const, message: '请选择已有完整业务日的周期。' }
  if (host.status !== 'ready') return host
  const draft = dailyDraft(host.report, host.source, host.warning, period)
  return draft.status === 'ready' ? { ...host, draft } : draft
}

export const hostPerformance: PushModule = {
  id: 'host-performance',
  name: '主播业绩',
  Provider: HostProvider,
  Workspace,
  templates: periods.map(period => ({
    id: period === 'day' ? 'daily' : period, name: '主播业绩' + titles[period], dateLabel: titles[period] + '日期',
    scope: 'studio', period,
    useDraft(date: string) {
      const studio = useStudioDocument(date, period)
      return studio.status === 'ready' ? studio.draft : studio
    },
  })),
}
