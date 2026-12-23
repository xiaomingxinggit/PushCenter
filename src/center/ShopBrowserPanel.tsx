import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import type { BrowserCommand, BrowserState, ShopBrowserRuntime, ShopTab } from './browser.ts'
import type { AssistantTask } from './assistant.ts'
import { useHostData } from '../modules/host-performance/session.tsx'
import { useOperations } from '../modules/operations/session.tsx'
import { useVideo } from '../modules/video/session.tsx'
import { usePdd } from '../modules/pdd/session.tsx'
import { shopLabels, shortStore, type ShopLabel } from './shops.ts'
import { AssistantPanel } from './AssistantPanel.tsx'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'
import './browser.css'

type Command=(request:BrowserCommand)=>void
const describe=(reason:unknown)=>reason instanceof Error ? clean(reason.message) : '内置浏览器操作未完成，请重试。'
function tabName(tab:ShopTab) {
  if (tab.pdd) return (tab.entry==='pdd-promotion'||tab.host==='yingxiao.pinduoduo.com'?'拼多多推广':'拼多多')+(tab.shop?' '+clean(tab.shop):'')+(tab.waiting?' 待验证':tab.source==='manual'?'':' 采集中')
  if (tab.general) return (tab.waiting?'待验证 ':'')+clean(tab.title||tab.host||'新网页')
  const site=tab.host.startsWith('compass.')?'罗盘':tab.host.startsWith('qianchuan.')?'千川':'抖店'
  return clean(shortStore(tab.shop))+' '+site+(tab.waiting?' 待验证':tab.source==='manual'?'':' 采集中')
}

function CollectionStatus({tabs=[]}:{tabs?:ShopTab[]}) {
  const host=useHostData()
  const ops=useOperations()
  const video=useVideo()
  const pdd=usePdd()
  const jobs=[
    video.busy || tabs.some(t=>t.source==='video')
      ? {key:'video',name:'视频组',source:'video',busy:video.busy,job:video.job,error:video.error}
      : {key:'host-performance',name:'千川',source:'live',busy:host.pending||host.syncing,job:host.state,error:host.error},
    {key:'operations',name:'罗盘',source:'compass',busy:ops.busy,job:ops.job,error:ops.error},
    {key:'pdd',name:'拼多多',source:'pdd',busy:pdd.busy,job:pdd.job,error:pdd.error},
  ]
  return <section className="browser-jobs" aria-label="采集状态">
    {jobs.map(({key,name,source,busy,job,error})=>{
      const pages=tabs.filter(t=>t.source===source)
      const active=pages.length>0
      const roster=source==='live' && host.syncing && !active
      const problem=!active && !roster && (!!error || job?.state==='failed')
      const total=job && 'total' in job ? job.total : 3
      const status=roster?'同步排班':pages.some(t=>t.waiting)?'待验证':active&&!busy?'采集中':problem?'需检查':busy?(job?.completed??0)+'/'+total:job?.state==='done'||job?.state==='completed'?'已完成':
        job?.state==='stopped'?'已停止':'空闲'
      const tone=problem||status==='待验证'?'issue':busy||active?'active':status==='已完成'?'done':''
      return <a key={key} className={tone} href={'#/modules/'+key}
        title={clean(pages.find(t=>t.activity)?.activity?.message||error||job?.message||name+'采集')}><span>{name}</span><b>{status}</b></a>
    })}
    {jobs.filter(j=>j.busy).map(j=><p key={j.key} role="status">{clean((j.source==='live' && host.syncing && host.busy)||j.error||j.job?.message||'正在采集')}</p>)}
  </section>
}

export function ProfileTransfer({api,configured,compact=false}:{api:ShopBrowserRuntime;configured:boolean;compact?:boolean}) {
  const [busy,setBusy]=useState(false)
  const [imported,setImported]=useState(false)
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  async function transfer() {
    setBusy(true)
    setError('')
    setNote('')
    try {
      if (configured) {
        if (await api.exportProfile()) setNote('配置已导出，含店铺及收件人资料，请妥善保管。')
      } else if (await api.importProfile()) {
        setImported(true)
        setNote('已导入配置，请从托盘完全退出后重新打开软件。')
      }
    } catch(reason) {setError(describe(reason))}
    finally {setBusy(false)}
  }
  return <>
    <div className="store-transfer">
      <button type="button" className={configured?'':'primary'} disabled={busy||imported} onClick={transfer}>
        <Icon name={configured?'download':'upload'}/>{configured?'导出配置':'导入配置'}
      </button>
      {!compact && <a href="#/schedule">查看定时任务<Icon name="right"/></a>}
    </div>
    {error && <p role="alert">{error}</p>}
    {note && <p role="status">{note}</p>}
  </>
}

function StorePlatform({platform,stores,state,command}:{
  platform:'douyin'|'pdd';stores:ShopLabel[];state:BrowserState;command:Command
}) {
  const pdd=platform==='pdd'
  const title=pdd?'拼多多':'抖音电商'
  const entries=pdd ? [['pdd','后台','打开拼多多后台'],['pdd-promotion','推广','打开推广']] as const :
    [['shop','抖店','打开抖店'],['compass','罗盘','打开罗盘']] as const
  const tabs=state.tabs.filter(t=>!t.general && !!t.pdd===pdd)
  return <details className="store-platform" data-platform={platform} open>
    <summary>
      <span className="platform-mark"><Icon name={pdd?'bag':'music'}/></span>
      <strong>{title}</strong><small>{stores.length} 家</small>
      {tabs.some(t=>t.waiting) && <span className="platform-waiting">待验证</span>}
      <Icon name="right"/>
    </summary>
    {stores.length>0 ? <ul className="store-list" aria-label={title+'店铺'}>
      {stores.map(({name,label})=>{
        const pages=tabs.filter(t=>t.shop===name)
        const waiting=pages.find(t=>t.waiting&&t.source!=='manual')??pages.find(t=>t.waiting)
        const task=pages.find(t=>t.activity)??pages.find(t=>t.source!=='manual')
        const current=waiting??task??pages.at(-1)
        const active=pages.find(t=>t.id===state.active)?.entry
        return <li key={name}>
          <div className="store-identity">
            <h3>{clean(label)}</h3>
            {current && <button className={'plain'+(waiting?' requires-attention':'')}
              onClick={()=>command({type:task&&!waiting?'follow':'select',id:current.id})}>
              {waiting?'继续验证':task?'查看采集':pages.length+' 页'}<Icon name="right"/>
            </button>}
            {label!==name && <p>{clean(name)}</p>}
          </div>
          <div className="store-open" role="group" aria-label={title+' '+clean(name)}>
            {entries.map(([site,text,action])=><button key={site} aria-label={action} aria-current={active===site?'page':undefined}
              onClick={()=>command({type:'open',shop:name,site})}>{text}</button>)}
          </div>
        </li>
      })}
    </ul> : pdd ?
      <button className="store-guest" onClick={()=>command({type:'open',shop:'',site:'pdd'})}>打开拼多多后台</button> :
      <p>导入抖店配置并重启软件后，分别登录各店。</p>}
  </details>
}

function StoreList({api,state,command}:{
  api:ShopBrowserRuntime;state?:BrowserState;command:Command
}) {
  if (!state) return <p role="status">正在读取店铺配置…</p>
  return <div className="store-list-wrap">
    <StorePlatform platform="douyin" stores={state.configured?shopLabels():[]} state={state} command={command}/>
    <StorePlatform platform="pdd" stores={(state.pddShops??[]).map(name=>({name,label:name}))} state={state} command={command}/>
    <details className="store-help">
      <summary><Icon name="info"/>店铺登录说明<Icon name="right"/></summary>
      <p>各店登录状态独立保存。请从抖店首页进入「巨量千川」核对账户，打开罗盘核对店名。拼多多后台和推广共用同一家店的登录状态。</p>
    </details>
    <ProfileTransfer api={api} configured={state.configured}/>
  </div>
}

function TaskProgress({tab}:{tab:ShopTab}) {
  const {completed,total,unit,http,message}=tab.activity??{}
  const known=completed!==undefined && total!==undefined && total>0
  const text=tab.waiting?'请在下方完成登录或验证':clean(message||'正在准备采集')
  return <section aria-label="当前采集进度" className={'task-progress'+(tab.waiting?' waiting':'')}>
    <div>
      <strong>{tab.waiting?'待验证':http?'HTTP 请求':'网页操作'}</strong>
      <span role="status" title={text}>{text}</span>
      {known && !tab.waiting && <b>{completed} / {total} {clean(unit??'')}</b>}
    </div>
    {!tab.waiting && <progress aria-label={clean(shortStore(tab.shop))+'采集进度'}
      value={known?completed:undefined} max={known?total:1}/>}
  </section>
}

// 原生视图必须始终对齐右侧空位。折叠、跨页和窄屏切换时都要及时移除。
function PageView({api,tab}:{api:ShopBrowserRuntime;tab:ShopTab}) {
  const area=useRef<HTMLDivElement>(null)
  const [failed,setFailed]=useState('')
  useLayoutEffect(()=>{
    const slot=area.current!
    let active=true
    function update() {
      if(!active) return
      const {x,y,width,height}=slot.getBoundingClientRect()
      void api.place(!blocked && width>0 && height>0 ? {x,y,width,height} : null).catch(reason=>{
        if(active) setFailed(describe(reason))
      })
    }
    // 原生网页在 HTML 对话框上层，分屏时打开编辑、核对等对话框必须先让出位置。
    let blocked=!!document.querySelector('dialog[open]')
    function modalChanged() {
      const next=!!document.querySelector('dialog[open]')
      if (blocked===next) return
      blocked=next
      update()
    }
    const dialogs=new MutationObserver(modalChanged)
    dialogs.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
    const observer=new ResizeObserver(update)
    observer.observe(slot)
    observer.observe(slot.parentElement!)
    window.addEventListener('resize',update)
    update()
    return ()=>{
      active=false
      observer.disconnect()
      dialogs.disconnect()
      window.removeEventListener('resize',update)
      void api.place(null).catch(()=>{})
    }
  },[api,tab.id])
  return <div ref={area} className="store-viewport" aria-label="店铺网页">
    {failed && <p role="alert">{failed}</p>}
  </div>
}

function PageTabs({state,command,show,create}:{state?:BrowserState;command:Command;show:()=>void;create:()=>void}) {
  const selected=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{selected.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[state?.active])
  return <div className="browser-tabs">
    <button className="plain square" aria-label="切换侧栏" title="切换侧栏" onClick={show}><Icon name="panel"/></button>
    <div role="group" aria-label="切换店铺页面">
      {state?.tabs.map(t=><div key={t.id} className={'browser-tab'+(state.active===t.id?' current':'')}>
        <button type="button" ref={state.active===t.id?selected:undefined} aria-pressed={state.active===t.id}
          onClick={()=>command({type:'select',id:t.id})} title={tabName(t)}>
          <Icon name={t.general?'globe':'shop'}/><span>{tabName(t)}</span>
        </button>
        {t.source==='manual' && <button type="button" className="square" aria-label={state.active===t.id?'关闭页面':'关闭 '+tabName(t)}
          onClick={()=>command({type:'close',id:t.id})}><Icon name="close"/></button>}
      </div>)}
      {!state?.active && <div className="new-tab"><Icon name="globe"/>新标签页</div>}
    </div>
    <button className="plain square" aria-label="新建标签页" title="新建标签页" onClick={create}><Icon name="plus"/></button>
  </div>
}

export function ShopBrowserPanel({api,docked,active,onAssistantActive}:{
  api:ShopBrowserRuntime;docked:boolean;active:boolean;onAssistantActive:(active:boolean)=>void
}) {
  const host=useHostData()
  const [state,setState]=useState<BrowserState>()
  const [error,setError]=useState('')
  const [ai,setAi]=useState(false)
  const [task,setTask]=useState<AssistantTask['state']>()
  const assisting=useRef(false)
  const [desktop,setDesktop]=useState(()=>window.innerWidth>760)
  const wide=desktop && !docked
  const [collapsed,setCollapsed]=useState(false)
  const [mobileRail,setMobileRail]=useState(!docked)
  const [rail,setRail]=useState(335)
  const [address,setAddress]=useState('')
  const location=useRef<HTMLInputElement>(null)
  const sequence=useRef(0)
  const assistant=window.desktopRuntime?.assistant
  const tab=state?.tabs.find(t=>t.id===state.active)
  const manual=tab?.source==='manual'
  const syncing=host.syncing && !state?.tabs.some(t=>t.source==='live')
  const syncMessage=clean(host.busy||host.state?.message||'正在读取钉钉排班表')
  const syncError=!syncing && host.failedSources.roster && host.error
  const showRail=wide?!collapsed:mobileRail
  useLayoutEffect(()=>{if(docked&&!assisting.current)setMobileRail(false)},[docked])
  useEffect(()=>{
    if (!active) return
    const resize=()=>setDesktop(window.innerWidth>760)
    resize()
    window.addEventListener('resize',resize)
    const refresh=(reveal=false)=>{
      if(reveal&&!assisting.current) {setMobileRail(false);setAi(false)}
      const key=++sequence.current
      void api.state().then(value=>{if(key===sequence.current)setState(value)},
        reason=>{if(key===sequence.current)setError(describe(reason))})
    }
    const off=api.onChange(refresh)
    const follow=window.desktopRuntime?.preferences?.onAutomation(()=>{
      if(!assisting.current) {
        setAi(false)
        setCollapsed(false)
        setMobileRail(false)
      }
      void command({type:'follow'})
    })
    void command({type:'follow'})
    return ()=>{sequence.current++;off();follow?.();window.removeEventListener('resize',resize)}
  },[api,docked,active])
  useLayoutEffect(()=>{
    setAddress(tab?.url??'')
    if(tab&&!assisting.current) setMobileRail(false)
  },[tab?.id,tab?.url])

  async function command(request:BrowserCommand) {
    setError('')
    const key=++sequence.current
    if(['navigate','select','open'].includes(request.type) || (request.type==='follow' && request.id!==undefined)) setMobileRail(false)
    try {
      const next=await api.command(request)
      if (key===sequence.current) setState(next)
    } catch(reason) {setError(describe(reason))}
  }
  function action(type:'back'|'forward'|'reload'|'focus') {
    if(tab) void command({type,id:tab.id})
  }
  function zoom(factor:number) {
    if(tab) void command({type:'zoom',id:tab.id,factor:Math.round(factor*10)/10})
  }
  function focusAddress() {
    setMobileRail(false)
    requestAnimationFrame(()=>{location.current?.focus();location.current?.select()})
  }
  useEffect(()=>active?api.onAddressFocus(focusAddress):undefined,[api,active])
  useEffect(()=>{
    if (!active) return
    function handle(event:KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return
      if(event.key==='F6' && tab && (wide||!mobileRail)) {
        event.preventDefault()
        void api.command({type:'focus',id:tab.id}).catch(e=>setError(describe(e)))
      }
      if((event.ctrlKey||event.metaKey)&&event.key==='l') {event.preventDefault();focusAddress()}
    }
    window.addEventListener('keydown',handle)
    return ()=>window.removeEventListener('keydown',handle)
  },[api,tab,wide,mobileRail,active])

  function navigate(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!address.trim()) return
    void command({type:'navigate',url:address,...(tab?.general?{id:tab.id}:{})})
  }
  function openAssistant() {
    setCollapsed(false)
    setMobileRail(true)
    setAi(true)
  }
  function taskChanged(state?:AssistantTask['state']) {
    if (assisting.current!==!!state) onAssistantActive(!!state)
    assisting.current=!!state
    setTask(state)
  }
  const toggleRail=()=>wide?setCollapsed(v=>!v):setMobileRail(v=>!v)
  const resizeRail=(x:number)=>setRail(Math.max(294,Math.min(Math.floor(window.innerWidth*.5),560,x)))
  return <main role={docked?'region':undefined} aria-label={docked?'分屏浏览器':undefined} className={'store-page'+(showRail?' has-rail':'')}
    inert={!active} hidden={!active} style={{'--rail':rail+'px',display:active?undefined:'none'} as CSSProperties}>
    <aside className="browser-rail" aria-label="浏览器侧栏">
      <header>
        <h1>内置浏览器</h1>
        <small>{state?.tabs.length??0} 个页面</small>
        {!wide && <button className="plain" onClick={toggleRail}>查看网页<Icon name="right"/></button>}
      </header>
      <CollectionStatus tabs={state?.tabs}/>
      <div className="segmented" role="group" aria-label="侧栏内容">
        <button aria-pressed={!ai} onClick={()=>setAi(false)}><Icon name="shop"/>店铺</button>
        {assistant && <button aria-pressed={ai} onClick={openAssistant}><Icon name="sparkle"/>AI 助手</button>}
      </div>
      <div hidden={ai} className="browser-stores"><StoreList {...{api,state,command}}/></div>
      {assistant && <AssistantPanel api={assistant} tab={tab} openPage={url=>void command({type:'navigate',url})}
        visible={active && ai && showRail} suspend={!active && task==='running'} onTask={taskChanged}/>}
    </aside>
    {wide && showRail && <div className="rail-size" role="separator" aria-label="侧栏宽度" aria-orientation="vertical"
      aria-valuemin={294} aria-valuemax={Math.min(560,Math.floor(window.innerWidth*.5))} aria-valuenow={rail} tabIndex={0}
      onKeyDown={e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();resizeRail(rail+(e.key==='ArrowRight'?16:-16))}}}
      onDoubleClick={()=>setRail(335)}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resizeRail(e.clientX)}}/>}
    <section className="browser-window" aria-label="浏览网页">
      <PageTabs state={state} command={command} show={toggleRail}
        create={()=>{void command({type:'overview'});setAddress('');focusAddress()}}/>
      {task && (!ai||!showRail) && <button className="plain ai-return" onClick={openAssistant}>
        <Icon name="sparkle"/>返回助手{task==='confirming'?' 待确认':task==='paused'?' 已暂停':''}<Icon name="right"/>
      </button>}
      <form className="store-toolbar" onSubmit={navigate}>
        <button type="button" className="square plain" aria-label="后退" disabled={!manual||!tab.back} onClick={()=>action('back')}><Icon name="left"/></button>
        <button type="button" className="square plain" aria-label="前进" disabled={!manual||!tab.forward} onClick={()=>action('forward')}><Icon name="right"/></button>
        <button type="button" className="square plain" aria-label="刷新页面" disabled={!manual} onClick={()=>action('reload')}><Icon name="refresh"/></button>
        <div className="browser-address">
          <Icon name="globe"/>
          <input aria-label="网页地址" ref={location} placeholder="输入网址，按 Enter 打开" value={address}
            autoComplete="off" spellCheck={false} maxLength={4096} onFocus={e=>e.currentTarget.select()}
            onChange={e=>setAddress(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setAddress(tab?.url??'')}}/>
          <button type="submit" className="square plain" disabled={!address.trim()} title="打开网址" aria-label="打开网址"><Icon name="right"/></button>
        </div>
        {manual && <div className="browser-zoom">
          <button type="button" className="square plain" aria-label="缩小网页" disabled={tab.zoom<=.5} onClick={()=>zoom(tab.zoom-.1)}><Icon name="minus"/></button>
          <button type="button" className="plain" aria-label="重置网页缩放" onClick={()=>zoom(1)}>{Math.round(tab.zoom*100)}%</button>
          <button type="button" className="square plain" aria-label="放大网页" disabled={tab.zoom>=1.5} onClick={()=>zoom(tab.zoom+.1)}><Icon name="plus"/></button>
        </div>}
      </form>
      {(error||tab?.error) && <p role="alert" className="browser-error">{clean(error||tab?.error||'')}</p>}
      {syncError && !tab?.activity && !tab?.waiting && <p role="alert" className="browser-error">
        {clean(syncError)} <a href="#/modules/host-performance">查看主播业绩</a>
      </p>}
      {tab && (tab.activity || tab.waiting) && <TaskProgress tab={tab}/>}
      {syncing && !tab?.activity && !tab?.waiting && <section className="task-progress" aria-label="排班同步进度">
        <div><strong>钉钉排班</strong><span role="status" title={syncMessage}>{syncMessage}</span></div>
        <progress aria-label="正在同步排班"/>
      </section>}
      {tab ? active && (wide||!mobileRail) && <PageView api={api} tab={tab}/> :
        <div className="browser-home">
          {syncing ? <div className="empty">
            <Icon name="file"/>
            <h2>正在同步钉钉排班</h2>
            <p>请保持钉钉在前台，等待排班表下载和校验完成。</p>
          </div> : <div className="empty">
            <Icon name="globe"/>
            <h2>打开一个网页</h2>
            <p>输入网址独立浏览，或从店铺列表进入抖店、罗盘和拼多多。<br/>网页会在这里显示。</p>
            <div>
              <button className="primary" onClick={focusAddress}>输入网址<Icon name="right"/></button>
              {!showRail && <button onClick={()=>{toggleRail();setAi(false)}}><Icon name="shop"/>店铺列表</button>}
              {assistant && <button onClick={openAssistant}><Icon name="sparkle"/>打开 AI 助手</button>}
            </div>
          </div>}
        </div>}
      <div className="store-location">
        {tab?<>
          <span className={tab.loading?'loading':''}/><strong>{clean(tab.host||'正在连接')}</strong>
          <span>{tab.waiting?'请完成登录或验证':tab.loading?'正在加载':tab.general?'独立浏览':tabName(tab)}</span>
          {!manual && <a href={tab.source==='live'?'#/modules/host-performance':tab.source==='video'?'#/modules/video':tab.source==='pdd'?'#/modules/pdd':'#/modules/operations'}>查看采集进度</a>}
          {!tab.activity && !tab.waiting && state?.tabs.some(t=>t.activity) &&
            <button type="button" className="plain" onClick={()=>command({type:'follow'})}>跟随采集</button>}
          <button className="plain" onClick={()=>action('focus')} title="按 F6 在工具栏和网页之间切换">进入网页</button>
        </>:<span>独立浏览支持公网 HTTPS 网址，与店铺登录信息隔离。</span>}
      </div>
    </section>
  </main>
}
