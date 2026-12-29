import type { Period, Range } from '../../center/common.ts'
import type { VideoBatch } from './model.ts'

export type VideoJob = {
  id:string
  range?:Range
  manualRange?:Range
  state:'idle'|'running'|'stopping'|'done'|'failed'|'stopped'
  message:string
  completed:number
  total:number
}
export type VideoRequest = {date:string;period:Period;endDate?:string}
export interface VideoRuntime {
  list():Promise<{batches:VideoBatch[];unreadable:string[]}>
  status():Promise<VideoJob>
  collect(input:VideoRequest):Promise<VideoJob>
  stop(id:string):Promise<VideoJob>
}

export function sameVideo(job:VideoJob|undefined,range:Range) {
  return job?.range?.start===range.start && job.range.end===range.end
}
