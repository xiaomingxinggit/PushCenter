import type { DingTalkStage, DingTalkStatus } from '../../src/center/dingtalk-status.ts'
import type { BatchResult } from '../../src/runtime.ts'
import { DeliveryStopped } from './delivery.ts'

const now=()=>Math.floor(performance.now())
const stoppedMessage='已停止本批次，剩余图片未发送。'

// 只持有当前或上一批匿名计时，不保存会话、收件人或报告内容。
export class DingTalkRun {
  private status:DingTalkStatus
  private since=now()
  private started=this.since
  private done=false
  uncertain=false

  constructor(id:string,total:number,source:DingTalkStatus['source']) {
    this.status={id,total,source,state:'running',stage:'capture',current:0,submitted:0,elapsedMs:0,stageMs:0,timings:{}}
  }

  view():DingTalkStatus {
    const s=this.status
    const time=this.done ? this.started+s.elapsedMs : now()
    const stageMs=time-this.since
    return {...s,elapsedMs:time-this.started,stageMs,
      timings:{...s.timings,[s.stage]:(s.timings[s.stage]??0)+stageMs}}
  }

  stage(stage:DingTalkStage) {
    const s=this.status
    const time=now()
    s.timings[s.stage]=(s.timings[s.stage]??0)+time-this.since
    this.since=time
    s.stage=stage
  }

  next() {
    this.status.current=this.status.submitted+1
    this.stage(this.status.current===1?'launch':'verify')
  }

  progress(count:number) {this.status.submitted=count}

  stop(id:unknown) {
    const s=this.status
    if (id!==s.id || s.state!=='running' || s.stage==='restore' || s.submitted===s.total) return false
    s.state='stopping'
    return true
  }

  check() {
    if (this.status.state==='stopping') throw new DeliveryStopped(stoppedMessage)
  }

  finish(result?:BatchResult) {
    const s=this.status
    s.elapsedMs=now()-this.started
    this.done=true
    if (this.uncertain) s.state='uncertain'
    else if (result && !result.error && result.submitted===s.total) s.state='completed'
    else s.state=result?.stopped?'stopped':'failed'
  }
}
