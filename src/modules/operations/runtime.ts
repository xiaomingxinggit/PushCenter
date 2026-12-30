import type { Period, Range } from '../../center/common.ts'
import type { DouyinPictureScale } from '../../center/attachments.ts'
import type { DouyinGoal } from './goals.ts'
import type { DouyinHighlights } from './highlights.ts'
import type { Batch } from './model.ts'

export type Job = {
  id: string
  range?: Range
  manualRange?: Range
  source?: Request['source']
  state: 'idle' | 'preparing' | 'running' | 'stopping' | 'saving' | 'done' | 'stopped' | 'failed'
  message: string
  completed: number
}
export type Request = { date: string; period: Period; source?:'shop'|'douyin'; endDate?:string }
export function sameCollection(job:Job, range:Range, source:NonNullable<Request['source']>) {
  return job.range?.start===range.start && job.range.end===range.end &&
    (range.start===range.end || job.source===source)
}

export interface OperationsRuntime {
  list(): Promise<{ batches: Batch[]; unreadable: string[] }>
  listGoals(): Promise<DouyinGoal[]>
  saveGoal(goal: DouyinGoal): Promise<DouyinGoal>
  getHighlights(): Promise<DouyinHighlights>
  saveHighlights(value: DouyinHighlights): Promise<DouyinHighlights>
  getPictureScale(): Promise<DouyinPictureScale>
  savePictureScale(value: DouyinPictureScale): Promise<DouyinPictureScale>
  status(): Promise<Job>
  collect(request: Request): Promise<Job>
  stop(id: string): Promise<Job>
}

export function inProgress(job?: Job) {
  return job?.state === 'preparing' || job?.state === 'running' || job?.state === 'stopping' || job?.state === 'saving'
}
