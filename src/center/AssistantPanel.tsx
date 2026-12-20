import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AssistantModel, AssistantRuntime, AssistantStatus, AssistantMessage, PageSnapshot } from './assistant.ts'
import type { ShopTab } from './browser.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'

type Entry = AssistantMessage & {url?:string; shared?:string}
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
    <div>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={busy||!status?.available}>保存密钥</button>
    </div>
    {status?.configured && <button type="button" className="plain" disabled={busy}
      onClick={()=>deleting?void change(true):setDeleting(true)}>{deleting?'确认删除本机密钥':'删除密钥'}</button>}
    {error && <p role="alert">{error}</p>}
  </form>
}

export function AssistantPanel({api,tab,openPage,visible}:{
  api:AssistantRuntime; tab?:ShopTab; openPage:(url:string)=>void; visible:boolean
}) {
  const [status,setStatus]=useState<AssistantStatus>()
  const [settings,setSettings]=useState(false)
  const [snapshot,setSnapshot]=useState<PageSnapshot>()
  const [input,setInput]=useState('')
  const [history,setHistory]=useState<Entry[]>([])
  const [model,setModel]=useState<AssistantModel>('deepseek-flash')
  const [busy,setBusy]=useState<'read'|'ask'>()
  const [error,setError]=useState('')
  const [share,setShare]=useState(false)
  const chat=useRef<HTMLDivElement>(null)
  const generation=useRef(0)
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
    return ()=>{active=false;generation.current++;void api.cancel().catch(()=>{})}
  },[api])
  useEffect(()=>{setShare(false);setSnapshot(undefined)},[tab?.id,tab?.revision])
  useEffect(()=>{if(!visible)setSettings(false)},[visible])
  useEffect(()=>{
    const area=chat.current
    if (area && visible) area.scrollTop=area.scrollHeight
  },[history,busy,visible])

  async function read() {
    if(!tab||busy||!readable) return
    const token=++generation.current
    setBusy('read')
    setError('')
    setSnapshot(undefined)
    try {
      const page=await api.snapshot(tab.id)
      if (generation.current===token) setSnapshot(page)
    } catch(reason) {if(generation.current===token)setError(errorText(reason))}
    finally {if(generation.current===token)setBusy(undefined)}
  }

  async function ask(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const message=input.trim()
    if(busy||!message||!ready) return
    const token=++generation.current
    const page=share && readable && tab ? tab : undefined
    const question:Entry={role:'user',content:message,shared:page?.host}
    setBusy('ask')
    setError('')
    setHistory(prev=>[...prev,question])
    setInput('')
    setShare(false)
    try {
      const result=await api.ask({model,message,
        history:history.filter(m=>!m.shared).slice(-10).map(({content,role})=>({role,content})),
        ...(page?{pageId:page.id,pageRevision:page.revision}:{}),
      })
      if(generation.current===token) setHistory(prev=>[...prev,{role:'assistant',content:result.text,url:result.url,shared:page?.host}])
    } catch(reason) {
      if(generation.current===token) {
        setHistory(history)
        setInput(message)
        setError(errorText(reason))
      }
    } finally {if(generation.current===token)setBusy(undefined)}
  }

  return <div className="ai-panel" hidden={!visible}>
    <div className="ai-tools">
      <select aria-label="选择 DeepSeek 模型" value={model} disabled={!!busy}
        onChange={e=>{selected.current=true;setModel(e.target.value as AssistantModel)}}>
        <option value="deepseek-flash">DeepSeek Flash</option>
        <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
      </select>
      <button className="plain" disabled={!!busy} aria-expanded={settings} onClick={()=>setSettings(s=>!s)}>
        <Icon name="key"/>{status?.configured?'密钥设置':'设置密钥'}
      </button>
    </div>
    {settings ? <KeySettings api={api} status={status} update={setStatus} close={()=>setSettings(false)}/> : <>
      <section className="ai-page" aria-label="Playwright MCP">
        <div><strong>Playwright MCP</strong>
          <button className="plain" disabled={!!busy||!readable} onClick={()=>void read()}>
            <Icon name="scan"/>{busy==='read'?'读取中':'读取本页'}</button>
        </div>
        {!current ? <p>{!tab?'打开网页后，可在本机读取页面文字。':tab.source!=='manual'?
          '自动采集页面不支持读取。':tab.loading?'等待网页加载…':'本地读取不会发送给 DeepSeek。'}</p> :
          <details open><summary>本地摘录　{current.text.length} 字</summary>
            <p>{display(current.text)}</p></details>}
      </section>
      <div className="ai-chat" ref={chat} role="log" aria-label="对话">
        {!history.length && <div className="ai-welcome">
          <Icon name="sparkle"/>
          <h2>{ready?'需要我帮你查看什么？':'可以先试试本地读页'}</h2>
          <p>{ready?'可以提问、整理网页要点，或让我建议一个网址。打开前由你确认。':
            '设置 DeepSeek 密钥后可对话、总结网页，或请助手推荐要打开的网址。'}</p>
        </div>}
        {history.map((entry,i)=><div key={i} className={'ai-message '+entry.role}>
          {entry.shared && entry.role==='user' && <small>本次分享 {clean(entry.shared)}</small>}
          <p>{display(entry.content)}</p>
          {entry.url && <button onClick={()=>openPage(entry.url!)}>打开 {clean(entry.url)}<Icon name="arrow"/></button>}
        </div>)}
        {busy==='ask' && <p role="status">正在等待 DeepSeek 回复…</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <form className="ai-compose" onSubmit={ask}>
        {history.length>0 && <button type="button" className="plain" disabled={!!busy}
          onClick={()=>{setHistory([]);setError('')}}>清空对话</button>}
        <label><input type="checkbox" checked={share && readable} disabled={!ready||!readable||!!busy}
          onChange={e=>setShare(e.target.checked)}/>仅本次分享当前网页</label>
        {share && readable && <small>会把 {clean(tab.host)} 的可读文字和域名发给 DeepSeek，请确认不含敏感资料。</small>}
        <div>
          <textarea aria-label="向助手提问" rows={3} disabled={!ready||!!busy} maxLength={8000}
            placeholder={ready?'输入问题，Enter 发送':'请先设置 DeepSeek 密钥'}
            value={input} onChange={e=>setInput(e.target.value)}
            onKeyDown={e=>{
              if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}/>
          {busy ? <button type="button" className="plain" onClick={()=>void api.cancel()}>停止</button> :
            <button type="submit" className="square primary" aria-label="发送提问" disabled={!ready||!input.trim()}><Icon name="send"/></button>}
        </div>
      </form>
    </>}
  </div>
}
