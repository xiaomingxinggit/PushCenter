import { randomUUID } from 'node:crypto'
import type { Contact, BatchResult } from '../../src/runtime.ts'
import type { DailyPreview } from '../../src/modules/daily-preview.ts'
import type { LocalStore } from './local-store.ts'
import type { LocalConfig } from './local-service.ts'
import type { registerHostPerformance } from './host-performance.ts'
import type { OperationJobs } from './operations-jobs.ts'
import type { Prepare } from './daily-task.ts'
import { parsePreview } from './delivery.ts'
import { shopLabels } from '../../src/center/shops.ts'

type Host = Awaited<ReturnType<typeof registerHostPerformance>>
type Sender = (request:DailyPreview & {batchId:string; contacts:Contact[]; formats:string[]},
  capture:LocalConfig['capture'], progress:(count:number)=>void, beforeSubmit:()=>void) => Promise<BatchResult>

export function prepareDaily(config:Required<Pick<LocalConfig,'capture'|'renderDaily'>>, db:LocalStore, {collection:host,syncDaily}:Host,
  operations:OperationJobs, send:Sender):Prepare {
  return async (date,signal) => {
    const started=Date.now()
    const saved=await syncDaily(date,signal)
    const hostId=host.view().id
    const shopId=operations.view().id
    let detach!:()=>void
    const detached=new Promise<void>(resolve=>{detach=resolve})
    const cancel=()=>{
      const h=host.view(), s=operations.view()
      if (h.id===hostId && (h.state==='running' || h.state==='paused')) host.stop(hostId)
      if (s.id===shopId && s.state==='running') {
        // 错过发送时段后保留已进入人工验证的采集，只更新本地归档。
        if (signal.reason?.name==='TimeoutError' && operations.hasVerificationWindow()) detach()
        else operations.stop(shopId)
      }
    }
    if (signal.aborted) cancel()
    signal.addEventListener('abort',cancel,{once:true})
    try {
      await Promise.all([host.finished,Promise.race([operations.settled(),detached])])
      signal.throwIfAborted()
      const h=host.view(), s=operations.view()
      if (h.id!==hostId || s.id!==shopId) throw new Error('采集任务已更换，取消本轮定时发送。')
      if (h.state!=='completed' || h.completed!==3 || h.start!==date || h.end!==date) {
        throw new Error('千川未完成三店采集。'+h.message)
      }
      if (s.state!=='done' || s.completed!==3 || s.range?.start!==date || s.range.end!==date) {
        throw new Error('抖店未完成三店采集。'+s.message)
      }
    } finally {
      signal.removeEventListener('abort',cancel)
      // 只清理本轮自动采集的未完成进度，手工任务保留原来的恢复能力。
      if (host.view().id===hostId && host.view().state==='paused') {
        host.stop(hostId)
        await host.finished
      }
    }
    const report=config.renderDaily({date, shifts:saved.shifts, labels:shopLabels(), ...db.dailySources(date,started)})
    if (report.date!==date || report.period!=='day' || report.kind!=='bundle') throw new Error('生成的日报日期有误。')
    const preview=parsePreview(report)
    const pictures=new Map<string,Buffer>()
    for (const image of preview.images) {
      signal.throwIfAborted()
      pictures.set(image.html,await config.capture(image.html))
    }
    return (contacts,progress,beforeSubmit)=>send({...report,contacts,batchId:randomUUID(),formats:['studio','shop']},async html=>{
      const data=pictures.get(html)
      if (!data) throw new Error('日报图片与本轮数据不符。')
      return data
    },progress,beforeSubmit)
  }
}
