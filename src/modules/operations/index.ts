import type { Draft, PushModule } from '../../center/catalog.ts'
import { OperationsProvider, useOperations } from './session.tsx'
import { DouyinDailyWorkspace, OperationsWorkspace } from './Workspace.tsx'
import { periods, rangeFor, titles, type Report } from './model.ts'
import { shopDocument } from './ShopMessage.tsx'
import { douyinDocument } from './DouyinMessage.tsx'
import { douyinRange, type Period } from '../../center/common.ts'
import { sameCollection } from './runtime.ts'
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
  if (job && sameCollection(job,range,'shop') && (job.state === 'failed' || job.state === 'stopped')) {
    return { status:'error', message: '本次采集未完成，旧数据已保留。请重新采集再生成报告。' }
  }
  return shopDocument(batch,period)
}

export const operations: PushModule = {
  id: 'operations',
  name: '运营汇总',
  Provider: OperationsProvider,
  Workspace: OperationsWorkspace,
  templates: periods.map(period => ({
    id: 'shop-' + period, name: '抖店运营' + titles[period], dateLabel: '报告日期', scope: 'shop' as const, period,
    useDraft(date: string) {
      const shop = useShopDocument(date, period)
      return shop.status === 'ready' ? shop.draft : shop
    },
  })),
}

export const douyinDaily: PushModule = {
  id: 'douyin-daily',
  name: '抖音每日数据',
  Workspace: DouyinDailyWorkspace,
  templates: periods.map(period=>({
    id:'douyin-'+period, name:'抖音数据'+titles[period], dateLabel:'报告日期', scope:'douyin' as const, period,
    useDraft(date:string):Draft {
      const data=useOperations()
      const range=douyinRange(date,period)
      if (!range) return {status:'empty',message:'请选择有效日期，最晚统计到北京时间昨天。'}
      if (data.busy || data.loading || data.douyinSettingsPending) return {status:'loading',message:'正在读取三店数据。'}
      const error=data.error || data.goalError || data.highlightsError
      if (error) return {status:'error',message:error}
      const {job}=data
      if (job && period==='day' && sameCollection(job,range,'douyin') &&
          (job.state==='failed' || job.state==='stopped')) {
        return {status:'error',message:'本次采集未完成，请重新采集后再生成报告。'}
      }
      const {report,missing,goal}=data.douyin(range,period)
      if (!report) return {status:'empty',message:span(range)+' 缺少 '+missing.length+' 天的三店明细，请先采集。'}
      return douyinDocument(report,period,goal,data.monthLayout,data.highlights)
    },
  })),
}
