import { addDays, clean, todayShanghai } from '../../src/center/common.ts'
import { dailySlot, validTime, windowMs, type DailySettings, type DailyRun, type DailyStatus } from '../../src/center/schedule.ts'
import type { Contact, BatchResult } from '../../src/runtime.ts'
import { registeredContacts } from './delivery.ts'
import type { LocalStore } from './local-store.ts'

type Dispatch = (contacts:Contact[], update:(count:number)=>void, beforeSubmit:()=>void) => Promise<BatchResult>
export type Prepare = (date:string, signal:AbortSignal) => Promise<Dispatch>
const pending = (run:DailyRun) => ['waiting','preparing','ready'].includes(run.phase)
const finished = (run:DailyRun) => run.phase!=='cancelled' && !pending(run)
const failure = (e:unknown) => {
  const msg = e instanceof Error ? clean(e.message) : ''
  return /^[\u4e00-\u9fff]/.test(msg) && !/https?:|[\\/]/i.test(msg)
    ? msg.slice(0,180) : '定时日报未完成，请检查数据源和钉钉。'
}

// 本机服务是唯一的计时入口。浏览器只负责配置、查看状态，不参与触发。
export class DailyTask {
  private db:LocalStore
  private prepare:Prepare
  private now:()=>number
  private busy:()=>boolean
  private running?:Promise<void>
  private timer?:ReturnType<typeof setTimeout>
  private ready?:{ day:string; revision:number; dispatch:Dispatch }
  private controller?:AbortController
  private stopped=false
  private started=false

  constructor(db:LocalStore, prepare:Prepare, now:()=>number=Date.now, busy:()=>boolean=()=>false) {
    this.db=db
    this.prepare=prepare
    this.now=now
    this.busy=busy
    const last=this.reconcile(todayShanghai(new Date(now())))
    if (last?.phase==='sending') db.recordDaily({...last, phase:'uncertain', updatedAt:now(),
      message:'上次提交时服务中断，请在钉钉核实。该日报不会自动重发。'})
  }

  private reconcile(day:string) {
    const run=this.db.lastDaily(day)
    if (run && run.day<day && pending(run)) {
      this.ready=undefined
      const missed:DailyRun={...run,phase:'missed',updatedAt:this.now(),message:'已跨日，未发送过时报告。'}
      this.db.recordDaily(missed)
      return missed
    }
    return run
  }

  view():DailyStatus {
    const {savedAt,...settings}=this.db.dailySettings()
    const now=this.now()
    const day=todayShanghai(new Date(now))
    const last=this.db.lastDaily(day)
    if (!settings.enabled) return {settings,last,next:null}
    const slot=dailySlot(day,settings.time)
    const passed = savedAt > slot.sendAt || (last?.day===day && finished(last)) || now >= slot.sendAt + windowMs
    return {settings,last,next:passed ? dailySlot(addDays(day,1),settings.time) : slot}
  }

  save(raw:unknown) {
    const {enabled,time,contacts,revision}=(raw ?? {}) as DailySettings
    const current=this.db.dailySettings()
    const last=this.db.lastDaily(todayShanghai(new Date(this.now())))
    if (revision!==current.revision) throw new Error('定时配置已变化，请关闭后重新打开。')
    if (last?.phase==='sending') throw new Error('正在逐张提交日报，请在本轮结束后修改。')
    if (!validTime(time) || typeof enabled!=='boolean' || !Array.isArray(contacts)) throw new Error('请检查定时任务配置。')
    const confirmed=enabled || contacts.length ? registeredContacts(contacts,this.db.contacts()) : []
    if (current.enabled===enabled && current.time===time &&
        JSON.stringify(current.contacts)===JSON.stringify(confirmed)) return this.view()
    const now=this.now()
    this.db.saveDaily({enabled,time,contacts:confirmed,revision:revision+1},now)
    this.ready=undefined
    this.controller?.abort()
    if (last && pending(last)) {
      this.db.recordDaily({...last,updatedAt:now,phase:'cancelled',message:'配置已更新，已取消原计划。'})
    }
    if (this.started) this.arm()
    return this.view()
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
      const {next,last}=this.view()
      if (!next) return
      const now=this.now()
      const target=this.ready?.day===next.day ? next.sendAt : next.prepareAt
      const waiting=last?.day===next.day && last.phase==='waiting'
      const remaining=next.sendAt>now ? next.sendAt-now : next.sendAt+windowMs-now
      delay=Math.max(100,waiting ? Math.min(5000,remaining) : Math.min(delay,target-now))
    } catch { /* 配置不可读时停止发送，稍后重查。 */ }
    this.timer=setTimeout(()=>{
      void this.tick().catch(()=>undefined).finally(()=>this.arm())
    },delay)
    this.timer.unref()
  }

  tick() {
    if (this.stopped) return Promise.resolve()
    if (!this.running) this.running=this.execute().finally(()=>{this.running=undefined})
    return this.running
  }

  async close() {
    this.stopped=true
    clearTimeout(this.timer)
    this.controller?.abort()
    this.ready=undefined
    await this.running
  }

  private async execute() {
    const config=this.db.dailySettings()
    if (!config.enabled) return
    const now=this.now()
    const day=todayShanghai(new Date(now))
    const {sendAt,prepareAt,reportDate}=dailySlot(day,config.time)
    const last=this.reconcile(day)
    if (now<prepareAt || config.savedAt>sendAt || (last?.day===day && finished(last))) return
    const total=config.contacts.length*2
    let submitted=0, claimed=false
    const record=(phase:DailyRun['phase'],message:string)=>{
      this.db.recordDaily({day,reportDate,phase,total,submitted,message:clean(message),updatedAt:this.now()})
    }
    const expired=()=>this.now()>=sendAt+windowMs || todayShanghai(new Date(this.now()))!==day
    if (expired()) {
      this.ready=undefined
      record('missed','已错过今天的发送窗口，未补发。')
      return
    }
    const waitUntilFree=()=>{
      if (!this.busy()) return false
      if (last?.phase!=='waiting' || last.day!==day) {
        record('waiting','正在等待其他采集或钉钉任务结束，超时后不补发。')
      }
      return true
    }
    if (waitUntilFree()) return
    const controller=new AbortController()
    this.controller=controller
    const timeout=setTimeout(()=>controller.abort(new DOMException('已过发送时段','TimeoutError')),sendAt+windowMs-now)
    timeout.unref()
    const obsolete=()=>this.stopped || this.db.dailySettings().revision!==config.revision
    try {
      const contacts=registeredContacts(config.contacts,this.db.contacts())
      if (this.ready?.day!==day || this.ready.revision!==config.revision) {
        record('preparing','正在同步排班、采集三店数据并生成昨天的两张日报。')
        const dispatch=await this.prepare(reportDate,controller.signal)
        if (obsolete()) return
        this.ready={day,revision:config.revision,dispatch}
        record('ready','两张日报已生成，等待定时发送。')
      }
      if (expired() || controller.signal.aborted) {
        this.ready=undefined
        record('missed','采集或生成图片超时，未发送过时报告。')
        return
      }
      if (this.now()<sendAt || waitUntilFree()) return
      clearTimeout(timeout)
      const {dispatch}=this.ready
      this.ready=undefined
      // 按业务日先落库占位。服务重启或时钟回拨都不能发起第二次发送。
      this.db.beginDispatch('daily:'+reportDate)
      claimed=true
      record('sending','正在向钉钉单聊提交图片。')
      const result=await dispatch(contacts,count=>{
        submitted=count
        record('sending','已提交 '+count+' / '+total+' 张图片。')
      },()=>{
        // 每张图片写完临时文件后、启动钉钉助手前，再核对时钟，避免休眠后跨日提交。
        const at=this.now()
        if (this.stopped || todayShanghai(new Date(at))!==day || at<sendAt || (!submitted && at>=sendAt+windowMs)) {
          throw new Error('已离开本次发送时段，剩余图片未提交。')
        }
      })
      submitted=result.submitted
      if (result.error || submitted!==total) {
        record('uncertain',(result.error ? failure(new Error(result.error)) : '提交未完成。')+' 请核对钉钉，不会自动重发。')
      } else record('submitted','已提交 '+submitted+' 张图片，送达状态请在钉钉查看。')
    } catch (e) {
      this.ready=undefined
      if (!claimed && obsolete()) return
      if (claimed) record('uncertain','提交结果待核实，请检查钉钉。该日报不会自动重发。')
      else if (controller.signal.aborted || expired()) record('missed','采集超时，未发送过时报告。')
      else record('failed',failure(e))
    } finally {
      clearTimeout(timeout)
      this.controller=undefined
    }
  }
}
