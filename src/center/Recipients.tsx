import { useEffect, useState } from 'react'
import type { Contact, StudioGroup } from '../runtime.ts'
import { clean } from './common.ts'
import { RecipientEditor, type EditTarget, type Target } from './RecipientEditor.tsx'
import { Icon } from './Icon.tsx'
import './recipients.css'

export type Selection = {contacts:Contact[];groups:StudioGroup[]}
export const emptySelection:Selection = {contacts:[],groups:[]}
export const targetId=(p:Target)=>'nickname' in p ? [p.nickname,p.realName,p.role].join('|')
  : [p.name,p.organization].join('|').replaceAll('（','(').replaceAll('）',')')
const fingerprint=(p:Target)=>'nickname' in p ? [targetId(p),p.department].join('|')
  : [targetId(p),p.name,p.organization,p.members,p.confidential??true].join('|')
export const targetName=(p:Target)=>clean('nickname' in p ?
  p.nickname===p.realName?p.nickname:p.nickname+'（'+p.realName+'）' : p.name)
export const selectedCount=(s:Selection)=>s.contacts.length+s.groups.length
export const targetSummary=(s:Selection)=>[
  s.contacts.length ? s.contacts.length+' 位联系人' : '',
  s.groups.length ? s.groups.length+' 个群' : '',
].filter(Boolean).join('，') || '尚未选择收件人'

export function Recipient({target:p}:{target:Target}) {
  return <span className="dispatch-person">{targetName(p)}
    {'nickname' in p ? <><span>{clean(p.role)}</span><small>{clean(p.department||'未填写完整部门')}</small></>
      : <><span>{p.confidential===false?'普通内部群':'内部保密群'}</span>
        <small>{clean(p.organization)}　{p.members} 人</small></>}
  </span>
}

type RecipientProps = {value:Selection;onChange:(selection:Selection)=>void;allowGroups:boolean;disabled:boolean}

export function Recipients(props:RecipientProps | {manage:true}) {
  const manage='manage' in props
  const {value,onChange,allowGroups,disabled}:RecipientProps=manage ?
    {value:emptySelection,onChange:()=>{},allowGroups:true,disabled:false} : props
  const api=window.desktopRuntime
  const [list,setList]=useState<Selection>(emptySelection)
  const [editor,setEditor]=useState<EditTarget>()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [search,setSearch]=useState('')
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    let active=true
    setLoading(true)
    setError('')
    void Promise.all([api?.contacts?.()??[],api?.groups?.()??[]]).then(([contacts,groups])=>{
      if (active) setList({contacts,groups})
    },e=>{if(active)setError(e instanceof Error?clean(e.message):'无法读取收件人。')})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[api,retry])

  function toggle(target:Target,checked:boolean) {
    const other=(p:Target)=>targetId(target)!==targetId(p)
    const contacts=value.contacts.filter(other), groups=value.groups.filter(other)
    if (checked) {
      if ('nickname' in target) contacts.push(target)
      else groups.push(target)
    }
    onChange({contacts,groups})
  }

  async function save(target:Target) {
    if ('nickname' in target) {
      const contacts=api?.saveContact?await api.saveContact(target):[target]
      const person=contacts.find(p=>targetId(p)===targetId(target))
      if (!person) throw new Error('未找到刚保存的联系人，请重试。')
      setList({...list,contacts})
      if(api?.saveContact) toggle(person,true)
      else onChange({contacts:[person],groups:[]})
    } else {
      if(!api?.saveGroup) throw new Error('当前环境无法核验群资料。')
      const groups=await api.saveGroup(target)
      const group=groups.find(g=>fingerprint(g)===fingerprint(target))
      if (!group) throw new Error('群资料已变化，请重新核对。')
      setList({...list,groups})
      const previous=editor?.kind==='group'?editor.group:undefined
      const keep=value.groups.filter(g=>targetId(g)!==targetId(group) && (!previous||targetId(g)!==targetId(previous)))
      onChange({contacts:value.contacts,groups:[...keep,group]})
    }
    setSearch('')
  }

  const targets:Target[]=[...list.contacts,...(allowGroups?list.groups:[])]
  const matches=targets.filter(p=>clean(Object.values(p).join(' ')).toLowerCase().includes(clean(search).toLowerCase()))
  const chosen=[...value.contacts,...value.groups]
  const stale=chosen.filter(p=>!targets.some(t=>fingerprint(p)===fingerprint(t)))
  return <section className="target-picker" aria-label={manage?'管理收件人':'选择收件人'}>
    <div className="dispatch-heading">
      <strong>{manage?targetSummary(list):'收件人'}</strong>
      <button type="button" className="plain" disabled={disabled||loading} onClick={()=>setEditor({kind:'person'})}>
        <Icon name="plus"/>{api?.saveContact?'新增联系人':'填写联系人'}</button>
      {allowGroups && api?.saveGroup && <button type="button" className="plain" disabled={disabled||loading}
        onClick={()=>setEditor({kind:'group'})}><Icon name="plus"/>新增群聊</button>}
    </div>
    {loading ? <p role="status">正在读取收件人…</p> : error ? <p role="alert">{error}
      <button type="button" className="plain" onClick={()=>setRetry(retry+1)}>重试</button></p> : <>
      {targets.length>5 && <input type="search" aria-label="搜索收件人" placeholder="搜索姓名、群名称或企业" value={search}
        onChange={e=>setSearch(e.target.value)}/>}
      {stale.map(p=><p key={targetId(p)} role="alert">{targetName(p)} 的资料已变化，请重新选择。
        <button type="button" className="plain" disabled={disabled} onClick={()=>toggle(p,false)}>移除</button></p>)}
      {matches.length ? <fieldset className="dispatch-contacts" disabled={disabled} aria-label="收件人">
        {matches.map(p=><div key={targetId(p)} className="target-row">
          {manage?<Recipient target={p}/>:<label>
            <input type="checkbox" checked={chosen.some(c=>fingerprint(c)===fingerprint(p))}
              onChange={e=>toggle(p,e.target.checked)}/>
            <Recipient target={p}/>
          </label>}
          {'nickname' in p ? !p.department && api?.saveContact &&
            <button type="button" className="plain" onClick={()=>setEditor({kind:'person',person:p})}>补充部门</button>
            : api?.saveGroup && <button type="button" className="plain" aria-label={'更新群资料 '+targetName(p)}
              onClick={()=>setEditor({kind:'group',group:p})}>更新</button>}
        </div>)}
      </fieldset> : <p className="target-empty">{search?'未找到匹配的收件人。':
        api?.recognizeScreenshot?'新增收件人时可粘贴钉钉资料截图，自动填写信息。':'请先填写收件人资料。'}</p>}
    </>}
    {!manage && <p className="dispatch-summary" role="status">{targetSummary(value)}</p>}
    {editor && <RecipientEditor target={editor} close={()=>setEditor(undefined)} save={save}/>}
  </section>
}
