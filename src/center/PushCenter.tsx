import { Activity, useEffect, useRef, useState, type ReactNode } from 'react'
import logo from '../assets/LOGO.jpg'
import { modulePath, type Catalog, type Draft, type PushModule, type WorkspaceProps } from './catalog.ts'
import { addDays, clean, todayShanghai, validDay } from './common.ts'
import { Icon } from './Icon.tsx'
import { DailySchedule } from './DailySchedule.tsx'
import { SoftwareUpdate } from './SoftwareUpdate.tsx'
import { Settings } from './Settings.tsx'
import { ShopBrowserPanel } from './ShopBrowserPanel.tsx'
import { DingTalk } from './DingTalk.tsx'
import { DingTalkProgress } from './DingTalkProgress.tsx'
import { saveFile } from './save.ts'

type NavItem = { href: string; name: string }

function Navigation({ pages, current, docked, toggle, waiting }: {
  pages: NavItem[]; current: NavItem; docked:boolean; toggle?:()=>void; waiting:boolean
}) {
  return <header className="topbar">
    <div className="wrap">
      <a className="brand" href="#/"><img src={logo} alt="" width="35" height="35" />PushCenter</a>
      <nav aria-label="主导航">
        {pages.map(page => <a key={page.href} href={page.href} aria-current={current === page ? 'page' : undefined}
          aria-label={page.name}>
          {page.name}{page.href==='#/browser' && waiting && <span className="nav-waiting">待验证</span>}
        </a>)}
      </nav>
      <div className="app-tools">
      {toggle && <button className="browser-dock" aria-pressed={docked} onClick={toggle}>
        <Icon name="panel"/>{docked?'收起网页':'分屏浏览'}
      </button>}
      {window.desktopRuntime?.updates && <SoftwareUpdate api={window.desktopRuntime.updates}/>}
      {window.desktopRuntime?.preferences && <a className="settings-link" href="#/settings" aria-label="设置"
        title="设置 (Ctrl+,)" aria-current={current.href==='#/settings'?'page':undefined}><Icon name="settings"/></a>}
      </div>
    </div>
  </header>
}

// 只挂载访问过的工作区。数据提供者由中心共享，让同一份报告可以读取多个模块的会话。
function ModuleView({ module, active, ...props }: WorkspaceProps & { module: PushModule; active: boolean }) {
  const [visited, setVisited] = useState(active)
  useEffect(() => { if (active) setVisited(true) }, [active])
  if (!visited && !active) return null
  return <Activity mode={active ? 'visible' : 'hidden'}><module.Workspace {...props} /></Activity>
}

function DateControl({ date, setDate, label }: { date: string; setDate: (value: string) => void; label: string }) {
  return <div className="center-field">
    <div className="center-label">
      <label htmlFor="message-date">{clean(label)}</label>
      <button className="plain" onClick={() => setDate(addDays(todayShanghai(), -1))}>昨天</button>
    </div>
    <div className="date-step">
      <button className="square plain" aria-label="前一天" disabled={date <= '2000-01-01'}
        onClick={() => setDate(addDays(date, -1))}><Icon name="left" /></button>
      <input id="message-date" type="date" min="2000-01-01" max="2099-12-31" value={date}
        onChange={e => { if (e.target.validity.valid && validDay(e.target.value)) setDate(e.target.value) }} />
      <button className="square plain" aria-label="后一天" disabled={date >= '2099-12-31'}
        onClick={() => setDate(addDays(date, 1))}><Icon name="right" /></button>
    </div>
  </div>
}

type ComposerProps = {
  catalog: Catalog
  item: Catalog['templates'][number]
  select: (key: string) => void
  date: string
  setDate: (date: string) => void
}

function ComposerOptions({ catalog, item, select, date, setDate, draft }: ComposerProps & { draft: Draft }) {
  const { module, template } = item
  const ready = draft.status === 'ready'
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ date: string; text: string; folder?: string }>()
  useEffect(() => { setNotice(undefined) }, [date, ready && draft.html])

  async function output(kind: 'html' | 'text' | 'images') {
    if (!ready || saving) return
    setSaving(true)
    try {
      if (kind === 'text') {
        await navigator.clipboard.writeText(draft.text)
        setNotice({ date, text: '已复制推送文本。' })
      } else if (kind === 'images' && window.desktopRuntime?.savePictures) {
        const names = await window.desktopRuntime.savePictures({
          name: draft.filename, bytes: new TextEncoder().encode(draft.html), images: draft.images ?? [],
        })
        const folder = names[0]?.includes('/') ? names[0].split('/')[0] : undefined
        const files = names.map(name => name.split('/').pop()).join('、')
        setNotice({ date, text: names.length ? '已导出 ' + files : '已取消保存。', folder })
      } else {
        const saved = await saveFile(new TextEncoder().encode(draft.html), draft.filename)
        setNotice({ date, text: saved ? '已导出 HTML 文件。' : '已取消保存。' })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      setNotice({ date, text: /[\u4e00-\u9fff]/.test(message) ? clean(message) :
        kind === 'text' ? '无法访问剪贴板，请检查权限。' : '导出未完成，请重试。' })
    } finally { setSaving(false) }
  }

  const groups = catalog.modules.map(m => ({
    id: m.id, label: clean(m.name), items: catalog.templates.filter(t => t.module === m),
  }))
  const pictures = !!(window.desktopRuntime?.savePictures && template.scope)
  return (
    <div className="center-options">
      <h1>推送中心</h1>
      <div className="center-field">
        <label htmlFor="message-template">推送模板</label>
        <select id="message-template" value={item.key} onChange={e => select(e.target.value)}>
          {groups.filter(g => g.items.length).map(g => <optgroup key={g.id} label={g.label}>
            {g.items.map(t => <option key={t.key} value={t.key}
              data-scope={t.template.scope} data-period={t.template.period}>{clean(t.template.name)}</option>)}
          </optgroup>)}
        </select>
      </div>
      {template.dateLabel && <DateControl label={template.dateLabel} date={date} setDate={setDate} />}
      <div className="center-source">
        <div className="center-label">数据来源
          <a href={modulePath(module)}>{clean(module.name)}<Icon name="arrow" /></a>
        </div>
        {ready && <p>{clean(draft.message)}</p>}
        {catalog.Collection && template.scope && template.period && <catalog.Collection
          date={date} scope={template.scope} period={template.period} />}
        {window.desktopRuntime?.browser && <a className="shop-access" href="#/browser">
          <Icon name="shop" />管理店铺登录<Icon name="right" />
        </a>}
      </div>
      <div className={'center-actions' + (pictures ? ' with-pictures' : '')}>
        <button className="primary" disabled={!ready || saving} onClick={() => output('html')}><Icon name="download" />导出 HTML</button>
        {pictures && <button disabled={!ready || saving} onClick={() => output('images')}>
          <Icon name="download" />导出图片</button>}
        <button disabled={!ready || saving} onClick={() => output('text')}><Icon name="copy" />复制文本</button>
        {template.scope && ready ? <DingTalk draft={draft} onResult={text => setNotice({ date, text })} /> : <DingTalkProgress/>}
      </div>
      <small role="status">{notice?.date === date ? <>{notice.text}
        {notice.folder && <button className="plain show-folder" onClick={() => {
          void window.desktopRuntime?.openPictures?.(notice.folder!).catch(() => setNotice({date, text:'请在下载目录的 PushCenter 文件夹中查看。'}))
        }}>打开图片目录<Icon name="arrow" /></button>}</> :
          pictures ? '可导出 HTML 或长图，图片可推送给钉钉个人和群。' :
            '仅在本机预览和导出，不会自动发送。'}</small>
    </div>
  )
}

function Composer({ active, ...props }: ComposerProps & { active: boolean }) {
  const { module, template } = props.item
  const draft = template.useDraft(props.date)
  const [phone, setPhone] = useState(false)
  // 保留预览文档和阅读位置，离开时仍卸载操作区，避免恢复旧的推送确认。
  return <main className="wrap center-home" data-scope={template.scope} inert={!active} aria-hidden={!active}>
    {active && <ComposerOptions {...props} draft={draft} />}
    <section className="center-preview" aria-label="推送预览">
      <header className="center-tools">
        <h2>内容预览</h2>
        <div className="segmented" role="group" aria-label="预览宽度">
          <button aria-pressed={!phone} onClick={() => setPhone(false)}><Icon name="monitor" />电脑</button>
          <button aria-pressed={phone} onClick={() => setPhone(true)}><Icon name="phone" />手机</button>
        </div>
      </header>
      <div className={'center-canvas' + (phone ? ' is-phone' : '')}>
        {draft.status === 'ready' ? <iframe sandbox="" title="推送预览" srcDoc={draft.html} /> :
          <div className="empty" role="status">
            <Icon name="file" />
            <h2>{draft.status === 'loading' ? '等待数据' : draft.status === 'error' ? '无法读取数据' : '暂无可预览的内容'}</h2>
            <p>{clean(draft.message)}</p>
            <a href={modulePath(module)}>前往{clean(module.name)}<Icon name="arrow" /></a>
          </div>}
      </div>
    </section>
  </main>
}

export function PushCenter({ catalog }: { catalog: Catalog }) {
  const [hash, setHash] = useState(window.location.hash)
  const [selected, select] = useState(catalog.templates[0]?.key)
  const [date, setDate] = useState(() => addDays(todayShanghai(), -1))
  const api = window.desktopRuntime
  const browser = api?.browser
  const [sideBySide,setSideBySide]=useState(false)
  const [waiting,setWaiting]=useState(false)
  const [assistantActive,setAssistantActive]=useState(false)
  const [width,setWidth]=useState(window.innerWidth)
  const [split,setSplit]=useState(.5)
  const business=useRef<HTMLDivElement>(null)
  const pages = [
    { href: '#/', name: '推送中心' },
    ...catalog.modules.map(m => ({ href: modulePath(m), name: clean(m.name) })),
  ]
  if (api?.dailyTasks && api.saveDailyTask && api.deleteDailyTask && api.contacts) pages.push({ href: '#/schedule', name: '定时任务' })
  if (browser) pages.push({ href: '#/browser', name: '内置浏览器' })
  const settings=hash==='#/settings' && api?.preferences
  const current = settings ? {href:hash,name:'设置'} : pages.find(page => page.href === hash) ?? pages[0]
  const fullBrowser=current.href==='#/browser'
  const home = current.href === '#/'
  const canDock=!!browser && !fullBrowser && !settings && width>=980
  const docked=canDock && sideBySide
  const leftWidth=Math.round(Math.max(445,Math.min(width-445,width*split)))
  const active = catalog.active(current.href)
  const item = catalog.templates.find(t => t.key === selected) ?? catalog.templates[0]
  useEffect(() => {
    const update = () => setHash(window.location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  useEffect(() => {
    const resize=()=>setWidth(window.innerWidth)
    window.addEventListener('resize',resize)
    let deferred:MutationObserver|undefined
    let disposed=false
    const openBrowser=()=>{
      if (document.querySelector('dialog[open]')) {
        // 保留正在填写的对话框。最后一个对话框关闭时，只跟随仍在执行的任务。
        if (deferred || !browser || !api) return
        deferred=new MutationObserver(()=>{
          if (document.querySelector('dialog[open]')) return
          deferred?.disconnect()
          deferred=undefined
          void Promise.all([browser.state(),api.modules.hostPerformance.collectionStatus()]).then(([state,host])=>{
            if (!disposed && (host.syncing || host.state==='running' || state.tabs.some(t=>t.source!=='manual'))) openBrowser()
          },()=>{})
        })
        deferred.observe(document.body,{subtree:true,childList:true,attributeFilter:['open']})
        return
      }
      setSideBySide(false)
      setHash('#/browser')
      window.location.hash='#/browser'
    }
    let received=false
    const off=browser?.onChange((reveal,needsInput)=>{
      received=true
      setWaiting(needsInput)
      if (reveal) openBrowser()
    })
    void browser?.state().then(state=>{if (!received) setWaiting(state.tabs.some(t=>t.waiting))},()=>{})
    const follow=api?.preferences?.onAutomation(openBrowser)
    const openSettings=()=>{
      if (!api?.preferences || document.querySelector('dialog[open]')) return
      window.location.hash='#/settings'
    }
    const open=api?.preferences?.onOpen(openSettings)
    function shortcut(event:KeyboardEvent) {
      if ((event.ctrlKey||event.metaKey) && !event.shiftKey && !event.altKey && event.key===',' && api?.preferences) {
        event.preventDefault()
        openSettings()
      }
    }
    window.addEventListener('keydown',shortcut)
    return ()=>{
      disposed=true
      deferred?.disconnect()
      received=true
      off?.();follow?.();open?.()
      window.removeEventListener('resize',resize)
      window.removeEventListener('keydown',shortcut)
    }
  }, [browser,api])
  useEffect(() => {
    document.title = 'PushCenter ' + current.name
    window.scrollTo(0, 0)
    business.current?.scrollTo(0,0)
  }, [current.href, current.name])
  const content = <>
    <Navigation pages={pages} current={current} docked={docked} waiting={waiting}
      toggle={canDock?()=>setSideBySide(v=>!v):undefined}/>
    <div className={'work-layout'+(docked?' docked':fullBrowser?' full-browser':'')}
      style={docked?{gridTemplateColumns:leftWidth+'px 1px minmax(0,1fr)'}:undefined}>
      <div className="main-work" ref={business} hidden={fullBrowser}>
        {settings && <Settings api={settings}/>}
        {current.href === '#/schedule' && <DailySchedule />}
        {item ? <Composer key={item.key} active={home} {...{ catalog, item, select, date, setDate }} /> :
          home && <main className="wrap"><h1>推送中心</h1><p>暂时没有可用的推送模板。</p></main>}
        {catalog.modules.map(module => <ModuleView key={module.id} module={module} active={active === module}
          selectedTemplate={item?.module === module ? item.template : undefined} selectTemplate={id => select(module.id + '/' + id)}
          date={date} setDate={setDate} preview={id => {
            select(module.id + '/' + id)
            window.location.hash = '#/'
          }} />)}
      </div>
      {docked && <div className="rail-size" role="separator" aria-label="分屏宽度" aria-orientation="vertical"
        tabIndex={0} aria-valuenow={leftWidth} aria-valuemin={445} aria-valuemax={width-445}
        onDoubleClick={()=>setSplit(.5)}
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setSplit(e.clientX/width)}}
        onKeyDown={e=>{
          if(e.key==='ArrowLeft'||e.key==='ArrowRight') {
            e.preventDefault()
            setSplit((leftWidth+(e.key==='ArrowRight'?16:-16))/width)
          }
        }}/>}
      {browser && (fullBrowser||docked||assistantActive) && <ShopBrowserPanel api={browser} docked={docked}
        active={fullBrowser||docked} onAssistantActive={setAssistantActive}/>}
    </div>
  </>
  return catalog.modules.reduceRight<ReactNode>((children, { Provider, id }) =>
    Provider ? <Provider key={id}>{children}</Provider> : children, content)
}
