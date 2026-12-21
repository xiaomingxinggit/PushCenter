import { useEffect, useState } from 'react'
import { dingTalkStages, type DingTalkStage, type DingTalkStatus } from './dingtalk-status.ts'

const stages=Object.keys(dingTalkStages) as DingTalkStage[]
const states={stopping:'正在停止',stopped:'已停止',completed:'已完成',failed:'推送失败',uncertain:'结果待核实'}
const active=(s:DingTalkStatus)=>s.state==='running'||s.state==='stopping'
const duration=(ms:number)=>ms<1000 ? ms+' 毫秒' : (ms/1000).toFixed(1)+' 秒'

function BatchProgress({status:s}:{status:DingTalkStatus}) {
  const api=window.desktopRuntime
  const [stopping,setStopping]=useState(false)
  const [error,setError]=useState('')
  const running=active(s)
  const canStop=running && s.stage!=='restore' && s.submitted<s.total
  const position=s.current?'第 '+s.current+' / '+s.total+' 条':'准备中'
  const timings=stages.filter(key=>s.timings[key]!=null)
  async function stop() {
    if (!canStop || !api?.stopDingTalk || s.state!=='running' || stopping) return
    setStopping(true)
    setError('')
    try {
      if (await api.stopDingTalk(s.id)) return
      setError('批次状态已变化，请查看最新进度。')
    } catch {setError('未能确认停止，请检查连接后重试。')}
    setStopping(false)
  }
  return <>
    <div className="dispatch-progress-top">
      <div role="status" aria-atomic="true">
        <strong>{s.source==='manual'?'手动推送':'定时推送'} {s.state==='running'?position:states[s.state]}</strong>
        {running && <div>{s.state==='stopping' && position+' '}{dingTalkStages[s.stage]}</div>}
      </div>
      {canStop && api?.stopDingTalk && <button type="button" onClick={stop}
        disabled={stopping||s.state==='stopping'}>停止推送</button>}
    </div>
    {running && <progress aria-label="已提交条数" max={s.total} value={s.submitted}/>}
    <div className="dispatch-count">
      <span>已提交 {s.submitted} / {s.total} 条</span>
      <span>总耗时 {duration(s.elapsedMs)}</span>
      {running && <span>本阶段 {duration(s.stageMs)}</span>}
    </div>
    {canStop && (s.stage==='submit'||s.state==='stopping'||stopping) &&
      <p>若已请求发送，将核验本条，只停止后续推送。</p>}
    {canStop && error && <p role="alert">{error}</p>}
    {s.state==='uncertain' && <p role="alert">请在钉钉核对{s.current?'第 '+s.current+' 条消息':'本批次'}，避免重复发送。</p>}
    {s.state==='failed' && <p role="alert">请在钉钉核对会话和草稿，检查已提交的消息。</p>}
    {s.state==='stopped' && <p>如有草稿，请在钉钉手动处理。</p>}
    {!!timings.length && <details>
      <summary>各阶段累计耗时</summary>
      <dl>{timings.map(key=><div key={key}><dt>{dingTalkStages[key]}</dt><dd>{duration(s.timings[key]!)}</dd></div>)}</dl>
    </details>}
  </>
}

// 手动确认框只跟踪自身批次。首次查询可能仍读到上一批，提交结束后立即再取一次最终耗时。
export function DingTalkProgress({batchId,finished=false}:{batchId?:string;finished?:boolean}) {
  const api=window.desktopRuntime
  const [status,setStatus]=useState<DingTalkStatus|null>(null)
  const [offline,setOffline]=useState(false)
  useEffect(()=>{
    if (!api?.dingTalkStatus) return
    let version=0
    let timer:ReturnType<typeof setTimeout>
    async function refresh() {
      clearTimeout(timer)
      const token=++version
      if (document.hidden) return
      try {
        const next=await api!.dingTalkStatus!()
        if (token!==version) return
        setOffline(false)
        const current=batchId && next?.id!==batchId ? null : next
        setStatus(current)
        const running=current && active(current)
        if (batchId && !running && (current || finished)) return
        timer=setTimeout(refresh,batchId||running ? 400 : 4000)
      } catch {
        if (token!==version) return
        setOffline(true)
        timer=setTimeout(refresh,1800)
      }
    }
    void refresh()
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      version++
      clearTimeout(timer)
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[api,batchId,finished])
  if (!status && !offline) return null
  return <section className="dispatch-progress" aria-label="钉钉推送进度">
    {status && <BatchProgress key={status.id} status={status}/>}
    {offline && <p role="alert">无法刷新钉钉推送进度，正在重试。</p>}
  </section>
}
