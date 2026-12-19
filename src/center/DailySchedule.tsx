import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Contact } from '../runtime.ts'
import { clean, todayShanghai } from './common.ts'
import { beijingClock, dailySlot, validTime, type DailySettings, type DailyStatus } from './schedule.ts'
import { Recipient } from './DingTalk.tsx'
import { Icon } from './Icon.tsx'
import './schedule.css'

const identity = (p:Contact) => [p.nickname,p.realName,p.role,p.department].join('|')
const explain = (e:unknown) => e instanceof Error ? clean(e.message) : '无法读取定时任务，请检查本机服务。'

function Startup() {
  const api=window.desktopRuntime?.browser
  const [enabled,setEnabled]=useState<boolean|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    if (!api) return
    void api.startup().then(setEnabled,reason=>setError(explain(reason)))
  },[api])
  async function toggle(value:boolean) {
    if (!api || busy) return
    setBusy(true)
    setError('')
    try {setEnabled(await api.setStartup(value))}
    catch(reason) {setError(explain(reason))}
    finally {setBusy(false)}
  }
  if (!api) return null
  return <>
    {enabled!==null && <label className="daily-autostart">
      <input type="checkbox" checked={enabled} disabled={busy} onChange={e=>toggle(e.target.checked)}/>
      登录 Windows 后自动运行
    </label>}
    {error && <p role="alert">{error}</p>}
  </>
}

export function DailySchedule() {
  const api=window.desktopRuntime
  const launcher=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const [status,setStatus]=useState<DailyStatus>()
  const [draft,setDraft]=useState<DailySettings>()
  const [people,setPeople]=useState<Contact[]>([])
  const [busy,setBusy]=useState(false)
  const [warning,setWarning]=useState('')
  const [error,setError]=useState('')
  const generation=useRef(0)

  useEffect(()=>{
    if (!api?.dailyTask) return
    let active=true
    let timer:ReturnType<typeof setTimeout>
    async function refresh() {
      const token=++generation.current
      let delay=15000
      clearTimeout(timer)
      try {
        const value=await api!.dailyTask!()
        if (!active || token!==generation.current) return
        setStatus(value)
        setWarning('')
        if (value.last && ['waiting','preparing','ready','sending'].includes(value.last.phase)) delay=2500
      } catch(e) {if (active && token===generation.current) setWarning(explain(e))}
      finally { if (active && token===generation.current) timer=setTimeout(refresh,delay) }
    }
    void refresh()
    window.addEventListener('focus',refresh)
    return ()=>{active=false;clearTimeout(timer);window.removeEventListener('focus',refresh)}
  },[api,status?.settings.revision])

  useEffect(()=>{
    if (draft && !dialog.current?.open) {
      launcher.current?.focus()
      dialog.current?.showModal()
    }
  },[draft])
  if (!api?.dailyTask || !api?.saveDailyTask || !api.contacts) return null
  const settings=status?.settings
  const next=status?.next
  const last=status?.last
  const active=!!settings?.enabled
  const sending=last?.phase==='sending'
  const summary=settings?.contacts.map(p=>clean(p.nickname)).join('、') || '未选择'
  const disabled=busy || sending || !draft || !validTime(draft.time) || (draft.enabled&&!draft.contacts.length)
  const preparation = draft && validTime(draft.time) ? beijingClock(dailySlot(next?.day ?? todayShanghai(),draft.time).prepareAt) : ''

  async function open() {
    setWarning('')
    setError('')
    setBusy(true)
    try {
      const [state,contacts]=await Promise.all([api!.dailyTask!(),api!.contacts!()])
      setPeople(contacts)
      setStatus(state)
      setDraft(state.settings)
    } catch(e) {setWarning(explain(e))}
    finally {setBusy(false)}
  }

  function toggle(person:Contact, checked:boolean) {
    if (!draft) return
    const keys=new Set(draft.contacts.map(identity))
    if (checked) keys.add(identity(person))
    else keys.delete(identity(person))
    setDraft({...draft,contacts:people.filter(p=>keys.has(identity(p)))})
  }

  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !draft) return
    setBusy(true)
    setError('')
    try {
      const updated=await api!.saveDailyTask!(draft)
      if (updated.settings.revision!==status?.settings.revision) generation.current++
      setStatus(updated)
      setWarning('')
      dialog.current?.close()
    } catch(e) {setError(explain(e))}
    finally {setBusy(false)}
  }

  return <section className="daily-card" aria-labelledby="daily-heading">
    <header>
      <h2 id="daily-heading"><Icon name="clock" />定时任务</h2>
      <button ref={launcher} type="button" className="plain" onClick={open} disabled={busy||sending}>定时设置</button>
    </header>
    {settings && <>
      <div className="daily-time">
        <strong>{settings.time}</strong>
        <span>每天 北京时间</span>
        <b className={active?'is-active':''}>{active?'已启用':'已暂停'}</b>
      </div>
      <p>昨天的日报，直播间和抖店各发一张图片</p>
      <dl>
        <dt>钉钉单聊</dt><dd>{summary}</dd>
        {next && <>
          <dt>下次发送</dt><dd>{next.day} {settings.time}</dd>
          <dt>报表日期</dt><dd>{next.reportDate}</dd>
        </>}
      </dl>
      {last && <div role="status" className={'daily-last '+last.phase}>
        <b>{last.reportDate} 日报</b>
        <span>{clean(last.message)}</span>
        {last.phase==='uncertain' && <span>已确认提交 {last.submitted} / {last.total} 张</span>}
      </div>}
      {active && next && <small>{beijingClock(next.prepareAt)} 开始采集，{api.browser ?
        '可关闭主窗口留在托盘。请保持电脑解锁，钉钉和三店账号在线。' :
        '请保持本机服务运行、电脑解锁和账号在线。'}</small>}
    </>}
    <Startup/>
    {warning && <p role="alert">{warning}</p>}
    <dialog ref={dialog} aria-labelledby="daily-settings" className="dispatch-modal daily-modal"
      onCancel={e=>{if(busy)e.preventDefault()}} onClose={()=>{setDraft(undefined);launcher.current?.focus()}}>
      {draft && <form onSubmit={save}>
        <h2 id="daily-settings">定时任务设置</h2>
        <p>每天将昨天的直播间日报和抖店日报按顺序发送到所选钉钉单聊。</p>
        <label className="daily-toggle"><input type="checkbox" checked={draft.enabled} disabled={busy}
          onChange={e=>setDraft({...draft,enabled:e.target.checked})} />启用定时推送</label>
        <label className="daily-clock">发送时间<input required type="time" step={60} value={draft.time} disabled={busy}
          onChange={e=>setDraft({...draft,time:e.target.value})} /></label>
        <p>北京时间{preparation && '，'+preparation+' 开始采集'}。最晚允许延迟 10 分钟启动发送，超时不补发。</p>
        <fieldset className="dispatch-contacts" disabled={busy}>
          <legend>收件人</legend>
          {people.map(p=><label key={identity(p)}>
            <input type="checkbox" disabled={!p.department} checked={draft.contacts.some(c=>identity(c)===identity(p))}
              onChange={e=>toggle(p,e.target.checked)} />
            <Recipient person={p} />
          </label>)}
          {(!people.length||people.some(p=>!p.department)) && <p>请先在「钉钉推送」中保存联系人并补齐部门。</p>}
        </fieldset>
        <p className="daily-note">{api.browser ?
          '关闭主窗口后，软件会留在托盘运行。请保持电脑解锁、钉钉和三店账号在线。从托盘完全退出会停止计时。' :
          '可关闭网页。运行时请保持本机服务开启，电脑解锁，钉钉、千川和抖店已登录。'}</p>
        {draft.enabled && <p className="dispatch-summary">{draft.contacts.length} 位收件人，每天 {draft.contacts.length*2} 张图片</p>}
        {error && <p role="alert">{error}</p>}
        <div className="dispatch-actions">
          <button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>取消</button>
          <button type="submit" disabled={disabled} className="primary">{busy?'正在保存':'保存设置'}</button>
        </div>
      </form>}
    </dialog>
  </section>
}
