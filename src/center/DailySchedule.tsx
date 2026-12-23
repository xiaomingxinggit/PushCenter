import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Recipient, Recipients, selectedCount, targetId, targetName, targetSummary } from './Recipients.tsx'
import { clean, intervalLabel, periodRange, periods, titles, todayShanghai } from './common.ts'
import { reportTitles } from './attachments.ts'
import { beijingClock, dailySlot, earliestTime, validTime, type DailySettings, type DailyStatus } from './schedule.ts'
import { Icon } from './Icon.tsx'
import { DingTalkProgress } from './DingTalkProgress.tsx'
import './schedule.css'

const explain = (e:unknown) => e instanceof Error ? clean(e.message) : '无法读取定时任务，请检查本机服务。'

export function Startup({settings=false}:{settings?:boolean}) {
  const api=window.desktopRuntime?.browser
  const [enabled,setEnabled]=useState<boolean|null>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    if (!api) return
    void api.startup().then(setEnabled,reason=>setError(explain(reason)))
  },[api])
  async function toggle(value:boolean) {
    if (!api || busy) return
    setBusy(true)
    setEnabled(value)
    setError('')
    try {setEnabled(await api.setStartup(value))}
    catch(reason) {setEnabled(enabled);setError(explain(reason))}
    finally {setBusy(false)}
  }
  if (!api) return null
  return <>
    {enabled!=null && <label className="daily-autostart">
      <input type="checkbox" aria-label="登录 Windows 后自动运行" checked={enabled} disabled={busy} onChange={e=>toggle(e.target.checked)}/>
      {!settings && '登录 Windows 后自动运行'}
    </label>}
    {enabled===null && settings && <small>当前运行方式不可用</small>}
    {error && <p role="alert">{error}</p>}
  </>
}

const frequency={day:'每天',week:'每周一',month:'每月 1 日'}
const spans={day:'昨天',week:'上个自然周',month:'上个自然月'}
const reportName=(t:DailySettings)=>reportTitles[t.kind]+titles[t.period??'day']
const blank:DailySettings = {id:'',revision:0,name:'',time:'10:05',enabled:false,kind:'studio',period:'day',contacts:[],groups:[]}
type Dialog = {action:'delete'|'edit';task:DailySettings}
const listNames=(t:DailySettings)=>[...t.contacts,...t.groups].map(targetName).join('、')
const phases = {
  waiting:'等待采集',preparing:'正在采集',ready:'等待发送',sending:'正在发送',submitted:'已提交',
  failed:'执行失败',uncertain:'待核实',missed:'错过发送',cancelled:'已取消',stopped:'已停止',
}

function TaskDialog({model,busy,error,close,save,remove}:{
  model:Dialog;busy:boolean;error:string;close:()=>void
  save:(task:DailySettings)=>void;remove:(task:DailySettings)=>void
}) {
  const [draft,setDraft]=useState(model.task)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const modal=dialog.current!
    modal.showModal()
    return ()=>modal.close()
  },[])
  const editing=model.action==='edit'
  const period=draft.period??'day'
  const preparation=validTime(draft.time)&&draft.time>=earliestTime?beijingClock(dailySlot(todayShanghai(),draft.time,period).prepareAt):''
  const incomplete=draft.contacts.some(p=>!p.department)
  const disabled=busy || !clean(draft.name) || !preparation || incomplete || (draft.enabled&&!selectedCount(draft))
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!disabled) save(draft)
  }
  return <dialog ref={dialog} aria-labelledby="daily-settings" className="dispatch-modal daily-modal"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <h2 id="daily-settings">{editing?draft.id?'编辑定时任务':'新建定时任务':'删除定时任务'}</h2>
    {editing ? <>
      <form id="daily-fields" onSubmit={submit}>
        <label>任务名称<input value={draft.name} required maxLength={60} disabled={busy} placeholder="例如 运营组早报"
          onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        <label>推送内容<select value={draft.kind} disabled={busy}
          onChange={e=>setDraft({...draft,kind:e.target.value as DailySettings['kind']})}>
          <option value="studio">主播业绩</option>
          <option value="shop">抖店运营</option>
          <option value="douyin">抖音每日数据</option>
          <option value="video">视频组</option>
          <option value="pdd">拼多多</option>
        </select></label>
        <label>报告周期<select value={period} disabled={busy}
          onChange={e=>setDraft({...draft,period:e.target.value as DailySettings['period']})}>
          {periods.map(p=><option key={p} value={p}>{titles[p]}　{frequency[p]}</option>)}
        </select></label>
        <label>发送时间<input required type="time" min={earliestTime} step={60} value={draft.time} disabled={busy}
          onChange={e=>setDraft({...draft,time:e.target.value})}/></label>
        <p>{frequency[period]}发送{spans[period]}的{titles[period]}，最早北京时间 10:00。
          {preparation && preparation+' 开始采集。'}延迟超过 10 分钟不补发。</p>
      </form>
      <Recipients value={draft} onChange={selection=>setDraft({...draft,...selection})} allowGroups disabled={busy}/>
      {incomplete && <p role="alert">请先补充所选联系人的完整部门。</p>}
      <label className="daily-toggle"><input type="checkbox" checked={draft.enabled} disabled={busy}
        onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>启用定时推送</label>
      {draft.enabled && !selectedCount(draft) && <p>启用前请选择至少一位联系人或一个群。</p>}
    </> : <>
      <p>确定删除「{clean(draft.name)}」吗？删除后将停止这项任务，已保存的收件人和报表会保留。</p>
      <p className="dispatch-summary">{reportName(draft)}　{frequency[period]} {draft.time}</p>
      <p>{listNames(draft)||'未设置收件人'}</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="dispatch-actions">
      <button type="button" disabled={busy} onClick={close}>取消</button>
      {editing ? <button type="submit" form="daily-fields" className="primary" disabled={disabled}>
        {busy?'正在保存':'保存任务'}</button> :
        <button type="button" className="daily-delete" disabled={busy} onClick={()=>remove(draft)}>确认删除</button>}
    </div>
  </dialog>
}

function TaskRow({status,busy,open,toggle}:{
  status:DailyStatus;busy:boolean;open:(d:Dialog)=>void;toggle:(s:DailySettings)=>void
}) {
  const {settings:t,next,last}=status
  const period=t.period??'day'
  const disabled=busy || last?.phase==='sending'
  return <li className="task-row">
    <div className="task-summary">
      <span className="daily-icon"><Icon name={t.kind==='studio'||t.kind==='video'?'chart':'shop'}/></span>
      <div className="task-name">
        <h2>{clean(t.name)}</h2><p>{reportName(t)}</p>
      </div>
      <div className="task-when"><strong>{frequency[period]} {t.time}</strong><p>{next?'下次 '+next.day:'暂无安排'}</p></div>
      <div className="task-target"><strong>{targetSummary(t)}</strong><p title={listNames(t)}>{listNames(t)||'未设置'}</p></div>
      <span className={'daily-state'+(t.enabled?' is-active':'')}>{t.enabled?'已启用':'已暂停'}</span>
      <div className="task-actions">
        <button type="button" className="plain" disabled={disabled} onClick={()=>toggle(t)}>{t.enabled?'暂停':'启用'}</button>
        <button type="button" className="plain" disabled={disabled} onClick={()=>open({action:'edit',task:t})}>编辑</button>
        <button type="button" className="plain" disabled={disabled} onClick={()=>open({action:'delete',task:t})}>删除</button>
      </div>
    </div>
    <details className="task-details">
      <summary>查看详情<span className={last?.phase}>{last?phases[last.phase]+'  '+
        intervalLabel(periodRange(last.reportDate,last.period??'day'))+' '+titles[last.period??'day']:'暂无执行记录'}</span></summary>
      <p>{next ? next.day+' '+beijingClock(next.prepareAt)+' 开始采集，'+t.time+' 发送 '+
        intervalLabel(periodRange(next.reportDate,period))+' 的'+titles[period]+'。':'任务已暂停。'}</p>
      {last && <p>最近执行　{clean(last.message)}　已提交 {last.submitted} / {last.total} 条</p>}
      <div>{[...t.contacts,...t.groups].map(target=><Recipient key={targetId(target)} target={target}/>)}</div>
    </details>
  </li>
}

export function DailySchedule() {
  const api=window.desktopRuntime
  const [items,setItems]=useState<DailyStatus[]>()
  const [modal,setModal]=useState<Dialog>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [warning,setWarning]=useState('')
  const [filter,setFilter]=useState('all')
  const [search,setSearch]=useState('')
  const [version,setVersion]=useState(0)
  const generation=useRef(0)
  const launcher=useRef<HTMLElement|null>(null)
  const create=useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if (!api?.dailyTasks || busy) return
    let timer:ReturnType<typeof setTimeout>
    let active=true
    async function refresh() {
      const token=++generation.current
      let delay=15000
      clearTimeout(timer)
      try {
        const next=await api!.dailyTasks!()
        if (!active || token!==generation.current) return
        setItems(next)
        setWarning('')
        if (next.some(t=>t.last && ['waiting','preparing','ready','sending'].includes(t.last.phase))) delay=2500
      } catch(e) {if(active && token===generation.current)setWarning(explain(e))}
      finally {if(active && token===generation.current)timer=setTimeout(refresh,delay)}
    }
    void refresh()
    window.addEventListener('focus',refresh)
    return ()=>{active=false;clearTimeout(timer);window.removeEventListener('focus',refresh)}
  },[api,busy,version])

  function open(dialog:Dialog) {
    launcher.current=document.activeElement as HTMLElement
    setError('')
    setModal(dialog)
  }
  function close() {
    setModal(undefined)
    setError('')
    requestAnimationFrame(()=>{
      if(launcher.current?.isConnected) launcher.current.focus()
      else create.current?.focus()
    })
  }
  function clearFilters() {setFilter('all');setSearch('')}
  async function apply(task:DailySettings,remove=false) {
    if (!api?.saveDailyTask || !api.deleteDailyTask || busy) return
    generation.current++
    setBusy(true)
    setError('')
    setWarning('')
    try {
      if (remove) {
        await api.deleteDailyTask({id:task.id,revision:task.revision})
        setItems(old=>old?.filter(({settings:s})=>s.id!==task.id))
      } else {
        const updated=await api.saveDailyTask(task)
        setItems(old=>task.id ? old?.map(t=>t.settings.id===task.id?updated:t) : [...old??[],updated])
        if (modal) clearFilters()
      }
      if (modal) close()
    } catch(e) {setError(explain(e))}
    finally {setBusy(false);setVersion(v=>v+1)}
  }

  const enabled=items?.filter(t=>t.settings.enabled).length??0
  const rows=items?.filter(({settings:t})=>(filter==='all' || (filter==='enabled')===t.enabled) &&
    clean([t.name,t.time,reportName(t),frequency[t.period??'day'],listNames(t)].join(' ')).toLowerCase().includes(clean(search).toLowerCase()))
    .sort((a,b)=>a.settings.time.localeCompare(b.settings.time))
  return <main className="wrap schedule-page" aria-labelledby="daily-heading">
    <header className="schedule-top">
      <div>
        <h1 id="daily-heading">定时任务</h1>
        <p>{items?.length?'共 '+items.length+' 项，已启用 '+enabled+' 项。':''}北京时间 10:00 起，日报每天发，周报周一发，月报每月 1 日发。</p>
      </div>
      <button type="button" className="primary" disabled={busy||!items} ref={create}
        onClick={()=>open({action:'edit',task:blank})}><Icon name="plus"/>新建任务</button>
    </header>
    <DingTalkProgress/>
    {(warning || (!modal && error)) && <p role="alert">{warning||error}
      {warning && <button className="plain" onClick={()=>setVersion(v=>v+1)}>重新加载</button>}</p>}
    {!items && !warning && <p role="status">正在读取定时任务…</p>}
    {items && <section className="task-list" aria-label="任务列表">
      {items.length ? <>
        <div className="task-tools">
          <div className="segmented" role="group" aria-label="筛选任务">
            {[['all','全部'],['enabled','已启用'],['paused','已暂停']].map(([key,label])=>
              <button key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label}</button>)}
          </div>
          <label><Icon name="search"/><input type="search" aria-label="搜索任务" placeholder="搜索任务、报表或收件人"
            value={search} onChange={e=>setSearch(e.target.value)}/></label>
        </div>
        {rows?.length ? <ul>{rows.map(item=><TaskRow key={item.settings.id} status={item} busy={busy} open={open}
          toggle={t=>t.enabled||selectedCount(t)?void apply({...t,enabled:!t.enabled}):open({action:'edit',task:{...t,enabled:true}})}/>)}</ul>
          : <div className="empty"><h2>没有匹配的任务</h2><button onClick={clearFilters}>清除筛选</button></div>}
      </> : <div className="empty">
        <Icon name="clock"/><h2>还没有定时任务</h2>
        <p>为主播业绩、抖店运营、抖音每日数据、视频组或拼多多选择周期、发送时间和钉钉收件人。</p>
      </div>}
    </section>}
    <section className="daily-runtime">
      <div>
        <h2>后台运行</h2>
        <p>{api?.browser?'关闭主窗口后，软件会留在托盘运行。从托盘完全退出会停止计时。':'关闭网页后，定时任务仍会执行。请保持本机服务运行。'}</p>
        <p>执行时请保持电脑解锁，确保钉钉和所需店铺账号在线。</p>
      </div>
      <Startup/>
    </section>
    {modal && <TaskDialog model={modal} busy={busy} error={error} close={close}
      save={task=>void apply(task)} remove={task=>void apply(task,true)}/>}
  </main>
}
