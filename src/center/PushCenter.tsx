import { Activity, useEffect, useState, type ReactNode } from 'react'
import logo from '../assets/LOGO.jpg'
import { modulePath, type Catalog, type PushModule, type WorkspaceProps } from './catalog.ts'
import { addDays, clean, todayShanghai, validDay } from './common.ts'
import { Icon } from './Icon.tsx'
import { DailySchedule } from './DailySchedule.tsx'
import { ShopBrowserPanel } from './ShopBrowserPanel.tsx'
import { DingTalk } from './DingTalk.tsx'
import { StudioGroupTask } from './StudioGroupTask.tsx'
import { saveFile } from './save.ts'

function Navigation({ catalog, active, browsing }: { catalog: Catalog; active?: PushModule; browsing:boolean }) {
  return <header className="topbar">
    <div className="wrap">
      <a className="brand" href="#/"><img src={logo} alt="" width="35" height="35" />PushCenter</a>
      <nav aria-label="主导航">
        <a href="#/" aria-current={!active && !browsing ? 'page' : undefined}>推送中心</a>
        {catalog.modules.map(m => <a key={m.id} href={modulePath(m)} aria-current={active === m ? 'page' : undefined}>
          {clean(m.name)}
        </a>)}
        {window.desktopRuntime?.browser && <a href="#/browser" aria-current={browsing?'page':undefined}>内置浏览器</a>}
      </nav>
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

function Composer({ catalog, item, select, date, setDate }: ComposerProps) {
  const { module, template } = item
  const draft = template.useDraft(date)
  const ready = draft.status === 'ready'
  const [phone, setPhone] = useState(false)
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
    id: m.id, label: clean(m.name), items: catalog.templates.filter(t => t.module === m && t.template.scope !== 'bundle'),
  }))
  groups.push({ id: 'combined', label: '组合推送', items: catalog.templates.filter(t => t.template.scope === 'bundle') })
  const pictures = !!(window.desktopRuntime?.savePictures && template.scope)
  return <main className="wrap center-home">
    <div className="center-sidebar">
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
          {(template.scope === 'bundle' ? catalog.modules.filter(m => m.templates.some(t => t.scope && t.scope !== 'bundle')) : [module])
            .map(m => <a key={m.id} href={modulePath(m)}>{clean(m.name)}<Icon name="arrow" /></a>)}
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
        {template.scope && ready && <DingTalk draft={draft} onResult={text => setNotice({ date, text })} />}
      </div>
      <small role="status">{notice?.date === date ? <>{notice.text}
        {notice.folder && <button className="plain show-folder" onClick={() => {
          void window.desktopRuntime?.openPictures?.(notice.folder!).catch(() => setNotice({date, text:'请在下载目录的 PushCenter 文件夹中查看。'}))
        }}>打开图片目录<Icon name="arrow" /></button>}</> :
          pictures ? template.scope === 'bundle' ? 'HTML 包含两个标签页。图片分为直播间、抖店两张，分别发送。' :
            '可导出独立 HTML 或手机长图，支持钉钉多人推送。' :
            '仅在本机预览和导出，不会自动发送。'}</small>
      {template.scope==='studio' && template.period==='day' && validDay(date) &&
        <StudioGroupTask key={date} date={date} draft={draft} />}
    </div>
    <DailySchedule />
    </div>
    <section className="center-preview" aria-label="推送预览">
      <header className="center-tools">
        <h2>内容预览</h2>
        <div className="segmented" role="group" aria-label="预览宽度">
          <button aria-pressed={!phone} onClick={() => setPhone(false)}><Icon name="monitor" />电脑</button>
          <button aria-pressed={phone} onClick={() => setPhone(true)}><Icon name="phone" />手机</button>
        </div>
      </header>
      <div className={'center-canvas' + (phone ? ' is-phone' : '')}>
        {ready ? <iframe sandbox="" title="推送预览" srcDoc={draft.html} /> :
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
  const [selected, select] = useState(() => {
    const combined = window.desktopRuntime?.dailyTask && catalog.templates.find(t => t.template.scope === 'bundle' && t.template.period === 'day')
    return combined ? combined.key : catalog.templates[0]?.key
  })
  const [date, setDate] = useState(() => addDays(todayShanghai(), -1))
  const active = catalog.active(hash)
  const browser=window.desktopRuntime?.browser
  const browsing=!!browser && hash==='#/browser'
  const item = catalog.templates.find(t => t.key === selected) ?? catalog.templates[0]
  useEffect(() => {
    const update = () => setHash(window.location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  useEffect(() => {
    return browser?.onChange(reveal=>{if (reveal) window.location.hash='#/browser'})
  }, [browser])
  useEffect(() => {
    document.title = 'PushCenter ' + (browsing ? '内置浏览器' : active ? clean(active.name) : '推送中心')
    window.scrollTo(0, 0)
  }, [active,browsing])
  const content = <>
    <Navigation catalog={catalog} active={active} browsing={browsing} />
    {browsing && <ShopBrowserPanel api={browser} />}
    {!browsing && !active && !item && <main className="wrap"><h1>推送中心</h1><p>暂时没有可用的推送模板。</p></main>}
    {!browsing && !active && item && <Composer key={item.key} {...{ catalog, item, select, date, setDate }} />}
    {catalog.modules.map(module => <ModuleView key={module.id} module={module} active={active === module}
      selectedTemplate={item?.module === module ? item.template : undefined} selectTemplate={id => select(module.id + '/' + id)}
      date={date} setDate={setDate} preview={id => {
        select(module.id + '/' + id)
        window.location.hash = '#/'
      }} />)}
  </>
  return catalog.modules.reduceRight<ReactNode>((children, { Provider, id }) =>
    Provider ? <Provider key={id}>{children}</Provider> : children, content)
}
