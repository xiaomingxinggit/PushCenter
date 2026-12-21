import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { addDays, clean, periods, titles, todayShanghai, type Period } from '../../src/center/common.ts'
import { reportTitles } from '../../src/center/attachments.ts'
import { dailySlot, earliestTime, validTime, windowMs, type DailySettings, type DailyRun, type DailySlot, type DailyStatus } from '../../src/center/schedule.ts'
import type { BatchResult } from '../../src/runtime.ts'
import { registeredContacts, registeredGroups } from './delivery.ts'
import { isAccountRestoreFailure } from './collection.ts'
import type { LocalStore, SavedTask } from './local-store.ts'

type Kind = DailySettings['kind']
type Targets = Pick<DailySettings,'contacts'|'groups'>
type Dispatch = (targets:Targets, update:(count:number)=>void, beforeSubmit:()=>void) => Promise<BatchResult>
export type Prepare = (date:string, signal:AbortSignal, kind:Kind, period:Period) => Promise<Dispatch>
type Busy = (kind:Kind, sending:boolean, reportDate:string, period:Period)=>boolean
type Preparation = { controller:AbortController; ids:Set<string> }
const groupKey=({kind,time,period='day'}:DailySettings)=>[kind,period,time].join(':')
const pending = (run:DailyRun) => ['waiting','preparing','ready'].includes(run.phase)
const finished = (run:DailyRun) => run.phase!=='cancelled' && !pending(run)
const failure = (e:unknown) => {
  const msg = e instanceof Error ? clean(e.message) : ''
  return /^[\u4e00-\u9fff]/.test(msg) && !/https?:|[\\/]/i.test(msg)
    ? msg.slice(0,180) : '定时报告未完成，请检查数据源和钉钉。'
}

// 每个来源独立准备，同刻同来源的计划共用图片。所有提交串行占用本机钉钉。
export class DailyTask {
  private db:LocalStore
  private prepare:Prepare
  private now:()=>number
  private busy:Busy
  private running=new Map<string,Promise<void>>()
  private sending=Promise.resolve()
  private timer?:ReturnType<typeof setTimeout>
  private ready=new Map<string,{day:string;dispatch:Dispatch}>()
  private preparing=new Map<string,Preparation>()
  private stopped=false
  private started=false

  constructor(db:LocalStore, prepare:Prepare, now:()=>number=Date.now, busy:Busy=()=>false) {
    this.db=db
    this.prepare=prepare
    this.now=now
    this.busy=busy
    const day=todayShanghai(new Date(now()))
    for (const {id} of db.dailyTasks()) {
      const last=this.reconcile(id,day)
      if (last?.phase==='sending') db.recordDaily(id,{...last, phase:'uncertain', updatedAt:now(),
        message:'上次提交时服务中断，请在钉钉核实。该报告不会自动重发。'})
    }
  }

  private reconcile(id:string,day:string) {
    const run=this.db.lastDaily(id,day)
    if (run && run.day<day && pending(run)) {
      this.ready.delete(id)
      const missed:DailyRun={...run,phase:'missed',updatedAt:this.now(),message:'已跨日，未发送过时报告。'}
      this.db.recordDaily(id,missed)
      return missed
    }
    return run
  }

  private status({savedAt,...settings}:SavedTask):DailyStatus {
    const now=this.now()
    const day=todayShanghai(new Date(now))
    const last=this.db.lastDaily(settings.id,day)
    if (!settings.enabled) return {settings,last,next:null}
    const slot=dailySlot(day,settings.time,settings.period)
    const passed=savedAt>slot.sendAt || (last?.day===slot.day && finished(last)) || now>=slot.sendAt+windowMs
    return {settings,last,next:passed ? dailySlot(addDays(slot.day,1),settings.time,settings.period) : slot}
  }

  view():DailyStatus[] {
    return this.db.dailyTasks().map(config=>this.status(config))
  }

  private checkRevision(id:string,revision:number) {
    const current=typeof id==='string' && id && this.db.dailySettings(id)
    if (!current || current.revision!==revision) throw new Error('定时配置已变化，请关闭后重新打开。')
    if (this.db.lastDaily(id)?.phase==='sending') throw new Error('正在逐张提交报告，请在本轮结束后修改。')
    return current
  }

  private targets({enabled,contacts,groups}:DailySettings):Targets {
    if (!Array.isArray(contacts) || !Array.isArray(groups) || (enabled && !contacts.length && !groups.length)) {
      throw new Error('请选择已保存的联系人或群。')
    }
    return {
      contacts:contacts.length ? registeredContacts(contacts,this.db.contacts()) : [],
      groups:groups.length ? registeredGroups(groups,this.db.groups()) : [],
    }
  }

  save(raw:unknown):DailyStatus {
    const input=(raw ?? {}) as DailySettings
    const {id,enabled,time,kind,revision,period='day'}=input
    const current=id==='' && revision===0 ? undefined : this.checkRevision(id,revision)
    const name=typeof input.name==='string' ? clean(input.name) : ''
    if (!name || name.length>60) throw new Error('请输入 1 到 60 个字的任务名称。')
    if (typeof kind!=='string' || !Object.hasOwn(reportTitles,kind) || !periods.includes(period) ||
        !validTime(time) || typeof enabled!=='boolean') {
      throw new Error('请检查定时任务配置。')
    }
    if (time<earliestTime) throw new Error('发送时间最早为北京时间 10:00。')
    const unchanged=current && isDeepStrictEqual(current.contacts,input.contacts) && isDeepStrictEqual(current.groups,input.groups)
    // 群资料变化不能妨碍立即暂停。修改收件人或重新启用时仍按当前通讯录核对。
    const targets=!enabled && unchanged ? {contacts:current.contacts,groups:current.groups} : this.targets(input)
    if (unchanged && current.enabled===enabled && current.name===name && current.time===time && current.kind===kind && current.period===period) {
      return this.status(current)
    }
    const task={id:id || randomUUID(),name,kind,period,enabled,time,...targets,revision:revision+1,savedAt:this.now()}
    this.db.saveDaily(task,task.savedAt)
    if (current) this.cancel(id)
    if (this.started) this.arm()
    return this.status(task)
  }

  remove(raw:unknown) {
    const {id,revision}=(raw ?? {}) as DailySettings
    this.checkRevision(id,revision)
    this.db.deleteDaily(id)
    this.cancel(id)
    if (this.started) this.arm()
  }

  private cancel(id:string) {
    this.ready.delete(id)
    const job=this.preparing.get(id)
    if (job) {
      job.ids.delete(id)
      this.preparing.delete(id)
      if (!job.ids.size) job.controller.abort()
    }
    const last=this.db.lastDaily(id)
    if (last && pending(last)) {
      this.db.recordDaily(id,{...last,updatedAt:this.now(),phase:'cancelled',message:'配置已更新，已取消原计划。'})
    }
  }

  start() {
    if (this.started || this.stopped) return
    this.started=true
    this.arm()
  }

  private arm() {
    clearTimeout(this.timer)
    if (this.stopped) return
    let delay=30_000
    try {
      const active=this.view().filter(s=>s.next && !this.running.has(groupKey(s.settings)))
      if (!active.length) return
      const now=this.now()
      for (const {settings,next,last} of active) {
        if (!next) continue
        const target=this.ready.get(settings.id)?.day===next.day ? next.sendAt : next.prepareAt
        const waiting=last?.day===next.day && last.phase==='waiting'
        const remaining=next.sendAt>now ? next.sendAt-now : next.sendAt+windowMs-now
        delay=Math.min(delay,waiting ? Math.min(5000,remaining) : target-now)
      }
    } catch { /* 配置不可读时停止发送，稍后重查。 */ }
    this.timer=setTimeout(()=>{void this.tick().catch(()=>undefined)},Math.max(100,delay))
    this.timer.unref()
  }

  async tick() {
    if (this.stopped) return
    try {
      const tasks=this.db.dailyTasks().filter(task=>task.enabled).sort((a,b)=>a.time.localeCompare(b.time))
      const day=todayShanghai(new Date(this.now()))
      const due=new Map<string,SavedTask[]>()
      for (const task of tasks) {
        const key=groupKey(task)
        if (this.running.has(key)) continue
        const slot=dailySlot(day,task.time,task.period)
        const last=this.reconcile(task.id,day)
        if (slot.day!==day || this.now()<slot.prepareAt || task.savedAt>slot.sendAt || (last?.day===day && finished(last))) continue
        if (!due.has(key)) due.set(key,[])
        due.get(key)!.push(task)
      }
      for (const [key,plans] of due) {
        const run=this.execute(dailySlot(day,plans[0].time,plans[0].period),plans).finally(()=>{
          this.running.delete(key)
          if (this.started) this.arm()
        })
        this.running.set(key,run)
      }
    } finally {
      // 等待登录可能超过下一次发送时间，当前批次运行中也要为其他计划计时。
      if (this.started) this.arm()
    }
    await Promise.all(this.running.values())
  }

  get busyForUpdate() {
    return this.running.size>0 || this.ready.size>0
  }

  async close() {
    this.stopped=true
    clearTimeout(this.timer)
    for (const job of this.preparing.values()) job.controller.abort()
    this.ready.clear()
    await Promise.allSettled(this.running.values())
  }

  private current(task:SavedTask) {
    return !this.stopped && this.db.dailySettings(task.id)?.revision===task.revision
  }

  private record(task:SavedTask,slot:DailySlot,phase:DailyRun['phase'],message:string,submitted=0) {
    this.db.recordDaily(task.id,{day:slot.day,reportDate:slot.reportDate,period:task.period,phase,submitted,
      total:task.contacts.length+task.groups.length,message:clean(message),updatedAt:this.now()})
  }

  private expired(slot:DailySlot) {
    const at=this.now()
    return at>=slot.sendAt+windowMs || todayShanghai(new Date(at))!==slot.day
  }

  private async execute(slot:DailySlot,plans:SavedTask[]) {
    const active=plans.filter(task=>{
      if (this.expired(slot)) {
        this.ready.delete(task.id)
        this.record(task,slot,'missed','已错过今天的发送窗口，未补发。')
        return false
      }
      try { this.targets(task); return true }
      catch (e) {
        this.ready.delete(task.id)
        this.record(task,slot,'failed',failure(e))
        return false
      }
    })
    if (!active.length) return
    const cached=active.map(task=>this.ready.get(task.id)).find(image=>image?.day===slot.day)
    if (!cached && this.busy(active[0].kind,false,slot.reportDate,active[0].period??'day')) {
      for (const task of active) this.wait(task,slot)
      return
    }
    const dispatch=cached?.dispatch ?? await this.collect(active,slot)
    if (!dispatch) return
    for (const task of active) {
      if (!this.current(task)) continue
      if (this.ready.get(task.id)?.day!==slot.day) {
        this.ready.set(task.id,{day:slot.day,dispatch})
        this.record(task,slot,'ready',titles[task.period??'day']+'已生成，等待定时发送。')
      }
      if (this.now()<slot.sendAt) continue
      const submit=this.sending.then(()=>this.submit(task,slot,dispatch))
      this.sending=submit.catch(()=>undefined)
      await submit
    }
  }

  private wait(task:SavedTask,slot:DailySlot) {
    const last=this.db.lastDaily(task.id,slot.day)
    if (last?.phase!=='waiting' || last.day!==slot.day) {
      this.record(task,slot,'waiting','正在等待其他采集或钉钉任务结束，超时后不补发。')
    }
  }

  private async collect(tasks:SavedTask[],slot:DailySlot) {
    const controller=new AbortController()
    const job={controller,ids:new Set(tasks.map(t=>t.id))}
    const {kind,period='day'}=tasks[0]
    for (const task of tasks) {
      this.record(task,slot,'preparing','正在准备'+reportTitles[kind]+titles[period]+'。')
      this.preparing.set(task.id,job)
    }
    const timeout=setTimeout(()=>controller.abort(new DOMException('已过发送时段','TimeoutError')),slot.sendAt+windowMs-this.now())
    timeout.unref()
    try {
      const dispatch=await this.prepare(slot.reportDate,controller.signal,kind,period)
      controller.signal.throwIfAborted()
      return dispatch
    } catch (e) {
      for (const task of tasks) {
        if (!this.current(task)) continue
        if (controller.signal.aborted || this.expired(slot)) {
          const warning=isAccountRestoreFailure(e)?failure(e):''
          this.record(task,slot,'missed','采集超时，未发送过时报告。'+warning)
        }
        else this.record(task,slot,'failed',failure(e))
      }
    } finally {
      clearTimeout(timeout)
      for (const id of job.ids) this.preparing.delete(id)
    }
  }

  private async submit(task:SavedTask,slot:DailySlot,dispatch:Dispatch) {
    if (!this.current(task)) return
    if (this.expired(slot)) {
      this.ready.delete(task.id)
      this.record(task,slot,'missed','已错过今天的发送窗口，未补发。')
      return
    }
    if (this.now()<slot.sendAt) return
    if (this.busy(task.kind,true,slot.reportDate,task.period??'day')) return this.wait(task,slot)
    this.ready.delete(task.id)
    let submitted=0,claimed=false
    const total=task.contacts.length+task.groups.length
    try {
      const targets=this.targets(task)
      // 先落库占位。重启、改名、修改时间或回拨时钟不得让同一计划再次发送当天报表。
      this.db.beginDispatch('daily:'+task.id+':'+slot.reportDate)
      claimed=true
      this.record(task,slot,'sending','正在向钉钉提交图片。')
      const result=await dispatch(targets,count=>{
        submitted=count
        this.record(task,slot,'sending','已提交 '+count+' / '+total+' 张图片。',count)
      },()=>{
        const at=this.now()
        if (this.stopped || todayShanghai(new Date(at))!==slot.day || at<slot.sendAt || (!submitted && at>=slot.sendAt+windowMs)) {
          throw new Error('已离开本次发送时段，剩余图片未提交。')
        }
      })
      submitted=result.submitted
      if (result.stopped) {
        this.record(task,slot,'stopped','已停止本批次。已提交 '+submitted+' / '+total+' 张图片，剩余图片不会自动重发。',submitted)
      } else if (result.blocked) {
        this.record(task,slot,'failed',failure(new Error(result.error))+' 剩余图片未提交，不会自动重发。',submitted)
      } else if (result.error || submitted!==total) {
        this.record(task,slot,'uncertain',(result.error ? failure(new Error(result.error)) : '提交未完成。')+' 请核对钉钉，不会自动重发。',submitted)
      } else this.record(task,slot,'submitted','已提交 '+submitted+' 张图片，送达状态请在钉钉查看。',submitted)
    } catch (e) {
      if (claimed) this.record(task,slot,'uncertain','提交结果待核实，请检查钉钉。该报告不会自动重发。',submitted)
      else this.record(task,slot,'failed',failure(e))
    }
  }
}
