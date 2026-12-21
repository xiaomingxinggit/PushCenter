import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AssistantModel, AssistantRuntime, AssistantStatus, AssistantMessage, AssistantTask, PageSnapshot } from './assistant.ts'
import type { ShopTab } from './browser.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'
import { AssistantProgress, TaskHistory } from './AssistantProgress.tsx'
import { OverlaySamples } from './OverlaySamples.tsx'

type Entry = AssistantMessage & {url?:string; shared?:string; log?:string[]; failed?:boolean}
type Conversation = {input:string;history:Entry[]}
type Request = {kind:'read'|'ask'; id?:string}
const errorText=(reason:unknown)=>reason instanceof Error?clean(reason.message):'助手操作失败，请重试。'
const display=(s:string)=>s.replace(/\u00b7/g,' ')

export function KeySettings({api,status,update,close}:{
  api:AssistantRuntime; status?:AssistantStatus; update:(state:AssistantStatus)=>void; close:()=>void
}) {
  const key=useRef<HTMLInputElement>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [deleting,setDeleting]=useState(false)
  async function change(remove:boolean) {
    if(busy) return
    setBusy(true)
    setError('')
    const input=key.current!
    const secret=input.value.trim()
    input.value=''
    try {
      update(await (remove?api.clearKey():api.setKey(secret)))
      close()
    } catch(reason) {setError(errorText(reason))}
    finally {setBusy(false)}
  }
  return <form className="ai-settings" onSubmit={e=>{e.preventDefault();void change(false)}}>
    <label>DeepSeek API 密钥
      <input type="password" ref={key} autoComplete="off" required minLength={12} maxLength={256}
        disabled={busy||!status?.available} placeholder={status?.configured?'输入新密钥以替换':'以后再填也可以'}/>
    </label>
    <p>{status?.available?'由系统加密保存在本机，不包含在导出的配置中。':'系统加密不可用，暂时无法保存密钥。'}</p>
    {status?.available && typeof api.samples==='function' && <p>
      保存密钥后，检测到弹窗或遮罩时会先在本机归档，再将脱敏摘要发给 DeepSeek 自动分析。仅问答模式下也会分析。
    </p>}
    <div>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={busy||!status?.available}>保存密钥</button>
    </div>
    {status?.configured && <button type="button" className="plain" disabled={busy}
      onClick={()=>deleting?void change(true):setDeleting(true)}>{deleting?'确认删除本机密钥':'删除密钥'}</button>}
    {error && <p role="alert">{error}</p>}
  </form>
}

export function AssistantPanel({api,tab,openPage,visible,suspend,onTask}:{
  api:AssistantRuntime; tab?:ShopTab; openPage:(url:string)=>void; visible:boolean; suspend:boolean
  onTask:(state?:AssistantTask['state'])=>void
}) {
  const [status,setStatus]=useState<AssistantStatus>()
  const [settings,setSettings]=useState(false)
  const [snapshot,setSnapshot]=useState<PageSnapshot>()
  const supported=typeof api.task==='function' && typeof api.control==='function'
  const [mode,setMode]=useState<'agent'|'chat'>(supported?'agent':'chat')
  const [sessions,setSessions]=useState<Record<'agent'|'chat',Conversation>>({
    agent:{input:'',history:[]},chat:{input:'',history:[]},
  })
  const {history,input}=sessions[mode]
  const agent=mode==='agent'
  const [model,setModel]=useState<AssistantModel>('deepseek-flash')
  const [busy,setBusy]=useState<Request>()
  const [error,setError]=useState('')
  const [share,setShare]=useState(false)
  const chat=useRef<HTMLDivElement>(null)
  const activeRequest=useRef<Request>(undefined)
  const activeLog=useRef<string[]>([])
  const selected=useRef(false)
  const current=snapshot && snapshot.id===tab?.id && snapshot.revision===tab?.revision ? snapshot : undefined
  const readable=tab?.source==='manual' && !tab.loading && !tab.error && !!tab.host
  const ready=status?.configured && status.available
  useEffect(()=>{
    let active=true
    void window.desktopRuntime?.preferences?.read().then(p=>{
      if(active && !selected.current)setModel(p.assistantModel)
    },()=>{})
    void api.status().then(s=>{if(active)setStatus(s)},e=>{if(active)setError(errorText(e))})
    return ()=>{
      active=false
      const request=activeRequest.current
      activeRequest.current=undefined
      if (request?.id) void api.control({id:request.id,action:'cancel'}).catch(()=>{})
      else if (request) void api.cancel().catch(()=>{})
    }
  },[api])
  useEffect(()=>{
    // 跨页查看采集时保留当前作业，返回后由用户继续后续步骤。收起侧栏仍可操作当前网页。
    const request=activeRequest.current
    if (!suspend || !request?.id) return
    void api.control({id:request.id,action:'pause'}).catch(reason=>{
      if (activeRequest.current===request) setError(errorText(reason))
    })
  },[api,suspend])
  useEffect(()=>{setShare(false);setSnapshot(undefined)},[tab?.id,tab?.revision])
  useEffect(()=>{if(!visible)setSettings(false)},[visible])
  useEffect(()=>{
    const area=chat.current
    if (!area || !visible) return
    area.scrollTop=area.scrollHeight
    if (!busy?.id) return
    // 确认区展开会缩短对话区。只在用户仍停留在底部时跟随当前问题。
    let atEnd=true, end=area.scrollHeight-area.clientHeight
    const remember=()=>{
      if (area.scrollHeight-area.clientHeight===end) atEnd=area.scrollTop>=end-1
    }
    const resize=new ResizeObserver(()=>{
      end=area.scrollHeight-area.clientHeight
      if(atEnd) area.scrollTop=end
    })
    area.addEventListener('scroll',remember)
    resize.observe(area)
    return ()=>{resize.disconnect();area.removeEventListener('scroll',remember)}
  },[history,busy,visible])

  function edit(patch:Partial<Conversation>) {
    setSessions(prev=>({...prev,[mode]:{...prev[mode],...patch}}))
  }
  function switchMode(next:'agent'|'chat') {
    if (next===mode || activeRequest.current) return
    setMode(next)
    setShare(false)
    setError('')
  }
  function start(request:Request) {
    activeRequest.current=request
    activeLog.current=[]
    setBusy(request)
    setError('')
    if (request.id) onTask('running')
  }
  function finish(request:Request) {
    if (activeRequest.current!==request) return
    activeRequest.current=undefined
    setBusy(undefined)
    if (request.id) onTask()
  }
  async function read() {
    if(!tab||activeRequest.current||!readable) return
    const request:Request={kind:'read'}
    start(request)
    setSnapshot(undefined)
    try {
      const page=await api.snapshot(tab.id)
      if (activeRequest.current===request) setSnapshot(page)
    } catch(reason) {if(activeRequest.current===request)setError(errorText(reason))}
    finally {finish(request)}
  }
  async function stopChat() {
    const request=activeRequest.current
    if (!request || request.id) return
    try {await api.cancel()}
    catch(reason) {if(activeRequest.current===request)setError(errorText(reason))}
  }

  async function ask(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const message=input.trim()
    if(activeRequest.current||!message||!ready) return
    const request:Request={kind:'ask',id:agent?crypto.randomUUID():undefined}
    let log:string[]|undefined
    const page=!agent && share && readable && tab ? tab : undefined
    const question:Entry={role:'user',content:message,shared:page?.host}
    start(request)
    edit({history:[...history,question],input:''})
    setShare(false)
    try {
      const result=await api.ask({model,message,
        history:agent?[]:history.filter(m=>!m.shared&&!m.failed).slice(-10).map(({content,role})=>({role,content})),
        ...(request.id?{mode:'agent',taskId:request.id}:{}),
        ...(page?{pageId:page.id,pageRevision:page.revision}:{}),
      }).finally(async()=>{
        // 最后一步可能在两次轮询之间完成，读取本次记录，失败时沿用界面已显示的步骤。
        if (!request.id || activeRequest.current!==request) return
        const task=await api.task(request.id).catch(()=>null)
        log=task?.id===request.id ? task.log : activeLog.current
      })
      if(activeRequest.current===request) edit({history:[...history,question,
        {role:'assistant',content:result.text,url:result.url,shared:page?.host,log}]})
    } catch(reason) {
      if(activeRequest.current!==request) return
      // 已开始执行的任务可能有副作用，不把失败指令重新填进输入框。
      if (agent) edit({history:[...history,{...question,failed:true},
        {role:'assistant',content:errorText(reason),failed:true,log}]})
      else {
        edit({history,input:message})
        setError(errorText(reason))
      }
    } finally {finish(request)}
  }

  return <div className="ai-panel" hidden={!visible}>
    <div className="ai-tools">
      <select aria-label="选择 DeepSeek 模型" value={model} disabled={!!busy}
        onChange={e=>{selected.current=true;setModel(e.target.value as AssistantModel)}}>
        <option value="deepseek-flash">DeepSeek Flash</option>
        <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
      </select>
      {visible && typeof api.samples==='function' && <OverlaySamples api={api}/>}
      <button className="plain" disabled={!!busy} aria-expanded={settings} onClick={()=>setSettings(s=>!s)}>
        <Icon name="key"/>{status?.configured?'密钥设置':'设置密钥'}
      </button>
    </div>
    {settings ? <KeySettings api={api} status={status} update={setStatus} close={()=>setSettings(false)}/> : <>
      {ready && typeof api.samples==='function' && <small>弹窗和遮罩的脱敏摘要由 DeepSeek 自动分析。</small>}
      {supported && <div role="group" aria-label="助手模式" className="segmented ai-modes">
        <button aria-pressed={agent} disabled={!!busy} onClick={()=>switchMode('agent')}>全权限</button>
        <button aria-pressed={!agent} disabled={!!busy} onClick={()=>switchMode('chat')}>仅问答</button>
      </div>}
      {agent ? <p className="ai-disclosure" id="ai-disclosure">发送任务后，AI 可操作网页、查询和采集报表，并按需将网页内容和业务数据发给 DeepSeek。</p> :
      <section className="ai-page" aria-label="Playwright MCP">
        <div><strong>Playwright MCP</strong>
          <button className="plain" disabled={!!busy||!readable} onClick={()=>void read()}>
            <Icon name="scan"/>{busy?.kind==='read'?'读取中':'读取本页'}</button>
        </div>
        {!current ? <p>{!tab?'打开网页后，可在本机读取页面文字。':tab.source!=='manual'?
          '自动采集页面不支持读取。':tab.loading?'等待网页加载…':'本地读取不会发送给 DeepSeek。'}</p> :
          <details open><summary>本地摘录　{current.text.length} 字</summary>
            <p>{display(current.text)}</p></details>}
      </section>}
      <div className="ai-chat" ref={chat} role="log" aria-label="对话">
        {!history.length && <div className="ai-welcome">
          <Icon name="sparkle"/>
          <h2>{agent?'想让我做什么？':ready?'需要我帮你查看什么？':'可以先试试本地读页'}</h2>
          <p>{agent?ready?'试试「查昨天的运营汇总，找出成交额最高的店铺」。登录或验证时请接管网页。':
            '设置 DeepSeek 密钥后即可发送任务。也可切到「仅问答」在本机读取网页。':
            ready?'可以提问、整理网页要点，或让我建议一个网址。打开前由你确认。':
            '设置 DeepSeek 密钥后可对话、总结网页，或请助手推荐要打开的网址。'}</p>
        </div>}
        {history.map((entry,i)=><div key={i} className={'ai-message '+entry.role}>
          {entry.shared && entry.role==='user' && <small>本次分享 {clean(entry.shared)}</small>}
          <p role={entry.failed&&entry.role==='assistant'?'alert':undefined}>{display(entry.content)}</p>
          <TaskHistory log={entry.log}/>
          {entry.url && <button onClick={()=>openPage(entry.url!)}>打开 {clean(entry.url)}<Icon name="arrow"/></button>}
        </div>)}
        {busy?.kind==='ask' && !agent && <p role="status">正在等待 DeepSeek 回复…</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      {busy?.id ? <AssistantProgress key={busy.id} api={api} id={busy.id} visible={visible}
        onUpdate={task=>{
          if (activeRequest.current?.id!==task.id) return
          activeLog.current=task.log
          onTask(task.state)
        }}/> : <form className="ai-compose" onSubmit={ask}>
        {history.length>0 && <button type="button" className="plain" disabled={!!busy}
          onClick={()=>{edit({history:[]});setError('')}}>清空对话</button>}
        {!agent && <label><input type="checkbox" checked={share && readable} disabled={!ready||!readable||!!busy}
          onChange={e=>setShare(e.target.checked)}/>仅本次分享当前网页</label>}
        {!agent && share && readable && <small>会把 {clean(tab.host)} 的可读文字和域名发给 DeepSeek，请确认不含敏感资料。</small>}
        <div>
          <textarea aria-label={agent?'交给助手的任务':'向助手提问'} aria-describedby={agent?'ai-disclosure':undefined}
            rows={3} disabled={!ready||!!busy} maxLength={8000}
            placeholder={ready?agent?'输入任务，Enter 发送':'输入问题，Enter 发送':'请先设置 DeepSeek 密钥'}
            value={input} onChange={e=>edit({input:e.target.value})}
            onKeyDown={e=>{
              if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}/>
          {busy ? <button type="button" className="plain" onClick={()=>void stopChat()}>停止</button> :
            <button type="submit" className="square primary" aria-label={agent?'发送任务':'发送提问'} disabled={!ready||!input.trim()}><Icon name="send"/></button>}
        </div>
      </form>}
    </>}
  </div>
}
