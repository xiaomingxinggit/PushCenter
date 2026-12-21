import {join} from 'node:path'
import type {IpcMainEvent,IpcMainInvokeEvent,WebContents} from 'electron'
import type {OverlayList,OverlaySample} from '../../../src/center/assistant.ts'
import {OverlayArchive,type OverlayAnalyzer,type OverlayDecision} from './overlay-archive.ts'
import {checkPageURL} from './mcp.ts'

const keep:OverlayDecision={sampleId:0,action:'keep'}
const failed='遮罩样本写入失败，已保留弹窗。请检查本机存储空间和目录权限。'

export class OverlayMonitor {
  readonly preload:string
  analyze:OverlayAnalyzer=async()=>null
  private directory:string
  private archive?:OverlayArchive
  private error?:string
  private closed=false

  constructor(directory:string,root:string) {
    this.directory=directory
    this.preload=join(root,'electron','collector','overlay-preload.cjs')
  }

  private store() {
    if (this.closed) throw new Error('浏览器已关闭。')
    return this.archive??=new OverlayArchive(this.directory,(data,signal)=>this.analyze(data,signal))
  }

  list(before?:number):OverlayList {
    try {return {...this.store().list(before),error:this.error}}
    catch {return {samples:[],more:false,total:0,error:'无法读取遮罩样本，请检查本机存储。'}}
  }

  exportSamples(path:string) {return this.store().exportSamples(path)}

  bind(wc:WebContents,source:()=>OverlaySample['source'],verification:(visible:boolean)=>void,blocked:(visible:boolean)=>void) {
    let document=new AbortController()
    let captcha=false
    const setCaptcha=(visible:boolean)=>{
      if (visible===captcha) return
      captcha=visible
      verification(visible)
    }
    const pending=new Map<number,{id:string;timer:NodeJS.Timeout}>()
    const finish=(sampleId:number,id:string,outcome:unknown)=>{
      const item=pending.get(sampleId)
      if (!item || item.id!==id) return
      try {
        if (!this.archive?.finish({sampleId,id,outcome})) return
      } catch {this.error='未能记录遮罩处理结果，请检查本机存储。'}
      clearTimeout(item.timer)
      pending.delete(sampleId)
    }
    const leave=()=>{
      document.abort()
      document=new AbortController()
      for (const [sampleId,{id}] of pending) finish(sampleId,id,'gone')
    }
    wc.on('did-start-navigation',event=>{if (event.isMainFrame) leave()})
    const clear=()=>{blocked(false);setCaptcha(false)}
    wc.on('did-navigate',clear)
    wc.on('render-process-gone',()=>{leave();clear()})
    wc.once('destroyed',leave)
    wc.on('preload-error',()=>{this.error='网页遮罩检测未能启动，请重新打开此页。'})
    const trusted=(event:IpcMainInvokeEvent|IpcMainEvent)=>!this.closed && !wc.isDestroyed() &&
      event.sender===wc && event.senderFrame===wc.mainFrame && wc.getURL().startsWith('https://')
    // 提醒人工验证不依赖模型、网络或样本库。不会通过这个入口模拟滑动或关闭验证。
    wc.ipc.on('overlay:verification',(event,visible)=>{
      if (trusted(event) && typeof visible==='boolean') setCaptcha(visible)
    })
    wc.ipc.on('overlay:blocked',(event,visible)=>{
      if (trusted(event) && typeof visible==='boolean') blocked(visible)
    })
    // 每个 WebContents 只处理自身隔离 preload 的消息。导航即作废该文档的所有待执行指令。
    wc.ipc.handle('overlay:detect',async(event,raw):Promise<OverlayDecision>=>{
      if (!trusted(event)) return keep
      const {signal}=document
      const id=raw?.id
      try {
        const site=new URL(wc.getURL()).hostname
        const archive=this.store()
        let protectedPage=captcha
        try {checkPageURL(wc)} catch {protectedPage=true}
        const decision=await archive.detect({site,source:source()},protectedPage?{...raw,guard:'auth'}:raw,signal)
        const {sampleId}=decision
        if (signal.aborted || !trusted(event)) {
          archive.finish({sampleId,id,outcome:'gone'})
          return keep
        }
        if (this.error===failed) this.error=undefined
        const timer=setTimeout(()=>finish(sampleId,id,'failed'),8000)
        pending.set(sampleId,{id,timer})
        return captcha?{sampleId,action:'keep'}:decision
      } catch {
        this.error=failed
        return keep
      }
    })
    wc.ipc.on('overlay:outcome',(event,info)=>{
      if (trusted(event)) finish(info?.sampleId,info?.id,info?.outcome)
    })
  }

  close() {
    this.closed=true
    this.archive?.close()
  }
}
