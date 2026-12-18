import type { Preview } from '../runtime.ts'
import { setShopLabels, type ShopLabel } from '../center/shops.ts'
import { dailyReport } from './host-performance/daily.ts'
import { dailyDraft } from './host-performance/DailyMessage.tsx'
import { timeStamp } from './host-performance/display.ts'
import type { Slot } from './host-performance/workbooks.ts'
import type { Hour } from './host-performance/roi.ts'
import type { Batch } from './operations/model.ts'
import { shopDocument } from './operations/ShopMessage.tsx'
import { combinedDocument } from './operations/CombinedMessage.tsx'

type Source = {date:string; shifts:Slot[]; hours:Hour[]; batch:Batch; labels?:ShopLabel[]}
export type DailyPreview = Preview & {kind:'bundle'; period:'day'; date:string}

// 与手动预览共用组件，日期由服务端决定，不读取当前浏览器的模板和日期。
export function renderDaily({date,shifts,hours,batch,labels}:Source):DailyPreview {
  if (labels) setShopLabels(labels)
  if (batch.start!==date || batch.end!==date || hours.some(hour=>hour.date!==date)) {
    throw new Error('定时日报的数据必须来自昨天。')
  }
  const report=dailyReport(shifts,hours,date,date,'calendar')
  const source='最近采集 '+timeStamp(report.collectedAt)
  const draft=dailyDraft(report,source)
  if (draft.status!=='ready') throw new Error(draft.message)
  if (report.total.matched!==report.total.minutes || report.conflicts) {
    throw new Error('昨天的主播排班存在重叠或明细缺失，已停止推送。')
  }
  const combined=combinedDocument(shopDocument(batch,'day'), {report,source,warning:'',draft},'day')
  return {date,kind:'bundle',period:'day',name:combined.filename,images:combined.images!,
    bytes:new TextEncoder().encode(combined.html)}
}
