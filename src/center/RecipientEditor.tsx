import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Contact, StudioGroup } from '../runtime.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'
import { parseScreenshot } from './ocr.ts'

export type Target = Contact | StudioGroup
export type EditTarget = {kind:'person'; person?:Contact} | {kind:'group'; group?:StudioGroup}
const personFields = [['nickname','钉钉昵称'],['realName','真实姓名'],['role','职务'],['department','完整部门']] as const
const fields = {nickname:'钉钉昵称',realName:'姓名',role:'职务',department:'部门',name:'群名称',
  organization:'所属企业',members:'群人数',confidential:'群类型'} as const
const maxSize = 8 * 1024 * 1024

// 统一图片格式并丢弃元数据。原图和识别结果只留在本次表单内。
async function toPng(file:File) {
  if (file.size > maxSize || !['image/png','image/jpeg','image/webp'].includes(file.type)) {
    throw new Error('请选择 8 MB 以内的 PNG、JPEG 或 WebP 截图。')
  }
  const image = await createImageBitmap(file).catch(()=>{ throw new Error('截图无法读取，请重新截图。') })
  const {width,height} = image
  const canvas = document.createElement('canvas')
  try {
    if (Math.max(width,height)>10000 || width*height>16_000_000) throw new Error('图片过大，请裁剪到资料区域后重试。')
    canvas.width=width
    canvas.height=height
    const ctx=canvas.getContext('2d',{alpha:false})
    if (!ctx) throw new Error('截图无法读取。')
    ctx.fillStyle='white'
    ctx.fillRect(0,0,width,height)
    ctx.drawImage(image,0,0)
  } finally { image.close() }
  const data=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'))
  if (!data || data.size>maxSize) throw new Error('截图过大，请裁剪后重试。')
  return new Uint8Array(await data.arrayBuffer())
}

export function RecipientEditor({target,close,save}:{
  target:EditTarget; close:()=>void; save:(target:Target)=>Promise<void>
}) {
  const api=window.desktopRuntime
  const dialog=useRef<HTMLDialogElement>(null)
  const picker=useRef<HTMLInputElement>(null)
  const person=target.kind==='person'
  const original=target.kind==='person' ? target.person : target.group
  const [data,setData]=useState<Partial<Contact & StudioGroup>>(original ?? {})
  const [error,setError]=useState('')
  const [progress,setProgress]=useState('')
  const [lines,setLines]=useState<string[]>([])
  const [detected,setDetected]=useState<string[]>([])
  const busy=!!progress
  const title=person ? original?'补充部门':'新增联系人' : original?'更新群资料':'新增群聊'

  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])

  async function recognize(file?:File) {
    if (!file || busy || !api?.recognizeScreenshot) return
    setError('')
    setLines([])
    setDetected([])
    setProgress('正在本机识别截图…')
    try {
      const text=await api.recognizeScreenshot(await toPng(file))
      setLines(text.map(clean).filter(Boolean))
      const found=parseScreenshot(text,target.kind)
      if (target.kind==='person' && target.person) {
        const p=target.person
        if (personFields.some(([key])=>key!=='department' && found[key] && found[key]!==p[key])) {
          throw new Error('截图中的联系人与当前选择不符，请核对。')
        }
        if (!found.department) throw new Error('未识别到完整部门，请手动补充。')
        setData({...p,department:found.department})
        setDetected(['部门'])
      } else {
        const keys=Object.keys(found) as (keyof typeof fields)[]
        if (!keys.length) throw new Error('没有识别到可填的字段。请换一张清晰截图，或手动填写。')
        // 新截图可能属于其他收件人，不把未识别项与上一位的资料拼接。
        setData(found)
        setDetected(keys.map(key=>fields[key]))
      }
    } catch(e) {setError(e instanceof Error ? clean(e.message) : '识别失败，请手动填写。')}
    finally {setProgress('')}
  }

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setError('')
    setProgress(person?'正在保存…':'正在打开钉钉核验群资料…')
    try {
      if (person) {
        const department=data.department?.trim()
        await save({nickname:data.nickname!.trim(),realName:data.realName!.trim(),role:data.role!.trim(),
          ...(department?{department}:{})})
      } else {
        await save({name:data.name!.trim(),organization:data.organization!.trim(),members:data.members!,confidential:data.confidential})
      }
      close()
    } catch(reason) {setError(reason instanceof Error ? clean(reason.message) : '保存失败，请核对资料。')}
    finally {setProgress('')}
  }

  return <dialog className="dispatch-modal recipient-editor" ref={dialog} aria-labelledby="target-title"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}
    onPaste={e=>{
      const file=Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/'))
      if(file) {e.preventDefault();void recognize(file)}
    }}>
    <form onSubmit={submit}>
      <h2 id="target-title">{title}</h2>
      {api?.recognizeScreenshot && <>
        <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="选择资料截图"
          onChange={e=>{void recognize(e.target.files?.[0]);e.target.value=''}}/>
        <button type="button" className="target-drop" disabled={busy} onClick={()=>picker.current?.click()}
          onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void recognize(e.dataTransfer.files[0])}}>
          <Icon name="scan"/><span>选择截图识别<small>也可拖入或按 Ctrl + V 粘贴裁剪好的资料</small></span>
        </button>
        {detected.length>0 && <p role="status">已填入{detected.join('、')}，请核对并补齐其余信息。</p>}
        {lines.length>0 && <details><summary>查看识别原文</summary><p>{lines.join('\n')}</p></details>}
      </>}
      {person ? <>
        {personFields.map(([key,label])=><label key={key}>{label}
          <input name={key} value={data[key]??''} onChange={e=>setData({...data,[key]:e.target.value})}
            disabled={busy} readOnly={!!original && key!=='department'} required={key!=='department'||!!original}
            autoComplete="off" maxLength={key==='department'?140:24} minLength={key==='department'?1:2}
            placeholder={key==='department'?'公司-运营部-直播组':undefined}/>
        </label>)}
        <p>直接发送和定时推送需要单聊标题下的完整部门。仅复制附件时可留空。</p>
      </> : <>
        <label>群名称<input required disabled={busy} minLength={2} maxLength={48} value={data.name??''}
          onChange={e=>setData({...data,name:e.target.value})}/></label>
        <label>所属企业<input required disabled={busy} minLength={2} maxLength={80} value={data.organization??''}
          onChange={e=>setData({...data,organization:e.target.value})}/></label>
        <label>群人数<input required disabled={busy} type="number" min={2} max={100000} step={1} value={data.members??''}
          onChange={e=>setData({...data,members:e.target.value?e.target.valueAsNumber:undefined})}/></label>
        <label>群类型<select aria-label="群类型" required disabled={busy} value={String(data.confidential??'')}
          onChange={e=>setData({...data,confidential:e.target.value?e.target.value==='true':undefined})}>
          <option value="">请选择群类型</option>
          <option value="true">内部保密群</option>
          <option value="false">普通内部群</option>
        </select></label>
        <p>保存时会在钉钉中核验群名称、企业、人数和群类型，不会发送消息。</p>
      </>}
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="dispatch-actions">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="primary" disabled={busy}>{person ? api?.saveContact?'保存为常用联系人':'使用联系人' : '核验并保存群聊'}</button>
      </div>
    </form>
  </dialog>
}
