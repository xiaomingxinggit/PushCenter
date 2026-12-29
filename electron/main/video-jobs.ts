import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { clean, rangeFor, type Range } from '../../src/center/common.ts'
import { sameVideo, type VideoJob, type VideoRequest } from '../../src/modules/video/runtime.ts'
import type { VideoArchive } from './video-archive.ts'
import type { CollectorConfig } from './local-service.ts'
import { isAccountRestoreFailure } from './collection.ts'
import { collectionRanges, collectionView, manualRangeFor } from './manual-collection.ts'

export type VideoDriver=(range:Range, signal:AbortSignal, progress:(text:string,completed:number)=>void)=>Promise<unknown>

export class VideoJobs {
  private archive:VideoArchive
  private collect:VideoDriver
  private job:VideoJob
  private controller?:AbortController
  accountRestoreError?:Error
  finished=Promise.resolve()

  constructor(archive:VideoArchive,config:CollectorConfig) {
    this.archive=archive
    this.job={id:'',state:'idle',message:'',completed:0,total:archive.targets.length}
    this.collect=(...args)=>{
      config.onAutomation?.('video',args[1])
      const driver:VideoDriver=config.adapters?.video ?? createRequire(import.meta.url)
        (join(config.appDir,'electron/collector/video.cjs')).createVideoCollector(join(config.appData,'PushCenter'),config.browser,archive.targets)
      return driver(...args)
    }
  }

  get busy() {return !!this.controller}
  view() {return collectionView(this.job)}

  start(input:unknown) {
    if (this.busy) throw new Error('已有千川视频素材采集正在进行。')
    const request=(input??{}) as VideoRequest
    const {date,period}=request
    const manualRange=manualRangeFor(request)
    const range=typeof date==='string' && rangeFor(date,period)
    if (!range) throw new Error('请选择已结束的报告日期和周期。')
    this.controller=new AbortController()
    this.accountRestoreError=undefined
    this.job={id:randomUUID(),range,state:'running',message:'正在核对千川账户',completed:0,total:this.archive.targets.length}
    if (manualRange) this.job.manualRange=manualRange
    this.finished=this.run(range,this.controller.signal)
    return this.view()
  }

  stop(id:unknown) {
    if (this.job.id!==id || this.job.state!=='running') throw new Error('任务状态已变化，请刷新进度。')
    this.job.state='stopping'
    this.job.message='正在停止视频素材采集'
    this.controller?.abort()
    return this.view()
  }

  usable(range:Range) {
    if (sameVideo(this.job,range) && this.job.state!=='done') return
    return this.archive.read(range)
  }

  private async run(range:Range,signal:AbortSignal) {
    const job=this.job
    try {
      for (const part of collectionRanges(range,job.manualRange)) {
        signal.throwIfAborted()
        Object.assign(job,{range:part,completed:0,message:'正在核对千川账户'})
        const result=await this.collect(part,signal,(message,completed)=>{
          if (!signal.aborted && job.state==='running') Object.assign(job,{message:clean(message),completed})
        })
        signal.throwIfAborted()
        this.archive.save(result,part)
      }
      Object.assign(job,{state:'done',completed:job.total,message:'已更新各千川账户的推商品卡和推直播间素材排名。'})
    } catch (e) {
      const message=e instanceof Error ? clean(e.message) : ''
      job.state=signal.aborted?'stopped':'failed'
      if (isAccountRestoreFailure(e)) this.accountRestoreError=e
      job.message=signal.aborted&&!this.accountRestoreError?'视频素材采集已停止，保留上次归档。':
        /^[\u4e00-\u9fff]/.test(message) && !/https?:|[\\/]/i.test(message) ? message : '视频素材采集失败，请检查登录及账户权限。'
    } finally {this.controller=undefined}
  }
}
