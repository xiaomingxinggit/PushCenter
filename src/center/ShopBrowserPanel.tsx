import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserCommand, BrowserState, ShopBrowserRuntime, ShopTab } from './browser.ts'
import { shopLabels, shortStore } from './shops.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'
import './browser.css'

const describe=(reason:unknown)=>reason instanceof Error ? clean(reason.message) : '内置浏览器操作未完成，请重试。'
function site(tab:ShopTab) {
  const name=tab.host.startsWith('compass.') ? '罗盘' : tab.host.startsWith('qianchuan.') ? '千川' :
    tab.host.startsWith('fxg.') ? '抖店' : '店铺页面'
  return name+(tab.waiting ? ' 待验证' : tab.source==='manual' ? '' : ' 采集中')
}

function StorePage({api,tab,tabs,command,error}:{
  api:ShopBrowserRuntime;tab:ShopTab;tabs:ShopTab[];command:(request:BrowserCommand)=>void;error:string
}) {
  const area=useRef<HTMLDivElement>(null)
  const toolbar=useRef<HTMLButtonElement>(null)
  const [failed,setFailed]=useState('')
  const manual=tab.source==='manual'
  const action=(type:'close'|'reload'|'forward'|'back'|'focus')=>command({type,id:tab.id})
  useLayoutEffect(()=>{
    const slot=area.current!
    let running=true
    const update=()=>{
      const {x,y,width,height}=slot.getBoundingClientRect()
      void api.place(width && height ? {x,y,width,height} : null).catch(reason=>{if (running) setFailed(describe(reason))})
    }
    const observer=new ResizeObserver(update)
    observer.observe(slot)
    window.addEventListener('resize',update)
    update()
    return ()=>{
      running=false
      observer.disconnect()
      window.removeEventListener('resize',update)
      void api.place(null).catch(()=>{})
    }
  },[api,tab.id])
  useEffect(()=>{
    toolbar.current?.focus()
    const focus=(event:KeyboardEvent)=>{
      if (event.key==='F6') {event.preventDefault();command({type:'focus',id:tab.id})}
    }
    window.addEventListener('keydown',focus)
    return ()=>window.removeEventListener('keydown',focus)
  },[tab.id])

  return <main className="store-page">
    <div className="store-toolbar">
      <button type="button" ref={toolbar} className="plain" onClick={()=>command({type:'overview'})}>
        <Icon name="left"/>店铺列表
      </button>
      <select aria-label="切换店铺页面" value={tab.id} onChange={e=>command({type:'select',id:Number(e.target.value)})}>
        {tabs.map((item,index)=><option key={item.id} value={item.id}>{index+1} {clean(shortStore(item.shop))} {site(item)}</option>)}
      </select>
      <div className="store-tools">
        {manual && <>
          <button className="square" aria-label="后退" disabled={!tab.back} onClick={()=>action('back')}><Icon name="left"/></button>
          <button className="square" aria-label="前进" disabled={!tab.forward} onClick={()=>action('forward')}><Icon name="right"/></button>
          <button className="square" aria-label="刷新页面" onClick={()=>action('reload')}><Icon name="refresh"/></button>
        </>}
        <button onClick={()=>action('focus')} title="按 F6 在工具栏和网页之间切换">进入网页</button>
        {manual ? <button onClick={()=>action('close')}>关闭页面</button> :
          <a href={tab.source==='live'?'#/modules/host-performance':'#/modules/operations'}>查看采集进度</a>}
      </div>
      <div className="store-location" role="status">
        <strong>{clean(tab.shop)}</strong>
        {tab.host && <span>{clean(tab.host)}</span>}
        <span>{tab.waiting ? '请完成登录或验证，采集会自动继续' : tab.loading ? '加载中' :
          manual ? '登录后可关闭页面' : '采集中，请勿切换账号'}</span>
      </div>
    </div>
    {(tab.error||failed||error) && <p role="alert">{tab.error||failed||error}</p>}
    <div ref={area} aria-label="店铺网页" role="region" className="store-viewport" />
  </main>
}

export function ShopBrowserPanel({api}:{api:ShopBrowserRuntime}) {
  const [state,setState]=useState<BrowserState>()
  const [error,setError]=useState('')
  const [note,setNote]=useState('')
  const [busy,setBusy]=useState(false)
  const [imported,setImported]=useState(false)
  const sequence=useRef(0)
  const [returnTo,setReturnTo]=useState('')
  const focus=useRef<HTMLButtonElement>(null)
  const tab=state?.tabs.find(t=>t.id===state.active)

  useEffect(()=>{
    const refresh=()=>{
      const key=++sequence.current
      void api.state().then(value=>{if(key===sequence.current) setState(value)},
        reason=>{if(key===sequence.current) setError(describe(reason))})
    }
    const off=api.onChange(refresh)
    refresh()
    return ()=>{sequence.current++;off()}
  },[api])

  useLayoutEffect(()=>{
    if (!tab) focus.current?.focus()
  },[tab?.id])

  async function command(request:BrowserCommand) {
    setError('')
    const key=++sequence.current
    try {
      const next=await api.command(request)
      if (key===sequence.current) setState(next)
    } catch(reason) {setError(describe(reason))}
  }
  async function transfer() {
    setBusy(true);setError('');setNote('')
    try {
      if (state?.configured) {
        if (await api.exportProfile()) setNote('配置已导出，包含三店资料、时间和所选联系人，请妥善保管。')
      } else if (await api.importProfile()) {
        setImported(true)
        setNote('已导入三店配置。请从托盘完全退出后重新打开软件。')
      }
    } catch(reason) {setError(describe(reason))}
    finally {setBusy(false)}
  }
  if (tab && state) return <StorePage {...{api,tab,command,error,tabs:state.tabs}}/>
  return <main className="wrap stores-panel">
    <header>
      <div>
        <h1>内置浏览器</h1>
        <p>{state?.configured ? '首次使用请分别登录三家抖店。各店登录信息独立保存在本机。' :
          state ? '请先从原电脑导入三店配置，重启后分别登录。' : '正在读取店铺配置'}</p>
      </div>
      {state && <button type="button" className={state.configured?'':'primary'} disabled={busy||imported} onClick={transfer}>
        <Icon name={state.configured?'download':'upload'}/>{state.configured?'导出配置':'导入配置'}
      </button>}
    </header>
    {state?.configured && <ul className="store-list" aria-label="店铺登录">
      {shopLabels().map(({name,label})=>{
        const pages=state.tabs.filter(t=>t.shop===name)
        const waiting=pages.find(t=>t.waiting)
        const task=pages.find(t=>t.source!=='manual')
        const current=waiting ?? task ?? pages.at(-1)
        return <li key={name}>
          <div className="store-identity">
            <span><Icon name="shop"/></span>
            <div><h2>{clean(label)}</h2><p>{clean(name)}</p></div>
          </div>
          <div className="store-status">{current ?
            <button ref={returnTo===name ? focus : undefined} className={'plain'+(waiting?' requires-attention':'')}
              onClick={()=>{setReturnTo(name);void command({type:'select',id:current.id})}}>
              {waiting?'继续验证':task?'查看采集':'查看页面 '+pages.length}<Icon name="right"/>
            </button> : <span>未打开页面</span>}</div>
          <div className="store-open">
            <button ref={returnTo===name+'/shop' ? focus : undefined}
              onClick={()=>{setReturnTo(name+'/shop');void command({type:'open',shop:name,site:'shop'})}}>打开抖店</button>
            <button ref={returnTo===name+'/compass' ? focus : undefined}
              onClick={()=>{setReturnTo(name+'/compass');void command({type:'open',shop:name,site:'compass'})}}>打开罗盘</button>
          </div>
        </li>
      })}
    </ul>}
    {error && <p role="alert">{error}</p>}
    {note && <p role="status">{note}</p>}
    <section className="browser-guide">
      <h2>{state?.configured?'每日采集':'迁移到这台电脑'}</h2>
      {state?.configured ? <>
        <p>先在抖店首页打开「巨量千川」，确认直播账号，再打开罗盘核对店名。平台要求授权时，请在对应页面完成。</p>
        <p>登录后可关闭店铺页面，采集将在后台运行。遇到验证码或登录过期时，系统会打开对应页面。</p>
        <a href="#/">返回推送中心查看定时任务 <Icon name="right"/></a>
      </> : <p>配置文件包含三店资料、发送时间和选中的联系人。新设备默认暂停推送，历史报表和登录状态保留在原电脑。</p>}
    </section>
  </main>
}
