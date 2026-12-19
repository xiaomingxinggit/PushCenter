import { useEffect, useRef, useState } from 'react'
import type { StudioGroupStatus } from '../runtime.ts'
import type { Draft } from './catalog.ts'
import { clean } from './common.ts'

type Ready = Extract<Draft,{status:'ready'}>
const explain=(error:unknown)=>error instanceof Error ? clean(error.message) : '请检查本机服务和钉钉。'

// 单次任务只能使用已核准的群和打开核对窗口时的原稿。按报告日期重新读取防重记录。
export function StudioGroupTask({date,draft}:{date:string; draft:Draft}) {
  const api=window.desktopRuntime
  const dialog=useRef<HTMLDialogElement>(null)
  const sending=useRef(false)
  const [status,setStatus]=useState<StudioGroupStatus|null>(null)
  const [review,setReview]=useState<Ready>()
  const [busy,setBusy]=useState(false)
  const [submitted,setSubmitted]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    if (!api?.studioGroupStatus || !api.sendStudioGroup) return
    let active=true
    void api.studioGroupStatus(date).then(s=>{if (active) setStatus(s)},e=>{if (active) setError(explain(e))})
    return ()=>{active=false}
  },[api,date])
  if (!status) return error ? <p role="alert">{error}</p> : null
  const {group,started}=status
  const ready=draft.status==='ready' && !draft.html.includes('class="pc-warning"')

  async function submit() {
    if (!api?.sendStudioGroup || !review || sending.current || submitted || started!==null) return
    sending.current=true
    setBusy(true)
    try {
      const result=await api.sendStudioGroup({group,name:review.filename,images:review.images ?? [],
        bytes:new TextEncoder().encode(review.html)})
      if (result.error || result.submitted!==1) throw new Error(result.error || '未能确认提交。')
      setSubmitted(true)
    } catch (e) {
      const current=await api.studioGroupStatus?.(date).catch(()=>null)
      setStatus(current ?? null)
      setError(explain(e)+(current?.started===null ? '' : ' 请先核对群聊，避免重复发送。'))
    } finally {
      setBusy(false)
      sending.current=false
      dialog.current?.close()
    }
  }
  return <section className="studio-group" aria-label="主播日报群推送">
    <div className="center-label">钉钉群聊 <strong>{clean(group.name)}</strong></div>
    <small>{group.members} 人内部保密群，仅接收主播业绩日报</small>
    {error && <p role="alert">{error}</p>}
    {submitted ? <p role="status">{date} 日报已提交 1 张，送达情况请在群内查看。</p> :
      started!==null ? <p role="status">{date} 日报已发起，请在群内核对。</p> :
      ready ? <button type="button" onClick={()=>{setError('');setReview(draft);dialog.current?.showModal()}}>核对群推送</button> :
      <p>请先核对排班并补齐日报数据。</p>}
    <dialog ref={dialog} className="dispatch-modal" aria-labelledby="studio-group-heading"
      onCancel={event=>{if (sending.current) event.preventDefault()}} onClose={()=>setReview(undefined)}>
      <h2 id="studio-group-heading">核对群推送</h2>
      <p className="dispatch-summary">{date} 主播业绩日报，1 张图片</p>
      <p>{clean(group.name)}（{group.members} 人） 内部保密群<br/>{clean(group.organization)}</p>
      <p role="status">{busy ? '正在核对群聊并提交图片，请勿操作钉钉和剪贴板。' :
        '本次只向该群发送一张直播间日报，不会修改定时任务。'}</p>
      <div className="dispatch-actions">
        <button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>取消</button>
        <button type="button" className="primary" disabled={busy} onClick={submit}>确认发送 1 张</button>
      </div>
    </dialog>
  </section>
}
