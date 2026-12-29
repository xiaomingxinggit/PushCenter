import { randomUUID } from 'node:crypto'
import type { BatchResult, PictureBatch } from '../../src/runtime.ts'
import type { DailyPreview } from '../../src/modules/daily-preview.ts'
import type { LocalStore } from './local-store.ts'
import type { LocalConfig } from './local-service.ts'
import type { registerHostPerformance } from './host-performance.ts'
import type { OperationJobs } from './operations-jobs.ts'
import type { VideoJobs } from './video-jobs.ts'
import type { PddJobs } from './pdd.ts'
import type { Prepare } from './daily-task.ts'
import { parsePreview, type ReportOriginal } from './delivery.ts'
import { shopLabels } from '../../src/center/shops.ts'
import { addDays, calendarDays, periodRange, type Period, type Range } from '../../src/center/common.ts'
import type { Hour } from '../../src/modules/host-performance/roi.ts'
import type { Slot } from '../../src/modules/host-performance/workbooks.ts'
import { requireRosterDate } from '../../src/modules/host-performance/daily.ts'
import { douyinTrendRanges } from '../../src/modules/operations/model.ts'

type Host = Awaited<ReturnType<typeof registerHostPerformance>>
type Sender = (request:DailyPreview & PictureBatch, capture:LocalConfig['capture'],
  progress:(count:number)=>void, beforeSubmit:()=>void) => Promise<BatchResult>

type Roster = {shifts:Slot[];restDays?:string[]}

async function collectStudio({collection:host,syncDaily}:Host,date:string,signal:AbortSignal,roster?:Roster) {
  if (roster) {
    requireRosterDate(date,roster.shifts,roster.restDays)
    host.start({start:date,end:date},'calendar')
  } else {
    const {shifts,restDays}=await syncDaily(date,signal)
    roster={shifts,restDays}
  }
  const {id}=host.view()
  const cancel=()=>{
    const current=host.view()
    if (current.id===id && (current.state==='running' || current.state==='paused')) host.stop(id)
  }
  if (signal.aborted) cancel()
  signal.addEventListener('abort',cancel,{once:true})
  try {
    await host.finished
    if (host.view().id===id && host.accountRestoreError) throw host.accountRestoreError
    signal.throwIfAborted()
    const current=host.view()
    if (current.id!==id) throw new Error('采集任务已更换，取消本轮定时发送。')
    if (current.state!=='completed' || current.completed!==3 || current.start!==date || current.end!==date) {
      throw new Error('千川未完成三店采集。'+current.message)
    }
    return roster
  } finally {
    signal.removeEventListener('abort',cancel)
    // 仅清理本轮自动采集的未完成进度，手工任务仍可恢复。
    if (host.view().id===id && host.view().state==='paused') {
      host.stop(id)
      await host.finished
    }
  }
}

async function studioData(db:LocalStore,host:Host,range:Range,signal:AbortSignal) {
  const shifts:Slot[]=[],hours:Hour[]=[],restDays:string[]=[]
  let roster:Roster|undefined
  for (const date of calendarDays(range)) {
    signal.throwIfAborted()
    let saved=db.studioDay(date)
    if (!saved) {
      const started=Date.now()
      roster=await collectStudio(host,date,signal,roster)
      saved=db.saveRosterDay(date,started,roster)
    }
    shifts.push(...saved.shifts)
    hours.push(...saved.hours)
    if (saved.rest) restDays.push(date)
  }
  return {shifts,hours,restDays}
}

async function collectShop(operations:OperationJobs,range:Range,period:Period,source:'shop'|'douyin',signal:AbortSignal) {
  const {id}=operations.start({date:range.end,period,source})
  let detach!:()=>void
  const detached=new Promise<void>(resolve=>{detach=resolve})
  const cancel=()=>{
    const current=operations.view()
    if (current.id!==id || current.state!=='running') return
    // 过期后仍允许用户完成已打开的人工验证，结果仅用于本地归档。
    if (signal.reason?.name==='TimeoutError' && operations.hasVerificationWindow()) detach()
    else operations.stop(id)
  }
  signal.addEventListener('abort',cancel,{once:true})
  try {
    await Promise.race([operations.settled(),detached])
    signal.throwIfAborted()
    const current=operations.view()
    if (current.id!==id) throw new Error('采集任务已更换，取消本轮定时发送。')
    if (current.state!=='done' || current.completed!==3 || current.range?.start!==range.start || current.range.end!==range.end) {
      throw new Error('抖店未完成三店采集。'+current.message)
    }
  } finally {signal.removeEventListener('abort',cancel)}
}

// 视频组和拼多多都按完整区间采集，不能累加每天的排名、人数或比率。
type PeriodJobs<Batch> = {
  usable(range:Range):Batch|undefined
  start(input:{date:string;period:Period}):{id:string}
  view():{id:string;state:string;message:string}
  stop(id:string):unknown
  finished:Promise<void>
  accountRestoreError?:Error
}

async function periodData<Batch>(jobs:PeriodJobs<Batch>,range:Range,period:Period,signal:AbortSignal,label:string) {
  const saved=jobs.usable(range)
  if (saved) return saved
  const {id}=jobs.start({date:range.end,period})
  const cancel=()=>{
    const job=jobs.view()
    if (job.id===id && job.state==='running') jobs.stop(id)
  }
  signal.addEventListener('abort',cancel,{once:true})
  try {
    await jobs.finished
    if (jobs.view().id===id && jobs.accountRestoreError) throw jobs.accountRestoreError
    signal.throwIfAborted()
    const job=jobs.view()
    if (job.id!==id || job.state!=='done') throw new Error(label+'采集未完成。'+job.message)
    const batch=jobs.usable(range)
    if (!batch) throw new Error('本轮'+label+'不完整，未生成报告。')
    return batch
  } finally { signal.removeEventListener('abort',cancel) }
}

export function prepareDaily(config:Required<Pick<LocalConfig,'capture'|'renderDaily'>> & {reportOriginal:ReportOriginal}, db:LocalStore, host:Host,
  operations:OperationJobs, videos:VideoJobs, pdd:PddJobs, send:Sender):Prepare {
  return async (date,signal,kind,period) => {
    signal.throwIfAborted()
    const range=periodRange(date,period)
    if (range.end!==date) throw new Error('只能发送已结束的完整自然周期。')
    const started=Date.now()
    const labels=shopLabels()
    let report:DailyPreview
    if (kind==='studio') {
      const data=await studioData(db,host,range,signal)
      report=config.renderDaily({kind,date,period,labels,...data})
    } else if (kind==='video') {
      const batch=await periodData(videos,range,period,signal,'千川视频素材')
      report=config.renderDaily({kind,date,period,labels,batch,targets:db.video.targets})
    } else if (kind==='pdd') {
      const batch=await periodData(pdd,range,period,signal,'拼多多经营数据')
      report=config.renderDaily({kind,date,period,...pdd.archive.reportData(batch,period)})
    } else if (kind==='douyin') {
      const dates=calendarDays(range)
      if (dates.some(day=>!db.tradeBatch({start:day,end:day}))) await collectShop(operations,range,period,kind,signal)
      const batches=dates.map(day=>db.dailyBatch(day,0))
      // 上月月初起覆盖跨月周、前一日和长短月的完整比较期。只读已有归档。
      const {previous}=douyinTrendRanges(range.end)
      for (const day of calendarDays({start:previous.start,end:addDays(range.start,-1)})) {
        try {
          const saved=db.tradeBatch({start:day,end:day})
          if (saved) batches.push(saved)
        } catch { continue }
      }
      const goal=db.listDouyinGoals().find(g=>g.month===range.end.slice(0,7))
      const highlights=db.getDouyinHighlights()
      report=config.renderDaily({kind,date,period,labels,batches,goal,highlights})
    } else {
      const saved=db.tradeBatch(range)
      if (!saved) await collectShop(operations,range,period,kind,signal)
      const batch=saved??db.tradeBatch(range,started)
      if (!batch) throw new Error('三店数据不完整，未生成运营报告。')
      report=config.renderDaily({kind,date,period,labels,batch})
    }
    if (report.date!==date || report.period!==period || report.kind!==kind) throw new Error('生成的报告日期或类型有误。')
    const preview=parsePreview(report,config.reportOriginal)
    const {html}=preview.images[0]
    signal.throwIfAborted()
    const picture=await config.capture(html,preview.layout)
    return (targets,progress,beforeSubmit)=>send({...report,...targets,batchId:randomUUID(),formats:[kind]},async source=>{
      if (source!==html) throw new Error('报告图片与本轮数据不符。')
      return picture
    },progress,beforeSubmit)
  }
}
