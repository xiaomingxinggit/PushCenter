import type { Period, Range } from '../../center/common.ts'
import type { Batch } from './model.ts'

export type Job = {
  id: string
  range?: Range
  state: 'idle' | 'preparing' | 'running' | 'stopping' | 'saving' | 'done' | 'stopped' | 'failed'
  message: string
  completed: number
}
export type Request = { date: string; period: Period }
export interface OperationsRuntime {
  list(): Promise<{ batches: Batch[]; unreadable: string[] }>
  status(): Promise<Job>
  collect(request: Request): Promise<Job>
  stop(id: string): Promise<Job>
}

export function inProgress(job?: Job) {
  return job?.state === 'preparing' || job?.state === 'running' || job?.state === 'stopping' || job?.state === 'saving'
}
