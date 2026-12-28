import {setTimeout as delay} from 'node:timers/promises'
import {calendarDays,clean,intervalLabel,periodRange,periods,todayShanghai,validDay,type Period,type Range} from '../../../src/center/common.ts'
import {dailyReport,requireRosterDate} from '../../../src/modules/host-performance/daily.ts'
import {scheduleInfo,type Slot} from '../../../src/modules/host-performance/workbooks.ts'
import type {HourResult} from '../../../src/modules/host-performance/runtime.ts'
import {dailyTrade,douyinReport,evaluateReport,tradeSource,type Batch} from '../../../src/modules/operations/model.ts'
import {videoSource,type Material,type VideoBatch} from '../../../src/modules/video/model.ts'
import type {AgentContext,AgentTool} from './agent-types.ts'

export type BusinessActions=Map<string,(arg:unknown)=>Promise<unknown>>
const names={studio:'主播业绩',shop:'运营汇总',douyin:'抖音每日数据',video:'视频组'}
type Kind=keyof typeof names
type Request={kind:Kind;date:string;period:Period;range:Range}
type Job={id:string;state:string;message?:string;completed?:number;waiting?:boolean;syncing?:boolean}
const running=['preparing','running','saving','stopping','paused']
const properties={
  kind:{type:'string',enum:Object.keys(names),description:'studio 主播业绩、shop 运营汇总、douyin 抖音每日数据、video 视频组'},
  date:{type:'string',maxLength:10,description:'已结束的自然周期内的日期 YYYY-MM-DD，按上海时区'},
  period:{type:'string',enum:periods},
} as const

function request(args:Record<string,unknown>):Request {
  const {kind,date,period}=args as Request
  if (!Object.hasOwn(names,kind)) throw new Error('报告类型无效。')
  if (typeof date!=='string'||!validDay(date)||!periods.includes(period)||date>todayShanghai()||date<'2000-01-01')
    throw new Error('请使用正确的报告日期和周期。')
  const range=periodRange(date,period)
  if (range.end>=todayShanghai()) throw new Error('只能处理已结束的自然周期。')
  return {kind,date,period,range}
}

async function invoke<T>(actions:BusinessActions,key:string,arg?:unknown):Promise<T> {
  const action=actions.get(key)
  if (!action) throw new Error('该报告暂时不可用。')
  return await action(arg) as T
}

async function query(actions:BusinessActions,{kind,range}:Request,ctx:AgentContext) {
  const detail=kind==='studio'?'各店与主播的业绩汇总':kind==='video'?'各账户的素材标题和消耗':'各店的成交和投放指标'
  await ctx.confirm('分析本机的'+names[kind],intervalLabel(range)+' 将'+detail+'发给 DeepSeek，仅限这次任务。')
  await ctx.checkpoint()
  const match=(b:Range)=>b.start===range.start&&b.end===range.end
  const missing={...range,available:false,message:'没有对应完整归档，不能推断数值。'}
  if (kind==='studio') {
    const roster=await invoke<{shifts:Slot[];bytes:Uint8Array}|null>(actions,'roi:saved')
    if (!roster) return missing
    const days=calendarDays(range)
    const rest=days.every(day=>roster.shifts.some(s=>s.date===day))?[]:scheduleInfo(roster.bytes).restDays
    for (const day of days) requireRosterDate(day,roster.shifts,rest)
    const {hours}=await invoke<HourResult>(actions,'roi:hours')
    const {total,people,shops,collectedAt,conflicts}=dailyReport(roster.shifts,hours,range.start,range.end,'calendar')
    if (conflicts || !total.minutes || total.minutes!==total.matched) return missing
    return {...range,collectedAt,total,shops,people:people.map(({person,cost,gmv,minutes,roi})=>({person:clean(person),cost,gmv,minutes,roi}))}
  }
  if (kind==='video') {
    const {batches}=await invoke<{batches:VideoBatch[]}>(actions,'video:list')
    const batch=batches.find(b=>match(b)&&b.source===videoSource)
    if (!batch || !batch.accounts.every(a=>a.liveMaterials)) return missing
    const top=(items:Material[])=>items.map(m=>({title:clean(m.title).slice(0,120),spendYuan:m.spendFen/100}))
    return {...range,collectedAt:batch.collectedAt,accounts:batch.accounts.map(a=>({shop:a.shop,name:a.name,
      product:top(a.materials),live:top(a.liveMaterials!)}))}
  }
  const {batches}=await invoke<{batches:Batch[]}>(actions,'operations:list')
  if (kind==='douyin') {
    const trade=dailyTrade(batches,range)
    if (trade.missing.length) return {...missing,missing:trade.missing}
    // 授权仅覆盖指定周期的汇总。逐日明细和月度对比留在本机报告。
    const {groups,collectedAt}=douyinReport(trade.days,range)
    return {...range,groups,collectedAt}
  }
  const batch=batches.find(b=>match(b)&&b.source===tradeSource)
  if (!batch) return missing
  return {...range,collectedAt:batch.collectedAt,shops:evaluateReport(batch).shops}
}

async function collect(actions:BusinessActions,{kind,range,date,period}:Request,ctx:AgentContext) {
  const scope=kind==='studio'?'roi':kind==='video'?'video':'operations'
  const status=()=>invoke<Job>(actions,scope+':status')
  const available=async()=>{
    const job=await status()
    if (running.includes(job.state)||job.syncing) throw new Error('已有采集任务，请先处理当前任务。')
    return job.id
  }
  await available()
  const name=names[kind]
  await ctx.confirm('开始采集'+name,intervalLabel(range)+' 使用已登录的店铺并更新本机归档，不发送消息。登录和验证码由你手动完成。')
  await ctx.checkpoint()
  const previous=await available()
  const input=scope==='roi'?{...range,boundary:'calendar'}:scope==='video'?{date,period}:{date,period,source:kind}
  ctx.signal.throwIfAborted()
  const task=await invoke<Job>(actions,scope+':collect',input)
  if (!task.id || task.id===previous) throw new Error('未获得新的采集任务编号。')
  try {
    let job=task
    for (;;) {
      ctx.signal.throwIfAborted()
      if (job.id!==task.id || job.syncing) throw new Error('采集任务已变化，请核对进度。')
      if (job.state==='done' || job.state==='completed') return {...range,kind,state:'completed'}
      if (job.state==='paused') throw new Error('采集已暂停，请在采集页面核对并继续。')
      if (!running.includes(job.state)) throw new Error('采集未完成，请在采集页面核对原因。')
      ctx.progress(job.waiting || /验证|登录/.test(job.message??'')?'请在内置浏览器手动完成登录或验证':
        '正在采集'+name+' 已完成 '+(job.completed??0)+' 项')
      await delay(500,undefined,{signal:ctx.signal})
      job=await status()
    }
  } finally {
    if (ctx.signal.aborted) {
      // 只停止刚才由本任务新建的作业，不接管已有采集或排班同步。
      const current=await status().catch(()=>null)
      if (current?.id===task.id && current.state==='running' && !current.syncing)
        await invoke(actions,scope+':stop',task.id).catch(()=>ctx.progress('请在采集页面核对停止状态'))
    }
  }
}

export function createBusinessTools(actions?:BusinessActions):AgentTool[] {
  if (!actions) return []
  const required=['kind','date','period']
  return [
    {name:'query_report',description:'读取指定周期的本机报表汇总。仅在用户确认后分享，金额单位元，比例为小数。',
      properties,required,run:async(args,ctx)=>query(actions,request(args),ctx)},
    {name:'collect_report',description:'发起一次指定周期的数据采集并等待完成。仅用户明确要求更新或采集时调用，不发送报表。分析需另行查询。',
      properties,required,run:async(args,ctx)=>collect(actions,request(args),ctx)},
  ]
}
