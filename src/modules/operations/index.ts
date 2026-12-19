import type { Draft, PushModule } from '../../center/catalog.ts'
import { OperationsProvider } from './session.tsx'
import { OperationsWorkspace } from './Workspace.tsx'
import { periods, titles } from './model.ts'
import { shopDocument } from './ShopMessage.tsx'
import { combinedDocument } from './CombinedMessage.tsx'
import type { Period } from '../../center/common.ts'
import { useStudioDocument } from '../host-performance/index.ts'
import { useOperations } from './session.tsx'
import { rangeFor, type Report } from './model.ts'
import { span } from './display.ts'

type ShopResult = Exclude<Draft, {status:'ready'}> | { status: 'ready'; report: Report; draft: Extract<Draft, {status:'ready'}> }

export function useShopDocument(date: string, period: Period): ShopResult {
  const data = useOperations()
  const range = rangeFor(date, period)
  if (!range) return { status: 'empty', message: '请选择已结束的统计日期，最晚统计到北京时间昨天。' }
  if (data.busy || data.loading) return { status:'loading', message:'正在读取三家店的成交概览。' }
  if (data.error) return { status:'error', message:data.error }
  const batch = data.find(range)
  if (!batch) return { status: 'empty', message: '请在运营汇总采集 ' + span(range) + ' 的三店成交概览。' }
  const { job } = data
  if (job?.range?.start === range.start && job.range.end === range.end && (job.state === 'failed' || job.state === 'stopped')) {
    return { status:'error', message: '本次采集未完成，旧数据已保留。请重新采集再生成报告。' }
  }
  return shopDocument(batch,period)
}

export function useCombined(date: string, period: Period): Draft {
  const store = useShopDocument(date, period)
  const range = rangeFor(date, period)
  const host = useStudioDocument(date, period)
  if (store.status !== 'ready') return store
  if (host.status !== 'ready') return { ...host, message: '主播业绩  ' + host.message }
  if (!range) return { status:'empty', message:'请选择有效日期。' }
  return combinedDocument(store,host,period)
}

export const operations: PushModule = {
  id: 'operations',
  name: '运营汇总',
  Provider: OperationsProvider,
  Workspace: OperationsWorkspace,
  templates: [
    ...periods.map(period => ({
      id: 'shop-' + period, name: '抖店运营' + titles[period], dateLabel: '报告日期', scope: 'shop' as const, period,
      useDraft(date: string) {
        const shop = useShopDocument(date, period)
        return shop.status === 'ready' ? shop.draft : shop
      },
    })),
    ...periods.map(period => ({
      id: period, name: '组合' + titles[period], dateLabel: '报告日期', scope: 'bundle' as const, period,
      useDraft: (date: string) => useCombined(date, period),
    })),
  ],
}
