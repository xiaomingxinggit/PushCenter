import type {Period,Range} from '../../center/common.ts'
import type {PddBatch} from './model.ts'

export type PddJob={
  id:string
  range?:Range
  manualRange?:Range
  state:'idle'|'running'|'stopping'|'done'|'failed'|'stopped'
  message:string
  completed:number
  total:number
}
export type PddRequest={date:string;period:Period;endDate?:string}
export interface PddRuntime {
  list():Promise<{batches:PddBatch[];unreadable:string[]}>
  status():Promise<PddJob>
  open?(shop?:string):Promise<PddJob>
  collect(input:PddRequest):Promise<PddJob>
  stop(id:string):Promise<PddJob>
  importBatch(raw:unknown):Promise<void>
}
export function samePdd(job:PddJob|undefined,range:Range) {
  return job?.range?.start===range.start && job.range.end===range.end
}
