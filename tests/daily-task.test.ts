import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalStore } from '../electron/main/local-store.ts'
import { DailyTask, type Prepare } from '../electron/main/daily-task.ts'
import { dailySlot } from '../src/center/schedule.ts'

const person = { nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部-事业部C' }
const settings = { revision:0, enabled:true, time:'08:55', contacts:[person] }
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

test('每日发送日期和昨天的报告日期独立计算，使用北京时间并处理跨月、跨年及闰年', () => {
  for (const [run,report] of [['2026-12-18','2026-12-17'],['2027-01-01','2026-12-31'],
    ['2028-03-01','2028-02-29'],['2027-03-01','2027-02-28'],['2027-05-01','2027-04-30']]) {
    const slot = dailySlot(run,'08:55')
    assert.equal(slot.reportDate,report)
    assert.equal(slot.prepareAt,at(run,'08:50'))
    assert.equal(slot.sendAt,at(run,'08:55'))
  }
  assert.equal(dailySlot(day,'00:02').prepareAt,at(day,'00:00'))
  assert.throws(()=>dailySlot('2026-02-30','08:55'))
  for (const time of ['8:55','24:00','07:60','08:55:00','08:55\n']) assert.throws(()=>dailySlot(day,time))
})

test('只接受本机明确保存的联系人，启动后不追发当天，提前采集，到点只提交一次', async t=>{
  const events:string[]=[]
  const c=await setup(t,async date=>{
    events.push('prepare '+date)
    return async (contacts,update)=>{
      assert.deepEqual(contacts,[person])
      events.push('send '+date)
      update(1)
      assert.equal(c.task.view().last?.submitted,1)
      return {submitted:2}
    }
  })
  assert.equal(c.task.view().next,null)
  for (const patch of [{time:'25:10'},{contacts:[]},{contacts:[person,person]},
     {contacts:[{...person,department:'测试公司-其他部门'}]},{contacts:[{...person,department:''}]},{enabled:'yes'}]){
    assert.throws(()=>c.task.save({...settings,...patch}))
  }
  const state=c.task.save(settings)
  assert.equal(state.next?.reportDate,'2026-12-17')
  assert.equal(state.next?.sendAt,at(day,'08:55'))
  assert.throws(()=>c.task.save(settings),/已变化/)
  await c.task.tick()
  await c.restart()
  assert.equal(c.task.view().settings.time,'08:55')
  c.time('08:49:59')
  await c.task.tick()
  assert.deepEqual(events,[])
  c.time('08:50')
  await Promise.all([c.task.tick(),c.task.tick()])
  assert.equal(c.task.view().last?.phase,'ready')
  c.time('08:54:59')
  await c.task.tick()
  assert.deepEqual(events,['prepare 2026-12-17'])
  c.time('08:55')
  await Promise.all([c.task.tick(),c.task.tick()])
  assert.equal(c.task.view().last?.phase,'submitted')
  assert.equal(c.task.view().next?.reportDate,day)
  await c.restart()
  c.time('08:56')
  await c.task.tick()
  assert.deepEqual(events,['prepare 2026-12-17','send 2026-12-17'])
  assert.equal(c.task.view().last?.submitted,2)
  c.time('08:55','2026-12-19')
  await c.task.tick()
  assert.deepEqual(events.slice(2),['prepare '+day,'send '+day])
})

test('延迟准备仍发送昨天，停用立即丢弃已准备的图片，错过窗口不补发', async t=>{
  let sent=0
  const c=await setup(t,async date=>{
    assert.equal(date,'2026-12-17')
    return async ()=>{sent++;return {submitted:2}}
  })
  c.task.save(settings)
  c.time('08:51')
  await c.task.tick()
  const disabled = c.task.save({...c.task.view().settings,enabled:false})
  assert.equal(disabled.next,null)
  c.time('08:55')
  await c.task.tick()
  assert.equal(sent,0)
  c.time('09:30')
  c.task.save({...disabled.settings,enabled:true})
  await c.task.tick()
  c.time('09:30','2026-12-19')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'missed')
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
  c.task.save(settings)
  for(const [i,phase] of ['failed','uncertain','uncertain'].entries()){
    c.time('08:55','2026-12-'+(18+i))
    await c.task.tick()
    assert.equal(c.task.view().last?.phase,phase)
    assert.equal(c.task.view().last?.submitted,i?1:0)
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
    return async ()=>{submitted=true;return {submitted:2}}
  })
  c.task.save(settings)
  c.time('08:55')
  const running=c.task.tick()
  assert.equal(c.task.view().last?.phase,'preparing')
  c.task.save({...c.task.view().settings,enabled:false})
  release()
  await running
  assert.equal(submitted,false)
  assert.equal(c.task.view().next,null)
})

test('准备耗时跨过发送窗口、已开始发送时重启或服务当天改时间均不重发',async t=>{
  let submitted=0
  const c=await setup(t,async ()=>{
    c.time('09:06')
    return async ()=>{submitted++;return {submitted:2}}
  })
  c.task.save(settings)
  c.time('08:50')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'missed')
  assert.equal(submitted,0)
  c.db.recordDaily({...c.task.view().last!,phase:'sending',submitted:1})
  await c.restart()
  assert.equal(c.task.view().last?.phase,'uncertain')
  const updated=c.task.save({...c.task.view().settings,time:'09:10'})
  assert.equal(updated.next?.day,'2026-12-19')
  c.time('09:10')
  await c.task.tick()
  assert.equal(submitted,0)
})

test('崩溃发生在占位之后、更新界面记录之前仍不会二次提交',async t=>{
  let calls=0
  const c=await setup(t,async ()=>async ()=>{calls++;return {submitted:2}})
  c.task.save(settings)
  c.db.beginDispatch('daily:2026-12-17')
  c.time('08:55')
  await c.task.tick()
  assert.equal(calls,0)
  assert.match(c.task.view().last!.message,/重复/)
})

test('真实计时入口只在配置的分钟触发，重启后按本机存档重新计时，网页无需轮询',async t=>{
  const events:string[]=[]
  const c=await setup(t,async date=>{
    events.push('prepare '+date)
    return async ()=>{events.push('send');return {submitted:2}}
  })
  c.task.save(settings)
  await c.restart()
  t.mock.timers.enable({apis:['setTimeout']})
  const flush=()=>new Promise<void>(resolve=>setImmediate(resolve))
  c.time('08:49:57')
  c.task.start()
  c.task.start()
  t.mock.timers.tick(2999)
  await flush()
  assert.deepEqual(events,[])
  c.time('08:50')
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(events,['prepare 2026-12-17'])
  c.time('08:54:59')
  t.mock.timers.tick(30000)
  await flush()
  assert.equal(events.length,1)
  c.time('08:55')
  t.mock.timers.tick(1000)
  await flush()
  assert.deepEqual(events,['prepare 2026-12-17','send'])
  assert.equal(c.task.view().last?.phase,'submitted')
  await c.task.close()
  t.mock.timers.reset()
})

test('等待其他采集和钉钉操作结束，原样保存保留已准备的图片，提交一次',async t=>{
  let busy=true, prepared=0, sent=0
  const c=await setup(t,async ()=>{
    prepared++
    return async ()=>{sent++;return {submitted:2}}
  },()=>busy)
  const state=c.task.save(settings)
  c.time('08:50')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'waiting')
  assert.equal(prepared,0)
  busy=false
  c.time('08:51')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'ready')
  busy=true
  c.time('08:55')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'waiting')
  assert.equal(sent,0)
  c.time('08:56')
  assert.deepEqual(c.task.save(state.settings).settings,state.settings)
  busy=false
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'submitted')
  assert.equal(prepared,1)
  assert.equal(sent,1)
  busy=true
  c.time('08:55','2026-12-19')
  await c.task.tick()
  c.time('09:05','2026-12-19')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'missed')
  assert.equal(prepared,1)
})

test('服务跨日重启将昨天未发送的记录标为错过，回拨时不再准备已处理的日报',async t=>{
  const dates:string[]=[]
  const c=await setup(t,async date=>{
    dates.push(date)
    return async ()=>({submitted:2})
  })
  c.task.save(settings)
  c.time('08:50')
  await c.task.tick()
  c.time('07:00','2026-12-19')
  await c.restart()
  assert.equal(c.task.view().last?.phase,'missed')
  c.time('08:55','2026-12-19')
  await c.task.tick()
  c.time('08:55')
  await c.task.tick()
  assert.equal(c.task.view().last?.phase,'missed')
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
  c.task.save(settings)
  c.time('08:55')
  await c.task.tick()
  assert.equal(sent,1)
  assert.equal(c.task.view().last?.phase,'uncertain')
  assert.equal(c.task.view().last?.submitted,1)
})
