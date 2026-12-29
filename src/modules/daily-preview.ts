import type { Preview } from '../runtime.ts'
import type { Picture } from '../center/attachments.ts'
import type { Draft } from '../center/catalog.ts'
import { addDays, calendarDays, periodRange, type Period } from '../center/common.ts'
import { setShopLabels, type ShopLabel } from '../center/shops.ts'
import { dailyReport, requireRosterDate } from './host-performance/daily.ts'
import { dailyDraft } from './host-performance/DailyMessage.tsx'
import { timeStamp } from './host-performance/display.ts'
import type { Slot } from './host-performance/workbooks.ts'
import type { Hour } from './host-performance/roi.ts'
import { douyinReport, type Batch } from './operations/model.ts'
import { douyinDocument } from './operations/DouyinMessage.tsx'
import type { DouyinGoal } from './operations/goals.ts'
import type { DouyinHighlights } from './operations/highlights.ts'
import { shopDocument } from './operations/ShopMessage.tsx'
import { parseVideoBatch, type VideoBatch, type VideoTarget } from './video/model.ts'
import { videoDocument } from './video/VideoMessage.tsx'
import { parsePddBatch, type PddBatch } from './pdd/model.ts'
import { pddDocument } from './pdd/PddMessage.tsx'

type Source = {date:string; period?:Period; labels?:ShopLabel[]} & (
  {kind:'studio'; shifts:Slot[]; hours:Hour[]; restDays?:string[]} | {kind:'shop'; batch:Batch}
  | {kind:'douyin'; batches:Batch[];goal?:DouyinGoal;highlights?:DouyinHighlights}
  | {kind:'video';batch:VideoBatch;targets?:VideoTarget[]}
  | {kind:'pdd';batch:PddBatch;shops:string[];previous?:PddBatch}
)
export type DailyPreview = Preview & {kind:Picture; period:Period; date:string}

// 与手动预览共用组件，日期由服务端决定，不读取当前浏览器的模板和日期。
export function renderDaily(input:Source):DailyPreview {
  const {date,kind,labels,period='day'}=input
  const range=periodRange(date,period)
  if (range.end!==date) throw new Error('定时报表必须使用完整的自然周期。')
  if (labels) setShopLabels(labels)
  let draft:Draft
  if (kind==='shop') {
    if (input.batch.start!==range.start || input.batch.end!==range.end) throw new Error('运营数据与定时周期不符。')
    draft=shopDocument(input.batch,period).draft
  } else if (kind==='douyin') {
    draft=douyinDocument(douyinReport(input.batches,range,period),period,input.goal,undefined,input.highlights)
  } else if (kind==='video') {
    draft=videoDocument(parseVideoBatch(input.batch,range,input.targets),period)
  } else if (kind==='pdd') {
    const batch=parsePddBatch(input.batch,range,input.shops)
    let previous:PddBatch|undefined
    if (period==='day' && input.previous) {
      const day=addDays(range.start,-1)
      previous=parsePddBatch(input.previous,{start:day,end:day},batch.shops.map(item=>item.shop))
    }
    draft=pddDocument(batch,period,previous)
  } else if (kind==='studio') {
    for (const day of calendarDays(range)) requireRosterDate(day,input.shifts,input.restDays)
    if (input.hours.some(hour=>hour.date<range.start || hour.date>range.end)) throw new Error('千川数据与定时周期不符。')
    const report=dailyReport(input.shifts,input.hours,range.start,range.end,'calendar')
    draft=dailyDraft(report,'最近采集 '+timeStamp(report.collectedAt),'',period)
    if (report.total.matched!==report.total.minutes || report.conflicts) {
      throw new Error('本期主播排班存在重叠或明细缺失，已停止推送。')
    }
  } else throw new Error('请选择有效的报告类型。')
  if (draft.status!=='ready') throw new Error(draft.message)
  return {date,kind,period,name:draft.filename,images:draft.images ?? [],bytes:new TextEncoder().encode(draft.html)}
}
