import type { WebContents } from 'electron'
import type { ConnectOverCDPTransport } from 'playwright-core'
import { attachTaskPointer } from './task-pointer.ts'

type Command = { id:number; method:string; params?:Record<string,unknown>; sessionId?:string }
type Target = { contents:WebContents; id:string; sessionId:string; pointer?:ReturnType<typeof attachTaskPointer> }

// Electron 的 debugger 连接单个页面。只向本次 Playwright 任务公布自己的页面和弹窗，
// 不打开调试端口，也不枚举应用主窗口、其他店铺或用户手动打开的登录页。
export class PageTransport implements ConnectOverCDPTransport {
  onmessage?: (message:object)=>void
  onclose?: (reason?:string)=>void
  private root:WebContents
  private targets = new Map<string,Target>()
  private sessions = new Map<string,Target>()
  private closed = false
  private reading:boolean

  constructor(root:WebContents,reading=false) {
    this.root = root
    this.reading=reading
    root.debugger.attach('1.3')
  }

  async attach(contents:WebContents, opener?:WebContents) {
    const remote = contents.debugger
    if (opener) remote.attach('1.3')
    const {targetInfo} = await remote.sendCommand('Target.getTargetInfo')
    if (this.closed || contents.isDestroyed()) return
    const id:string = targetInfo.targetId
    const sessionId = 'view-' + contents.id
    const target = {contents,id,sessionId,pointer:this.reading ? undefined : attachTaskPointer(contents)}
    this.targets.set(id,target)
    this.sessions.set(sessionId,target)
    const openerId = opener && this.sessions.get('view-' + opener.id)?.id
    const forward=(_event:unknown,method:string,params:object,child?:string)=>{
      // 快照不需要网页控制台。避免 MCP 将页面错误或控制台输出写成日志。
      if (this.reading && /^(?:Runtime\.(?:consoleAPICalled|exceptionThrown)|Log\.|Network\.)/.test(method)) return
      if (!child && !this.closed) this.onmessage?.({method,params,sessionId})
    }
    remote.on('message',forward)
    remote.once('detach', () => {
      target.pointer?.close()
      remote.off('message',forward)
      this.targets.delete(id)
      this.sessions.delete(sessionId)
      if (!this.closed) this.onmessage?.({method:'Target.detachedFromTarget',params:{sessionId,targetId:id}})
    })
    this.onmessage?.({method:'Target.attachedToTarget',params:{
      sessionId, waitingForDebugger:false,
      targetInfo:{...targetInfo, type:'page', browserContextId:targetInfo.browserContextId || 'shop', openerId},
    }})
  }

  private async dispatch({method,params,sessionId}:Command) {
    if (this.closed) throw new Error('采集页面已关闭。')
    if (sessionId) {
      const target = this.sessions.get(sessionId)
      if (!target) throw new Error('找不到采集页面。')
      // 仅显式接管本任务的 WebContents。转发页级自动附加会接管无关的子目标，
      // 且在 Electron 42 加载罗盘登录页时触发原生 TargetHandler::AutoAttach 崩溃。
      if (method==='Target.setAutoAttach') return {}
      // 用户选择何时查看页面，后台切换计划不能抢走主界面焦点。
      if (method==='Page.bringToFront') return {}
      const result=await target.contents.debugger.sendCommand(method,params)
      if (method==='Input.dispatchMouseEvent' && params && !this.closed) target.pointer?.show(params)
      return result
    }
    if (method==='Browser.getVersion' || method==='Target.getTargetInfo') {
      return this.root.debugger.sendCommand(method)
    }
    if (method==='Target.setAutoAttach') {
      await this.attach(this.root)
      return {}
    }
    if (method==='Target.closeTarget') {
      const target = this.targets.get(String(params?.targetId))
      target?.contents.close()
      return {success:!!target}
    }
    throw new Error('不支持此浏览器操作。')
  }

  send(raw:object) {
    const command = raw as Command
    const {id,sessionId} = command
    void this.dispatch(command).then(
      result => this.onmessage?.({id,sessionId,result}),
      error => this.onmessage?.({id,sessionId,error:{code:-32000,message:String(error.message)}}),
    )
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const {contents} of this.targets.values()) {
      if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
    }
    if (!this.root.isDestroyed() && this.root.debugger.isAttached()) this.root.debugger.detach()
    this.onclose?.()
  }
}
