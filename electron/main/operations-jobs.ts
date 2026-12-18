import { randomUUID } from 'node:crypto'
import { shortStore } from '../../src/center/shops.ts'
import { rangeFor } from '../../src/modules/operations/model.ts'
import { inProgress, type Job, type Request } from '../../src/modules/operations/runtime.ts'
import type { Range } from '../../src/center/common.ts'
import type { OperationsArchive } from './operations-archive.ts'

type Driver = (range: Range, signal: AbortSignal, progress: (message: string, completed: number, retained?: string[]) => void) => Promise<unknown>

export class OperationJobs {
  private job: Job = { state: 'idle', id: '', completed: 0, message: '' }
  private cancel?: AbortController
  private pending?: Promise<void>
  private archive: Pick<OperationsArchive, 'save'>
  private driver: Driver
  private retained: string[] = []

  constructor(archive: Pick<OperationsArchive, 'save'>, driver: Driver) {
    this.archive = archive
    this.driver = driver
  }

  view() {
    const job = { ...this.job }
    if (!inProgress(job) && this.retained.length) {
      const names = this.retained.map(shortStore).join('、')
      job.message += ' ' + names + '的验证窗口已保留，可手动关闭。'
    }
    return job
  }
  hasVerificationWindow() { return this.retained.length > 0 }
  settled() { return this.pending }

  start(input: unknown) {
    if (inProgress(this.job)) throw new Error('已有运营采集正在进行。')
    const { date, period } = (input ?? {}) as Request
    const range = typeof date === 'string' && rangeFor(date, period)
    if (!range) throw new Error('请选择有效日期，最晚统计到北京时间昨天。')
    this.cancel = new AbortController()
    this.retained = []
    this.job = { id: randomUUID(), range, completed: 0, state: 'running', message: '准备三店采集' }
    this.pending = this.run(range, this.cancel.signal)
    return this.view()
  }

  stop(id: unknown) {
    if (this.job.id !== id || this.job.state !== 'running') throw new Error('任务状态已变化，请刷新进度。')
    this.job.state = 'stopping'
    this.job.message = '正在停止采集'
    this.cancel?.abort()
    return this.view()
  }

  private async run(range: Range, signal: AbortSignal) {
    try {
      const batch = await this.driver(range, signal, (message, completed, retained) => {
        if (retained) this.retained = retained
        if (!signal.aborted) Object.assign(this.job, { message, completed })
      })
      signal.throwIfAborted()
      this.job.state = 'saving'
      this.job.message = '保存三店数据'
      await this.archive.save(batch, range)
      Object.assign(this.job, { state: 'done', message: '三店数据已更新。', completed: 3 })
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      this.job.state = signal.aborted ? 'stopped' : 'failed'
      this.job.message = signal.aborted ? '采集已停止，保留上次归档。'
        : /^[\u4e00-\u9fff]/.test(text) && !/https?:|[\\\r\n]/i.test(text) ? text : '采集未完成，请检查登录、网络和本机目录。'
    } finally { this.cancel = undefined }
  }
}
