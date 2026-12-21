import { useEffect, useRef, useState } from 'react'
import type { AssistantControl, AssistantRuntime, AssistantTask } from './assistant.ts'
import { clean } from './common.ts'

const labels={
  running:'执行中',paused:'已暂停后续步骤',confirming:'待确认',stopping:'正在停止',
  completed:'已完成',failed:'未完成',cancelled:'已停止',
}

export function TaskHistory({log}:{log?:string[]}) {
  if (!log?.length) return null
  return <details className="ai-history">
    <summary>执行记录</summary>
    <ol>{log.map((line,index)=><li key={index}>{clean(line)}</li>)}</ol>
  </details>
}

// 任务在主进程中持续执行，切到网页手动操作时也要保留确认与停止入口。
export function AssistantProgress({api,id,visible,onUpdate}:{
  api:AssistantRuntime; id:string; visible:boolean; onUpdate:(task:AssistantTask)=>void
}) {
  const [task,setTask]=useState<AssistantTask>()
  const [offline,setOffline]=useState(false)
  const [error,setError]=useState('')
  const [pending,setPending]=useState(false)
  const [stopping,setStopping]=useState(false)
  const [answered,setAnswered]=useState('')
  const timer=useRef<number>(undefined)
  const sequence=useRef(0)
  const locked=useRef(false)
  const area=useRef<HTMLElement>(null)
  const state=stopping?'stopping':task?.state??'running'
  const confirmation=state==='confirming'?task?.confirmation:undefined
  const done=state==='completed'||state==='failed'||state==='cancelled'

  async function refresh() {
    const token=++sequence.current
    try {
      const next=await api.task(id)
      if (sequence.current!==token) return
      if (next?.id===id) {
        setTask(next)
        onUpdate(next)
        setOffline(false)
      } else setOffline(true)
    } catch {
      if (sequence.current!==token) return
      setOffline(true)
    }
    locked.current=false
    setPending(false)
    timer.current=window.setTimeout(refresh,300)
  }
  useEffect(()=>{
    void refresh()
    return ()=>{sequence.current++;window.clearTimeout(timer.current)}
  },[api,id])
  useEffect(()=>{
    if (visible) area.current?.scrollIntoView({block:'nearest'})
  },[visible,confirmation?.id])

  async function control(action:AssistantControl['action']) {
    const deciding=action==='approve'||action==='reject'
    if (locked.current||done||state==='stopping'||(deciding&&(!confirmation||answered===confirmation.id))) return
    locked.current=true
    const token=++sequence.current
    window.clearTimeout(timer.current)
    setPending(true)
    setError('')
    try {
      const accepted=await api.control({id,action,...(deciding?{confirmationId:confirmation!.id}:{})})
      if (token!==sequence.current) return
      if (!accepted) setError('操作已失效，请核对最新任务进度。')
      else {
        if (deciding) setAnswered(confirmation!.id)
        if (action==='cancel'||action==='reject') setStopping(true)
      }
    } catch {
      if (token!==sequence.current) return
      setError('未收到操作回执，请核对任务进度。')
    }
    void refresh()
  }

  return <section className="ai-task" aria-label="助手任务" ref={area}>
    <div role="status" aria-atomic="true">
      <strong>{labels[state]}{task?.step?' 第 '+task.step+' 步':''}</strong>
      {task?.message && state!=='stopping' && <p>{clean(task.message)}</p>}
      {state==='paused' && <p>已启动的采集会继续。如需中断，请停止任务。</p>}
    </div>
    <TaskHistory log={task?.log}/>
    {offline && <p role="alert">无法刷新任务进度，正在重试。</p>}
    {error && <p role="alert">{error}</p>}
    {confirmation ? <div className="ai-confirm" key={confirmation.id}>
      <div role="alert">
        <strong>{clean(confirmation.title)}</strong>
        <p>{clean(confirmation.detail)}</p>
      </div>
      <div className="ai-task-controls">
        <button disabled={pending||offline||answered===confirmation.id} onClick={()=>void control('reject')}>拒绝并停止</button>
        <button className="primary" disabled={pending||offline||answered===confirmation.id}
          onClick={()=>void control('approve')}>仅允许这一次</button>
      </div>
    </div> : null}
    {!done && <div className="ai-task-controls">
      {!confirmation && state!=='stopping' && <button disabled={!task||pending||offline}
        onClick={()=>void control(state==='paused'?'resume':'pause')}>{state==='paused'?'继续':'暂停'}</button>}
      {(!confirmation||offline||error) && <button disabled={pending||state==='stopping'}
        onClick={()=>void control('cancel')}>停止任务</button>}
    </div>}
  </section>
}
