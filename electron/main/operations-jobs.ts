import { randomUUID } from 'node:crypto'
import { shortStore } from '../../src/center/shops.ts'
import { dailyTrade, rangeFor } from '../../src/modules/operations/model.ts'
import { inProgress, type Job, type Request } from '../../src/modules/operations/runtime.ts'
import { douyinRange, type Range } from '../../src/center/common.ts'
import type { OperationsArchive } from './operations-archive.ts'
import { collectionRanges, collectionView, manualRangeFor } from './manual-collection.ts'

type Driver = (range: Range, signal: AbortSignal, progress: (message: string, completed: number, retained?: string[]) => void) => Promise<unknown>
type Archive = Pick<OperationsArchive, 'save'|'summary'>

export class OperationJobs {
  private job: Job = { state: 'idle', id: '', completed: 0, message: '' }
  private cancel?: AbortController
  private pending?: Promise<void>
  private archive: Archive
  private driver: Driver
  private retained: string[] = []

  constructor(archive: Archive, driver: Driver) {
    this.archive = archive
    this.driver = driver
  }

  view() {
    const job = collectionView(this.job)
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
    const request = (input ?? {}) as Request
    const { date, period, source='shop' } = request
    if (source!=='shop' && source!=='douyin') throw new Error('请选择有效的抖店报告。')
    const manualRange = manualRangeFor(request)
    const range = typeof date === 'string' && (source==='douyin' ? douyinRange(date, period) : rangeFor(date, period))
    if (!range) throw new Error('请选择有效日期，最晚统计到北京时间昨天。')
    this.cancel = new AbortController()
    this.retained = []
    this.job = { id: randomUUID(), range, source, completed: 0, state: 'running', message: '准备采集三店成交概览' }
    if (manualRange) this.job.manualRange = manualRange
    this.pending = this.run(range, this.cancel.signal, source==='douyin' && period!=='day')
    return this.view()
  }

  stop(id: unknown) {
    if (this.job.id !== id || this.job.state !== 'running') throw new Error('任务状态已变化，请刷新进度。')
    this.job.state = 'stopping'
    this.job.message = '正在停止采集'
    this.cancel?.abort()
    return this.view()
  }

  private async run(range: Range, signal: AbortSignal, fillDays:boolean) {
    try {
      const ranges=fillDays ? dailyTrade((await this.archive.summary()).batches,range).missing
        .map(date=>({start:date,end:date})) : collectionRanges(range,this.job.manualRange)
      for (const [i,part] of ranges.entries()) {
        signal.throwIfAborted()
        if (this.job.manualRange) Object.assign(this.job,{range:part,completed:0,message:'准备采集三店成交概览'})
        const prefix=fillDays ? '补采 '+(i+1)+'/'+ranges.length+' '+part.start+'　' : ''
        const batch = await this.driver(part, signal, (message, completed, retained) => {
          if (retained) this.retained = retained
          if (!signal.aborted) Object.assign(this.job, { message:prefix+message, completed })
        })
        signal.throwIfAborted()
        if (i===ranges.length-1) this.job.state = 'saving'
        this.job.message = prefix+'保存三店数据'
        await this.archive.save(batch, part)
      }
      signal.throwIfAborted()
      const message = fillDays ? '自然日数据已齐，补采 '+ranges.length+' 天。' :
        range.start===range.end ? '三店数据已更新，运营汇总和抖音每日数据共用本次采集。' : '三店数据已更新。'
      Object.assign(this.job, { state: 'done', message, completed: 3 })
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      this.job.state = signal.aborted ? 'stopped' : 'failed'
      this.job.message = signal.aborted ? '采集已停止，保留上次归档。'
        : /^[\u4e00-\u9fff]/.test(text) && !/https?:|[\\\r\n]/i.test(text) ? text : '采集未完成，请检查登录、网络和本机目录。'
    } finally { this.cancel = undefined }
  }
}
