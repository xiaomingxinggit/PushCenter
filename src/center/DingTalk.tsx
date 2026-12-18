import { useRef, useState } from 'react'
import { attachmentName, type Format, type Picture } from './attachments.ts'
import { clean } from './common.ts'
import type { BatchResult, Contact, Preview } from '../runtime.ts'
import type { Draft } from './catalog.ts'
import { Icon } from './Icon.tsx'

type Ready = Extract<Draft, { status:'ready' }>
type Plan = { preview: Preview; contacts: Contact[]; formats: Format[]; summary: string }
const fields = [['nickname','钉钉昵称'],['realName','真实姓名'],['role','职务'],['department','完整部门']] as const
const keyOf = (p:Contact) => [p.nickname,p.realName,p.role].join('|')
const nameOf = (p:Contact) => clean(p.nickname === p.realName ? p.nickname : p.nickname + '（' + p.realName + '）')
const messages = (plan:Plan) => plan.contacts.flatMap(contact => plan.formats.map(format =>
  ({contact, format, filename:attachmentName(plan.preview.name,format)})))
const toggle = <T,>(items:T[], item:T) => items.includes(item) ? items.filter(x=>x!==item) : [...items,item]
const failure = (e:unknown) => e instanceof Error ? clean(e.message) : '操作未完成，请检查钉钉窗口。'

export function Recipient({ person }: { person:Contact }) {
  return <span className="dispatch-person">{nameOf(person)} <span>{clean(person.role)}</span>
    {person.department && <small>{clean(person.department)}</small>}</span>
}

export function DingTalk({ draft, onResult }: { draft: Ready; onResult: (message:string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [people, setPeople] = useState<Contact[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<Contact>()
  const [adding, setAdding] = useState(false)
  const [html, setHtml] = useState(false)
  const [pictures, setPictures] = useState<Picture[]>([])
  const [plan, setPlan] = useState<Plan>()
  const [index, setIndex] = useState(-1)
  const [result, setResult] = useState<BatchResult | {submitted:null; error:string}>()
  const api = window.desktopRuntime
  const prepare = api?.prepareDingTalk
  if (api?.platform !== 'win32' || !prepare) return null
  const available = (draft.images ?? []).map(img=>img.kind)
  const recipients = people.filter(person => selected.includes(keyOf(person)))
  const formats:Format[] = html ? ['html'] : available.filter(kind => pictures.includes(kind))
  const total = (adding ? 1 : recipients.length) * formats.length
  const incomplete = recipients.find(p=>!p.department)
  const direct = !adding && !html && !!api.sendDingTalk
  const queue = plan ? messages(plan) : []
  const status = result?.submitted === null ? '推送结果待核实' : result?.error ? '已停止推送' : '已提交 ' + result?.submitted + ' 条消息'

  async function run(job:()=>Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    try { await job() }
    catch (e) { setError(failure(e)) }
    finally { locked.current = false; setBusy(false) }
  }

  function open() {
    setPeople([])
    setSelected([])
    setEditing(undefined)
    setAdding(!api?.contacts)
    setPlan(undefined)
    setResult(undefined)
    setIndex(-1)
    setHtml(!api?.sendDingTalk || !available.length)
    setPictures(api?.sendDingTalk ? available : [])
    setError('')
    dialog.current?.showModal()
    if (api?.contacts) void run(async () => {
      try {
        const saved = await api.contacts!()
        setPeople(saved)
        setAdding(!saved.length)
      } catch (e) { setAdding(true); throw e }
    })
  }

  function readContact(): Contact | undefined {
    if (!form.current?.reportValidity()) return
    const values = new FormData(form.current)
    const get = (field:string) => String(values.get(field) ?? '').trim()
    const department = get('department')
    return {nickname:get('nickname'),realName:get('realName'),role:get('role'),...(department ? {department} : {})}
  }

  function save() {
    const person = readContact()
    if (!person || !api?.saveContact) return
    void run(async () => {
      setPeople(await api.saveContact!(person))
      setSelected([...new Set([...selected,keyOf(person)])])
      setAdding(false)
    })
  }

  function currentPlan(): Plan | undefined {
    const person = adding && readContact()
    if (!total || (adding && !person)) return
    return { contacts:person ? [person] : recipients, formats, summary:clean(draft.message),
      preview:{ name:draft.filename, bytes:new TextEncoder().encode(draft.html), images:draft.images ?? [] } }
  }

  function copy(batch: Plan | undefined, next = 0) {
    if (!batch) return
    const jobs = messages(batch)
    const {contact,format,filename} = jobs[next]
    void run(async () => {
      await prepare!({ ...batch.preview, contact, format })
      if (jobs.length === 1) {
        dialog.current?.close()
        onResult('已核对联系人，' + filename + ' 已复制。请在' + nameOf(contact) + '的单聊粘贴并确认发送。')
      } else {
        setPlan(batch)
        setIndex(next)
      }
    })
  }

  function submit(batch:Plan) {
    if (!api?.sendDingTalk || result || batch.formats.includes('html') || batch.contacts.some(c=>!c.department)) return
    void run(async () => {
      try {
        const response = await api.sendDingTalk!({ ...batch.preview, contacts:batch.contacts,
          formats:batch.formats as Picture[], batchId:crypto.randomUUID() })
        setResult(response)
      } catch (e) {
        setResult({ submitted:null, error:failure(e) + ' 请先在钉钉核对，避免重复发送。' })
      }
    })
  }

  function close() {
    if (result) onResult(status + (result.error ? '，请在钉钉核对。' : '，请在钉钉查看送达状态。'))
    dialog.current?.close()
  }

  return <>
    <button className="dispatch-button" onClick={open}><Icon name="arrow" />钉钉推送</button>
    <dialog className="dispatch-modal" ref={dialog} aria-labelledby="dispatch-title"
      onCancel={e => { e.preventDefault(); if (!busy) close() }}>
      <h2 id="dispatch-title">{result ? status : index >= 0 ? '逐条复制' : plan ? '核对推送' : '钉钉推送'}</h2>
      <p>{plan?.summary ?? clean(draft.message)}</p>
      {!plan ? <form ref={form} onSubmit={e=>e.preventDefault()}>
        <fieldset className="dispatch-modes" disabled={busy}>
          <legend>发送内容</legend>
          <label><input type="radio" name="mode" checked={!html} disabled={!available.length}
            onChange={()=>setHtml(false)} />图片</label>
          <label><input type="radio" name="mode" checked={html} onChange={()=>setHtml(true)} />HTML 文件</label>
        </fieldset>
        {html ? <p>{draft.filename}，请在钉钉粘贴并确认发送。</p> :
          <fieldset className="dispatch-files" aria-label="选择图片" disabled={busy}>
            {available.map(kind=><label key={kind}>
              <input type="checkbox" checked={pictures.includes(kind)}
                onChange={()=>setPictures(toggle(pictures,kind))} />{attachmentName(draft.filename,kind)}
            </label>)}
          </fieldset>}
        {!adding ? <>
          <div className="dispatch-heading"><strong>收件人</strong>
            {api.saveContact && <button type="button" className="plain" disabled={busy}
              onClick={()=>{setEditing(undefined); setAdding(true); setError('')}}>新增联系人</button>}</div>
          <fieldset className="dispatch-contacts" aria-label="收件人" disabled={busy}>
            {people.map(p=><label key={keyOf(p)}>
              <input type="checkbox" checked={selected.includes(keyOf(p))}
                onChange={()=>setSelected(toggle(selected,keyOf(p)))} /><Recipient person={p} />
            </label>)}
          </fieldset>
          {direct && incomplete && <p>{nameOf(incomplete)} 缺少完整部门，补齐后可直接发送图片。
            <button className="plain" type="button" disabled={busy}
              onClick={()=>{setEditing(incomplete); setAdding(true); setError('')}}>补充部门</button></p>}
        </> : <>
          <div className="dispatch-heading"><strong>{editing ? '补充部门' : api.saveContact ? '新增联系人' : '手动填写'}</strong>
            {!!people.length && <button type="button" className="plain" disabled={busy}
              onClick={()=>{setAdding(false); setError('')}}>返回名单</button>}</div>
          {fields.map(([key,label])=><label key={key}>{label}
            <input name={key} disabled={busy} autoComplete="off" required={key!=='department'||!!editing}
              defaultValue={editing?.[key]} readOnly={!!editing && key!=='department'}
              minLength={key==='department'?1:2} maxLength={key==='department'?140:24}
              placeholder={key==='department'?'选填，如公司-运营部-直播组':undefined} />
          </label>)}
          {api.saveContact && <button type="button" className="plain" disabled={busy} onClick={save}>保存为常用联系人</button>}
        </>}
        {!adding && <p className="dispatch-summary" role="status">{recipients.length} 位收件人，{total} 条消息</p>}
        {error && <p role="alert">{error}</p>}
        <div className="dispatch-actions">
          <button type="button" disabled={busy} onClick={close}>取消</button>
          <button type="button" className={direct?'':'primary'} disabled={busy || !total} onClick={()=>copy(currentPlan())}>
            {total > 1 ? '逐条复制' : '定位并复制附件'}</button>
          {direct && <button type="button" className="primary" disabled={busy || !total || !!incomplete}
            onClick={()=>{setError(''); setPlan(currentPlan())}}>核对推送</button>}
        </div>
      </form> : index >= 0 ? <>
        <p className="dispatch-summary">第 {index+1} / {queue.length} 条</p>
        <Recipient person={queue[index].contact} />
        <p>{queue[index].filename} 已复制。请在该单聊粘贴并确认发送。</p>
        {error && <p role="alert">{error}</p>}
        <div className="dispatch-actions">
          <button disabled={busy} onClick={close}>结束复制</button>
          {index+1 < queue.length && <button className="primary" disabled={busy}
            onClick={()=>copy(plan,index+1)}>已手动发送，继续下一条</button>}
        </div>
      </> : <>
        <p className="dispatch-summary">{plan.contacts.length} 位收件人，{queue.length} 条消息</p>
        <ul className="dispatch-review">
          {plan.contacts.map((p,i)=><li key={keyOf(p)}>
            <Recipient person={p} />
            {plan.formats.map((f,j)=>{
              const n = i*plan.formats.length+j
              return <div key={f}>{queue[n].filename}
                {result && <strong>{result.submitted === null ? '待核实' : n < result.submitted ? '已提交' : n === result.submitted ? '待核实' : '未发送'}</strong>}
              </div>
            })}
          </li>)}
        </ul>
        {result ? <>
          {result.error ? <p role="alert">{result.error}{result.submitted !== null && ' 已停止后续推送。'}</p> : <p>已分别提交到钉钉单聊，送达和已读状态请在钉钉查看。</p>}
          <div className="dispatch-actions"><button className="primary" onClick={close}>完成</button></div>
        </> : <>
          <p role="status">{busy ? '正在提交，请保持钉钉在前台，暂勿操作键盘和剪贴板。' :
            '确认后将逐人打开钉钉单聊并依次发送图片。遇到异常会停止。'}</p>
          <div className="dispatch-actions">
            <button disabled={busy} onClick={()=>setPlan(undefined)}>返回修改</button>
            <button className="primary" disabled={busy} onClick={()=>submit(plan)}>确认发送 {queue.length} 条</button>
          </div>
        </>}
      </>}
    </dialog>
  </>
}
