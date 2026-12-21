import { useEffect, useRef, useState } from 'react'
import { attachmentName, type Format } from './attachments.ts'
import { clean } from './common.ts'
import type { BatchResult, DesktopRuntime, Preview } from '../runtime.ts'
import type { Draft } from './catalog.ts'
import { Icon } from './Icon.tsx'
import { DingTalkProgress } from './DingTalkProgress.tsx'
import { emptySelection, Recipient, Recipients, selectedCount, targetId, targetSummary, type Selection } from './Recipients.tsx'

type Props = { draft: Extract<Draft,{status:'ready'}>; onResult:(message:string)=>void }
type Plan = Selection & { preview:Preview; format:Format; summary:string }
const failure = (e:unknown) => e instanceof Error ? clean(e.message) : '操作未完成，请检查钉钉窗口。'

export function DingTalk(props:Props) {
  const [open,setOpen]=useState(false)
  const api=window.desktopRuntime
  if (api?.platform!=='win32' || !api.prepareDingTalk) return <DingTalkProgress/>
  return <>
    <button className="dispatch-button" onClick={()=>setOpen(true)}><Icon name="arrow"/>钉钉推送</button>
    {open ? <Dispatch {...props} api={api} dismiss={()=>setOpen(false)}/> : <DingTalkProgress/>}
  </>
}

function Dispatch({api,draft,onResult,dismiss}:Props & {api:DesktopRuntime;dismiss:()=>void}) {
  const image=draft.images?.[0]?.kind
  const [format,setFormat]=useState<Format>(api.sendDingTalk && image ? image : 'html')
  const [selection,setSelection]=useState<Selection>(emptySelection)
  const [plan,setPlan]=useState<Plan>()
  const [index,setIndex]=useState(-1)
  const [batchId,setBatchId]=useState('')
  const [result,setResult]=useState<BatchResult|{submitted:null;error:string}>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const locked=useRef(false)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])

  const direct=format!=='html' && !!api.sendDingTalk
  const warning=draft.html.includes('class="pc-warning"')
  const groups=direct && !warning
  const incomplete=selection.contacts.some(p=>!p.department)
  const total=selectedCount(selection)
  const queue=plan?[...plan.contacts,...plan.groups]:[]
  const resultError=result?.error || (result && result.submitted!==null &&
    (result.stopped?'本批次已停止。':result.blocked?'本条推送已拦截。':''))
  const status=result?.submitted===null?'推送结果待核实':result?.stopped?'已停止推送':
    resultError?'推送未完成':'已提交 '+result?.submitted+' 条消息'

  function currentPlan():Plan {
    return {...selection,format,summary:clean(draft.message),preview:{
      name:draft.filename,bytes:new TextEncoder().encode(draft.html),images:draft.images??[],
    }}
  }

  async function run(job:()=>Promise<void>) {
    if (locked.current) return
    locked.current=true
    setBusy(true)
    setError('')
    try {await job()}
    catch(e) {setError(failure(e))}
    finally {locked.current=false;setBusy(false)}
  }
  function copy(batch:Plan,i=0) {
    void run(async()=>{
      await api.prepareDingTalk!({...batch.preview,format:batch.format,contact:batch.contacts[i]})
      setPlan(batch)
      setIndex(i)
    })
  }
  function submit(batch:Plan) {
    if (batch.format==='html') return
    const picture=batch.format
    void run(async()=>{
      try {
        const id=crypto.randomUUID()
        setBatchId(id)
        setResult(await api.sendDingTalk!({...batch.preview,contacts:batch.contacts,groups:batch.groups,
          formats:[picture],batchId:id}))
      } catch(e) {
        setResult({submitted:null,error:failure(e)+' 请先在钉钉核对，避免重复发送。'})
      }
    })
  }
  function close() {
    if (result) onResult(status+(resultError?'，请在钉钉核对。':'，请在钉钉查看送达状态。'))
    dialog.current?.close()
    dismiss()
  }
  return <dialog className="dispatch-modal" ref={dialog} aria-labelledby="dispatch-title"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <h2 id="dispatch-title">{result?status:batchId?'正在提交':index>=0?'逐条复制':plan?'核对推送':'钉钉推送'}</h2>
    {!batchId && <p>{plan?.summary??clean(draft.message)}</p>}
    {!plan ? <>
      <fieldset className="dispatch-modes" disabled={busy}>
        <legend>发送内容</legend>
        {image && <label><input type="radio" name="mode" checked={format===image}
          onChange={()=>setFormat(image)}/>{attachmentName(draft.filename,image)}</label>}
        <label><input type="radio" name="mode" checked={format==='html'}
          onChange={()=>{setFormat('html');setSelection({...selection,groups:[]})}}/>HTML 文件</label>
      </fieldset>
      {format==='html'?<p>{draft.filename}，请在钉钉单聊粘贴并确认发送。</p> :
        warning && direct && <p>本期有数据警告，无法群发。</p>}
      <Recipients value={selection} onChange={setSelection} allowGroups={groups} disabled={busy}/>
      {direct && incomplete && <p>选中的联系人缺少完整部门，补齐后可直接发送图片。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="dispatch-actions">
        <button disabled={busy} onClick={close}>取消</button>
        {!selection.groups.length && <button className={direct?'':'primary'} disabled={busy||!total}
          onClick={()=>copy(currentPlan())}>{total>1?'逐条复制':'定位并复制附件'}</button>}
        {direct && <button className="primary" disabled={busy||!total||incomplete}
          onClick={()=>{setError('');setPlan(currentPlan())}}>核对推送</button>}
      </div>
    </> : index>=0 ? <>
      <p className="dispatch-summary">第 {index+1} / {queue.length} 条</p>
      <Recipient target={queue[index]}/>
      <p>{attachmentName(plan.preview.name,plan.format)} 已复制。请在该单聊粘贴并确认发送。钉钉已最小化，可从任务栏重新打开。</p>
      {error && <p role="alert">{error}</p>}
      <div className="dispatch-actions">
        <button disabled={busy} onClick={close}>结束复制</button>
        {index+1<queue.length && <button className="primary" disabled={busy}
          onClick={()=>copy(plan,index+1)}>已手动发送，继续下一条</button>}
      </div>
    </> : batchId || result ? <>
      {batchId && <DingTalkProgress batchId={batchId} finished={!!result}/>}
      {result ? <>
        {resultError ? <>
          <ol className="dispatch-outcomes" aria-label="逐条结果">{queue.map((_,i)=>
            <li key={i}>第 {i+1} 条 <strong>{result.submitted===null?'待核实':i<result.submitted?'已提交':
              i===result.submitted&&!result.stopped&&!result.blocked?'待核实':'未发送'}</strong></li>)}</ol>
          <p role="alert">{clean(resultError)}</p>
        </> : <p>已分别提交到钉钉，送达和已读状态请在钉钉查看。</p>}
        <div className="dispatch-actions"><button className="primary" onClick={close}>完成</button></div>
      </> : <p role="status">请保持钉钉在前台，暂勿切换会话或修改剪贴板。</p>}
    </> : <>
      <p className="dispatch-summary">{targetSummary(plan)}，{queue.length} 条消息</p>
      <ul className="dispatch-review">{queue.map(target=><li key={targetId(target)}>
        <Recipient target={target}/>
        <div>{attachmentName(plan.preview.name,plan.format)}</div>
      </li>)}</ul>
      <p role="status">确认后将依次核对钉钉会话并发送图片。遇到异常会停止。</p>
      {plan.groups.length>0 && <p>同一群每个周期只接收一次同类型报告。</p>}
      <div className="dispatch-actions">
        <button disabled={busy} onClick={()=>setPlan(undefined)}>返回修改</button>
        <button className="primary" disabled={busy} onClick={()=>submit(plan)}>确认发送 {queue.length} 条</button>
      </div>
    </>}
  </dialog>
}
