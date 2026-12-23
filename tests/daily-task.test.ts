import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalStore } from '../electron/main/local-store.ts'
import { DailyTask, type Prepare } from '../electron/main/daily-task.ts'
import { dailySlot } from '../src/center/schedule.ts'

const person = { nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部-事业部C' }
const other = { ...person,nickname:'小王',realName:'王测试' }
const settings = { id:'', name:'主播日报', kind:'studio' as const, revision:0, enabled:true, time:'10:55', contacts:[person], groups:[] }
const at = (day:string,time:string) => Date.parse(day + 'T' + time + '+08:00')
const day = '2026-12-18'

async function setup(t:TestContext, prepare:Prepare, busy=()=>false) {
  const dir = await mkdtemp(join(tmpdir(),'pc-daily-'))
  let db = await LocalStore.open(dir)
  db.saveContact(person)
  let now = at('2026-12-17','22:59')
  let task = new DailyTask(db,prepare,()=>now,busy)
  t.after(async () => {
    await task.close()
    db.close()
    await rm(dir, {recursive:true, force:true, maxRetries:5})
  })
  return {
    get task(){return task},
    get db(){return db},
    time(time:string,date=day) {now=at(date,time)},
    async restart() {
      await task.close()
      db.close()
      db=await LocalStore.open(dir)
      task = new DailyTask(db,prepare,()=>now,busy)
    },
  }
}

test('五类任务均从 10 点起，跨年、闰月和周一月初重合时按自然周期独立发送',async t=>{
  const events:string[]=[]
  const c=await setup(t,async (date,_signal,kind,period)=>{
    events.push([date,kind,period].join(' '))
    return async ()=>({submitted:1})
  })
  c.time('09:30','2026-02-27')
  for(const kind of ['studio','shop','douyin','video','pdd'] as const) {
    assert.throws(()=>c.task.save({...settings,kind,time:'09:59'}),/10:00/)
    for(const period of ['day','week','month'] as const) {
      const task=c.task.save({...settings,kind,time:'10:05',period})
      assert.equal(task.next?.day,{day:'2026-02-27',week:'2026-03-02',month:'2026-03-01'}[period])
    }
  }
  assert.throws(()=>c.task.save({...settings,period:'year'}))
  await c.restart()
  c.time('09:59','2026-06-01')
  await c.task.tick()
  assert.equal(events.length,0)
  c.time('10:00','2026-06-01')
  await c.task.tick()
  assert.equal(new Set(events).size,15)
  assert.ok(events.every(event=>event.startsWith('2026-05-31 ')))
  assert.ok(c.task.view().every(t=>t.last?.phase==='ready'))
  c.time('10:05','2026-06-01')
  await c.task.tick()
  await c.restart()
  await c.task.tick()
  assert.equal(events.length,15)
  for (const {settings:s,last,next} of c.task.view()) {
    assert.equal(last?.phase,'submitted')
    assert.equal(next?.day,{day:'2026-06-02',week:'2026-06-08',month:'2026-07-01'}[s.period!])
  }
  assert.equal(dailySlot('2024-02-28','10:05','month').reportDate,'2024-02-29')
  assert.equal(dailySlot('2026-12-31','10:05','month').reportDate,'2026-12-31')
  assert.equal(dailySlot('2026-12-31','10:05','week').day,'2027-01-04')
})

test('停止批次保留已提交数量，重启不续发，当天不再触发且次日计划不受影响',async t=>{
  let sent=0
  const c=await setup(t,async()=>async()=>{
    sent++
    return {submitted:1,stopped:true,error:'已停止本批次。'}
  })
  c.db.saveContact(other)
  c.task.save({...settings,contacts:[person,other]})
  c.time('10:55')
  await c.task.tick()
  await c.restart()
  await c.task.tick()
  const last=c.task.view()[0].last!
  assert.deepEqual([last.phase,last.submitted,last.total,sent],['stopped',1,2,1])
  c.time('10:55','2026-12-19')
  await c.task.tick()
  assert.equal(sent,2)
})

test('定时采集即使已错过时段也必须保留千川切回失败提示',async t=>{
  const c=await setup(t,async()=>{
    c.time('11:15')
    throw Object.assign(new Error('未能确认千川已切回原账户。'),{code:'QIANCHUAN_RESTORE_FAILED'})
  })
  c.task.save(settings)
  c.time('10:55')
  await c.task.tick()
  const last=c.task.view()[0].last!
  assert.equal(last.phase,'missed')
  assert.match(last.message,/切回/)
  assert.equal(last.submitted,0)
})

test('群身份核验明确失败，定时历史标记未提交且不自动重发',async t=>{
  let visits=0
  const c=await setup(t,async()=>async()=>{
    visits++
    return {submitted:0,blocked:true,error:'群身份不一致。'}
  })
  c.task.save(settings)
  c.time('10:55')
  await c.task.tick()
  await c.restart()
  await c.task.tick()
  const last=c.task.view()[0].last!
  assert.equal(last.phase,'failed')
  assert.match(last.message,/未提交/)
  assert.equal(visits,1)
})

test('旧任务保留原收件人，早于十点的时间按十点执行且不提前推送',async t=>{
  let sent=0
  const c=await setup(t,async()=>async()=>{sent++;return {submitted:1}})
  c.db.saveDaily({...settings,id:'old',revision:1,time:'08:55'},1)
  c.time('08:55')
  await c.task.tick()
  assert.equal(sent,0)
  const status=c.task.view()[0]
  assert.equal(status.next?.sendAt,at(day,'10:00'))
  assert.deepEqual(status.settings.contacts,[person])
  c.time('10:00')
  await c.task.tick()
  assert.equal(sent,1)
})

test('每日发送日期和昨天的报告日期独立计算，使用北京时间并处理跨月、跨年及闰年', () => {
  for (const [run,report] of [['2026-12-18','2026-12-17'],['2027-01-01','2026-12-31'],
    ['2028-03-01','2028-02-29'],['2027-03-01','2027-02-28'],['2027-05-01','2027-04-30']]) {
    const slot = dailySlot(run,'10:55')
    assert.equal(slot.reportDate,report)
    assert.equal(slot.prepareAt,at(run,'10:50'))
    assert.equal(slot.sendAt,at(run,'10:55'))
  }
  assert.equal(dailySlot(day,'00:02').sendAt,at(day,'10:00'))
  assert.throws(()=>dailySlot('2026-02-30','10:55'))
  for (const time of ['8:55','24:00','07:60','10:55:00','10:55\n']) assert.throws(()=>dailySlot(day,time))
})

test('同刻同来源只生成一张日报，单聊与群分别投送，其他来源失败不阻断，分时独立计时',async t=>{
  const collected:string[]=[], sent:string[]=[]
  const group={name:'运营群',organization:'测试公司',members:10,confidential:false}
  const c=await setup(t,async (date,_signal,kind)=>{
    collected.push(kind+' '+date)
    if (kind==='studio') throw new Error('千川暂时不可用')
    return async ({contacts,groups})=>{
      sent.push(...contacts.map(p=>p.nickname),...groups.map(g=>g.name))
      return {submitted:contacts.length+groups.length}
    }
  })
  c.db.saveGroup(group)
  const shop={...settings,name:'运营日报',kind:'shop'}
  const first=c.task.save(shop)
  const second=c.task.save({...shop,contacts:[],groups:[group]})
  assert.notEqual(first.settings.id,second.settings.id)
  c.task.save(settings)
  c.task.save({...shop,time:'11:05'})
  c.time('10:50')
  await c.task.tick()
  assert.deepEqual(c.task.view().map(s=>s.last?.phase),['ready','ready','failed',undefined])
  assert.deepEqual(collected.sort(),['shop 2026-12-17','studio 2026-12-17'])
  c.time('10:55')
  await Promise.all([c.task.tick(),c.task.tick()])
  assert.deepEqual(sent,['小林','运营群'])
  assert.deepEqual(c.task.view().map(s=>s.last?.phase),['submitted','submitted','failed',undefined])
  assert.deepEqual(c.task.view().slice(0,2).map(s=>s.last?.total),[1,1])
  await c.restart()
  c.time('11:05')
  await c.task.tick()
  assert.deepEqual(collected,['shop 2026-12-17','studio 2026-12-17','shop 2026-12-17'])
  assert.deepEqual(sent,['小林','运营群','小林'])
})

test('一个来源等待登录时其他来源继续发送，删除等待中的计划会中止采集且不会恢复',async t=>{
  const sent:string[]=[]
  const c=await setup(t,async (_date,signal,kind)=>{
    if (kind==='shop') {
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      signal.throwIfAborted()
    }
    return async ()=>{sent.push(kind);return {submitted:1}}
  })
  const shop=c.task.save({...settings,kind:'shop'})
  const host=c.task.save(settings)
  c.time('10:55')
  const running=c.task.tick()
  await new Promise(resolve=>setImmediate(resolve))
  try {
    assert.deepEqual(sent,['studio'])
    assert.throws(()=>c.task.remove({...shop.settings,revision:0}),/变化/)
  } finally {c.task.remove(shop.settings)}
  await running
  await c.restart()
  await c.task.tick()
  assert.deepEqual(c.task.view().map(s=>s.settings),[host.settings])
  assert.throws(()=>c.task.save(shop.settings),/变化/)
  assert.deepEqual(sent,['studio'])
})

test('取消部分共享采集不影响保留计划，旧版本不能改写，提交期间不能编辑或删除',async t=>{
  let resume!:()=>void
  const gate=new Promise<void>(resolve=>{resume=resolve})
  let aborted=false, submitting=false
  const sent:string[]=[]
  const c=await setup(t,async (_date,signal)=>{
    signal.addEventListener('abort',()=>{aborted=true})
    await gate
    return async ({contacts})=>{
      submitting=true
      sent.push(...contacts.map(p=>p.nickname))
      assert.throws(()=>c.task.remove(second.settings),/提交/)
      assert.throws(()=>c.task.save({...second.settings,enabled:false}),/提交/)
      return {submitted:1}
    }
  })
  c.db.saveContact(other)
  const first=c.task.save(settings)
  const second=c.task.save({...settings,contacts:[other]})
  c.time('10:55')
  const running=c.task.tick()
  const updated=c.task.save({...first.settings,enabled:false})
  assert.throws(()=>c.task.save(first.settings),/变化/)
  assert.equal(updated.last?.phase,'cancelled')
  resume()
  await running
  assert.equal(aborted,false)
  assert.equal(submitting,true)
  assert.deepEqual(sent,['小王'])
  assert.deepEqual(c.task.view().map(s=>s.last?.phase),['cancelled','submitted'])
})

test('相邻时刻的准备窗口重叠，后一个计划等待验证时仍要按时发送先前已生成的图片',async t=>{
  let rounds=0
  const sent:number[]=[]
  const c=await setup(t,async (_date,signal)=>{
    const round=++rounds
    if (round===2) {
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      signal.throwIfAborted()
    }
    return async ()=>{sent.push(round);return {submitted:1}}
  })
  c.task.save(settings)
  const later=c.task.save({...settings,time:'10:58'})
  t.mock.timers.enable({apis:['setTimeout']})
  const advance=async (time:string,ms:number)=>{
    c.time(time)
    t.mock.timers.tick(ms)
    await new Promise(resolve=>setImmediate(resolve))
  }
  try {
    c.time('10:49:59')
    c.task.start()
    await advance('10:50',1000)
    await advance('10:53',180_000)
    assert.deepEqual(c.task.view().map(s=>s.last?.phase),['ready','preparing'])
    await advance('10:55',120_000)
    assert.deepEqual(sent,[1])
    assert.deepEqual(c.task.view().map(s=>s.last?.phase),['submitted','preparing'])
  } finally {
    c.task.remove(later.settings)
    await c.task.close()
    t.mock.timers.reset()
  }
})

test('群资料变更后旧计划仍能立即暂停，重新启用或提交前必须重新核对群资料',async t=>{
  let submissions=0
  const c=await setup(t,async ()=>async ()=>{submissions++;return {submitted:1}})
  const group={name:'运营群',organization:'测试公司',members:8,confidential:false}
  const updated={...group,members:9}
  c.db.saveGroup(group)
  const old={...settings,contacts:[],groups:[group]}
  const first=c.task.save(old)
  c.task.save({...old,time:'10:57'})
  c.time('10:52')
  await c.task.tick()
  c.db.saveGroup(updated)
  const paused=c.task.save({...first.settings,enabled:false})
  assert.equal(paused.next,null)
  assert.equal(paused.last?.phase,'cancelled')
  assert.throws(()=>c.task.save({...paused.settings,enabled:true}),/群/)
  assert.throws(()=>c.task.save({...old,groups:[updated,updated]}))
  c.time('10:57')
  await c.task.tick()
  assert.equal(submissions,0)
  assert.equal(c.task.view()[1].last?.phase,'failed')
  c.task.save({...paused.settings,enabled:true,groups:[updated],time:'11:15'})
  c.time('11:15')
  await c.task.tick()
  assert.equal(submissions,1)
})

test('只接受本机明确保存的联系人，启动后不追发当天，提前采集，到点只提交一次', async t=>{
  const events:string[]=[]
  const c=await setup(t,async date=>{
    events.push('prepare '+date)
    return async (targets,update)=>{
      assert.deepEqual(targets,{contacts:[person],groups:[]})
      events.push('send '+date)
      update(1)
      assert.equal(c.task.view()[0].last?.submitted,1)
      return {submitted:1}
    }
  })
  assert.deepEqual(c.task.view(),[])
  for (const patch of [{time:'25:10'},{kind:'bundle'},{name:'   '},{name:'x'.repeat(61)},{groups:[{}]},{contacts:[]},{contacts:[person,person]},
     {contacts:[{...person,department:'测试公司-其他部门'}]},{contacts:[{...person,department:''}]},{enabled:'yes'}]){
    assert.throws(()=>c.task.save({...settings,...patch}))
  }
  const state=c.task.save(settings)
  assert.equal(state.next?.reportDate,'2026-12-17')
  assert.equal(state.next?.sendAt,at(day,'10:55'))
  assert.throws(()=>c.task.save({...settings,id:state.settings.id}),/已变化/)
  await c.task.tick()
  await c.restart()
  assert.equal(c.task.view()[0].settings.time,'10:55')
  c.time('10:49:59')
  await c.task.tick()
  assert.deepEqual(events,[])
  c.time('10:50')
  await Promise.all([c.task.tick(),c.task.tick()])
  assert.equal(c.task.view()[0].last?.phase,'ready')
  c.time('10:54:59')
  await c.task.tick()
  assert.deepEqual(events,['prepare 2026-12-17'])
  c.time('10:55')
  await Promise.all([c.task.tick(),c.task.tick()])
  assert.equal(c.task.view()[0].last?.phase,'submitted')
  assert.equal(c.task.view()[0].next?.reportDate,day)
  await c.restart()
  c.time('10:56')
  await c.task.tick()
  assert.deepEqual(events,['prepare 2026-12-17','send 2026-12-17'])
  assert.equal(c.task.view()[0].last?.submitted,1)
  c.time('10:55','2026-12-19')
  await c.task.tick()
  assert.deepEqual(events.slice(2),['prepare '+day,'send '+day])
})

test('延迟准备仍发送昨天，停用立即丢弃已准备的图片，错过窗口不补发', async t=>{
  let sent=0
  const c=await setup(t,async date=>{
    assert.equal(date,'2026-12-17')
    return async ()=>{sent++;return {submitted:1}}
  })
  c.task.save(settings)
  c.time('10:51')
  await c.task.tick()
  const disabled = c.task.save({...c.task.view()[0].settings,enabled:false})
  assert.equal(disabled.next,null)
  c.time('10:55')
  await c.task.tick()
  assert.equal(sent,0)
  c.time('11:30')
  c.task.save({...disabled.settings,enabled:true})
  await c.task.tick()
  c.time('11:30','2026-12-19')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'missed')
  assert.equal(sent,0)
})

test('失败、中途断线或部分提交不自动重试，下一天继续执行',async t=>{
  let attempts=0
  const c=await setup(t,async date=>{
    attempts++
    if(date==='2026-12-17') throw new Error('三店采集不完整')
    return async (_contacts,update)=>{
      update(1)
      if(date==='2026-12-18')return {submitted:1,error:'第二张提交结果不明确'}
      throw new Error('断线')
    }
  })
  c.db.saveContact(other)
  c.task.save({...settings,contacts:[person,other]})
  for(const [i,phase] of ['failed','uncertain','uncertain'].entries()){
    c.time('10:55','2026-12-'+(18+i))
    await c.task.tick()
    assert.equal(c.task.view()[0].last?.phase,phase)
    assert.equal(c.task.view()[0].last?.total,2)
    assert.equal(c.task.view()[0].last?.submitted,i?1:0)
    await c.restart()
    await c.task.tick()
    assert.equal(attempts,i+1)
  }
})

test('采集过程中关闭定时任务，不会把过时图片交给钉钉',async t=>{
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  let submitted=false
  const c=await setup(t,async ()=>{
    await gate
    return async ()=>{submitted=true;return {submitted:1}}
  })
  c.task.save(settings)
  c.time('10:55')
  const running=c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'preparing')
  c.task.save({...c.task.view()[0].settings,enabled:false})
  release()
  await running
  assert.equal(submitted,false)
  assert.equal(c.task.view()[0].next,null)
})

test('准备耗时跨过发送窗口、已开始发送时重启或服务当天改时间均不重发',async t=>{
  let submitted=0
  const c=await setup(t,async ()=>{
    c.time('11:06')
    return async ()=>{submitted++;return {submitted:1}}
  })
  c.task.save(settings)
  c.time('10:50')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'missed')
  assert.equal(submitted,0)
  c.db.recordDaily(c.task.view()[0].settings.id,{...c.task.view()[0].last!,phase:'sending',submitted:1})
  await c.restart()
  assert.equal(c.task.view()[0].last?.phase,'uncertain')
  const updated=c.task.save({...c.task.view()[0].settings,time:'11:10'})
  assert.equal(updated.next?.day,'2026-12-19')
  c.time('11:10')
  await c.task.tick()
  assert.equal(submitted,0)
})

test('崩溃发生在占位之后、更新界面记录之前仍不会二次提交',async t=>{
  let calls=0
  const c=await setup(t,async ()=>async ()=>{calls++;return {submitted:1}})
  c.task.save(settings)
  c.db.beginDispatch('daily:'+c.task.view()[0].settings.id+':2026-12-17')
  c.time('10:55')
  await c.task.tick()
  assert.equal(calls,0)
  assert.match(c.task.view()[0].last!.message,/重复/)
})

test('真实计时入口只在配置的分钟触发，重启后按本机存档重新计时，网页无需轮询',async t=>{
  const events:string[]=[]
  const c=await setup(t,async date=>{
    events.push('prepare '+date)
    return async ()=>{events.push('send');return {submitted:1}}
  })
  c.task.save(settings)
  await c.restart()
  t.mock.timers.enable({apis:['setTimeout']})
  const flush=()=>new Promise<void>(resolve=>setImmediate(resolve))
  c.time('10:49:57')
  c.task.start()
  c.task.start()
  t.mock.timers.tick(2999)
  await flush()
  assert.deepEqual(events,[])
  c.time('10:50')
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(events,['prepare 2026-12-17'])
  c.time('10:54:59')
  t.mock.timers.tick(30000)
  await flush()
  assert.equal(events.length,1)
  c.time('10:55')
  t.mock.timers.tick(1000)
  await flush()
  assert.deepEqual(events,['prepare 2026-12-17','send'])
  assert.equal(c.task.view()[0].last?.phase,'submitted')
  await c.task.close()
  t.mock.timers.reset()
})

test('等待其他采集和钉钉操作结束，原样保存保留已准备的图片，提交一次',async t=>{
  let busy=true, prepared=0, sent=0
  const c=await setup(t,async ()=>{
    prepared++
    return async ()=>{sent++;return {submitted:1}}
  },()=>busy)
  const state=c.task.save(settings)
  c.time('10:50')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'waiting')
  assert.equal(prepared,0)
  busy=false
  c.time('10:51')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'ready')
  busy=true
  c.time('10:55')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'waiting')
  assert.equal(sent,0)
  c.time('10:56')
  assert.deepEqual(c.task.save(state.settings).settings,state.settings)
  busy=false
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'submitted')
  assert.equal(prepared,1)
  assert.equal(sent,1)
  busy=true
  c.time('10:55','2026-12-19')
  await c.task.tick()
  c.time('11:05','2026-12-19')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'missed')
  assert.equal(prepared,1)
})

test('服务跨日重启将昨天未发送的记录标为错过，回拨时不再准备已处理的日报',async t=>{
  const dates:string[]=[]
  const c=await setup(t,async date=>{
    dates.push(date)
    return async ()=>({submitted:1})
  })
  c.task.save(settings)
  c.time('10:50')
  await c.task.tick()
  c.time('07:00','2026-12-19')
  await c.restart()
  assert.equal(c.task.view()[0].last?.phase,'missed')
  c.time('10:55','2026-12-19')
  await c.task.tick()
  c.time('10:55')
  await c.task.tick()
  assert.equal(c.task.view()[0].last?.phase,'missed')
  assert.deepEqual(dates,['2026-12-17','2026-12-18'])
})

test('提交前复核日期，跨日时停止剩余图片，保留已经提交的数量',async t=>{
  let sent=0
  const c=await setup(t,async ()=>async (_contacts,update,beforeSubmit)=>{
    beforeSubmit()
    update(++sent)
    c.time('00:01','2026-12-19')
    beforeSubmit()
    update(++sent)
    return {submitted:sent}
  })
  c.db.saveContact(other)
  c.task.save({...settings,contacts:[person,other]})
  c.time('10:55')
  await c.task.tick()
  assert.equal(sent,1)
  assert.equal(c.task.view()[0].last?.phase,'uncertain')
  assert.equal(c.task.view()[0].last?.submitted,1)
})
