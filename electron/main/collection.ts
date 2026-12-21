import { randomUUID } from 'node:crypto'
import { addDays, clean, stores, todayShanghai, validDay, type Range, type Snapshot, type Store } from '../../src/modules/host-performance/roi.ts'
import type { Archive } from './archive.ts'

const shutdown = Symbol('service shutdown')
export function isAccountRestoreFailure(error:unknown):error is Error & {code:'QIANCHUAN_RESTORE_FAILED'} {
  return error instanceof Error && 'code' in error && error.code==='QIANCHUAN_RESTORE_FAILED'
}
type RecordStore = Pick<Archive, 'save' | 'checkpoint' | 'pending'>

export function collectionRange(range: Range, today = todayShanghai()) {
  if (!range || !validDay(range.start) || !validDay(range.end) || range.start > range.end || range.start > today
    || Date.parse(range.end) - Date.parse(range.start) > 30 * 86400000) throw new Error('采集仅支持截至今天的日、周或月。')
  return { type: 'performance', startDate: range.start, endDate: range.end < today ? addDays(range.end, 1) : today }
}

type Job = ReturnType<typeof collectionRange>
type Checkpoint = { id: string; job: Job; pending: Store[]; scheduled?:boolean }
type State = 'idle' | 'running' | 'paused' | 'stopping' | 'stopped' | 'completed'
export type Driver = {
  collect(job: Job, pending: Store[], signal: AbortSignal,
    progress: (text: string, waiting?: boolean, shop?: Store, warning?: boolean) => void,
    save: (snapshot: Snapshot) => Promise<void>): Promise<void>
}

export class PerformanceCollection {
  private archive: RecordStore
  private driver: Driver
  private task?: Checkpoint
  private state: State = 'idle'
  private message = ''
  private warning = ''
  private waiting = false
  private shop = ''
  private controller?: AbortController
  accountRestoreError?:Error
  finished = Promise.resolve()

  constructor(archive: RecordStore, driver: Driver) {
    this.archive = archive
    this.driver = driver
  }

  async restore() {
    const saved = await this.archive.pending<Checkpoint>().catch(() => {
      this.warning = '无法恢复采集进度，已保留现有业绩，可重新采集。'
      return null
    })
    if (!saved) return
    const { startDate, endDate } = saved.job ?? {}
    if (typeof saved.id !== 'string' || !saved.id || saved.job?.type !== 'performance' ||
      !validDay(startDate) || !validDay(endDate) || startDate > endDate
      || endDate > todayShanghai() || Date.parse(endDate) - Date.parse(startDate) >= 32 * 86400000
      || !Array.isArray(saved.pending) || new Set(saved.pending).size !== saved.pending.length
      || !saved.pending.every(shop => stores.includes(shop))) {
      this.warning = '采集进度无效，已忽略。请重新采集。'
      return
    }
    if (!saved.pending.length) return this.clear('completed')
    // 定时采集需重新获取同一轮的三店数据，不能沿用中断的店铺快照。
    if (saved.scheduled === true) return this.clear('stopped')
    this.task = saved
    this.state = 'paused'
    this.message = '上次采集中断，可从未完成的店铺继续。'
  }

  view() {
    return {
      id: this.task?.id ?? '', state: this.state, message: this.message, waiting: this.waiting, warning: this.warning,
      shop: this.shop, completed: this.task ? stores.length - this.task.pending.length : 0,
      start: this.task?.job.startDate ?? '', end: this.task?.job.endDate ?? '',
    }
  }

  start(range: Range, boundary: 'shift' | 'calendar' = 'shift', scheduled=boundary==='calendar') {
    if (['running', 'stopping', 'paused'].includes(this.state)) throw new Error('已有采集任务，请先继续或停止。')
    const job = collectionRange(range)
    // 日报按自然日截断跨夜班，采集也限定到当日 24 点。
    if (boundary === 'calendar' && range.end < job.endDate) job.endDate = range.end
    this.task = { id: randomUUID(), job, pending: [...stores], ...(scheduled ? {scheduled:true} : {}) }
    return this.run(this.task)
  }

  resume(id: string) {
    if (this.state !== 'paused' || !this.task || this.task.id !== id) throw new Error('采集任务已变化。')
    return this.run(this.task)
  }

  interrupt() {
    if (this.state === 'running') this.controller?.abort(shutdown)
  }

  stop(id: string) {
    if (!this.task || this.task.id !== id || !['running', 'paused'].includes(this.state)) throw new Error('采集任务已变化。')
    const paused = this.state === 'paused'
    this.state = 'stopping'
    this.waiting = false
    this.message = '正在停止采集'
    if (paused) this.finished = this.clear('stopped')
    else this.controller?.abort()
    return this.view()
  }

  private async clear(state: 'completed' | 'stopped') {
    try { await this.archive.checkpoint(null) }
    catch { this.warning = '请检查本地数据目录的写入权限。' }
    this.state = state
    this.waiting = false
    this.message = state === 'completed' ? '三店采集完成' :
      '采集已停止，已完成 ' + this.view().completed + '/3 店，未完成的店铺仍使用已有的旧归档。请核对登录店铺。'
    this.shop = ''
  }

  private run(task: Checkpoint) {
    this.state = 'running'
    this.accountRestoreError=undefined
    this.warning = ''
    this.waiting = false
    this.shop = ''
    this.message = '正在打开千川采集页面'
    this.controller = new AbortController()
    this.finished = this.execute(task, this.controller.signal)
    return this.view()
  }

  private async execute(task: Checkpoint, signal: AbortSignal) {
    try {
      await this.archive.checkpoint(task)
      signal.throwIfAborted()
      await this.driver.collect(task.job, [...task.pending], signal, (message, waiting, shop, warning) => {
        if (signal.aborted) return
        if (warning) { this.warning = clean(message); return }
        if (this.waiting && waiting === undefined) return
        this.message = clean(message)
        this.waiting = Boolean(waiting)
        this.shop = shop ?? ''
      }, async snapshot => {
        signal.throwIfAborted()
        const { startDate, endDate } = task.job
        if (!task.pending.includes(snapshot.shop as Store) || snapshot.data.startDate !== startDate
          || snapshot.data.endDate !== endDate) throw new Error('返回的店铺或区间与采集任务不符。')
        await this.archive.save(snapshot)
        task.pending = task.pending.filter(shop => shop !== snapshot.shop)
        await this.archive.checkpoint(task)
      })
      signal.throwIfAborted()
      if (task.pending.length) throw new Error('部分店铺未完成，请继续采集。')
      await this.clear('completed')
    } catch (error) {
      if (isAccountRestoreFailure(error)) {
        this.accountRestoreError=error
        if (signal.aborted) this.warning=clean(error.message)
      }
      if (signal.reason === shutdown) {
        this.state = 'paused'
        this.waiting = false
        this.message = '服务已中断，可继续采集剩余店铺。'
        return
      }
      if (signal.aborted) return this.clear('stopped')
      this.state = 'paused'
      this.waiting = false
      this.message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
        ? clean(error.message) : '采集暂停，请检查浏览器连接和本地存储。'
    }
  }
}
