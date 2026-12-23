import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PerformanceCollection } from '../electron/main/collection.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import { stores, type Snapshot } from '../src/modules/host-performance/roi.ts'
import { createRequire } from 'node:module'
import { parseBatch, shopNames } from '../src/modules/operations/model.ts'

const day = '2026-06-02'
const at = '2026-06-03T08:05:00Z'
const next = '2026-06-03T08:06:00Z'
const record: Snapshot = { shop: stores[0], collectedAt: at, data: { startDate:day, endDate:day,
  rows:[{date:day,time:'09:00:00',cost:20,gmv:100}] } }
const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
const batch = { source:'trade_shop_trade_overview', start:day, end:day, collectedAt:at,
  shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)})) }

test('三店日归档一次写入十组，重启后共用该批数据，缺组不能替换',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-ten-scopes-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const db=await LocalStore.open(dir)
  try {
    await db.operations.save(batch)
    const partial=structuredClone(batch)
    partial.collectedAt=next
    delete partial.shops[0].segments.partnerCard
    await assert.rejects(db.operations.save(partial),/明细|合作/)
    await assert.rejects(db.operations.save({...partial,shops:partial.shops.map(({segments,...row})=>row)}),/明细|十组/)
  } finally {db.close()}
  const fresh=await LocalStore.open(dir)
  try {
    assert.deepEqual(fresh.dailyBatch(day,0),batch)
    assert.deepEqual((await fresh.operations.summary()).batches,[batch])
  } finally {fresh.close()}
})

for (const generation of ['旧合作汇总','旧七组']) test(generation+'归档可查看全店，不能生成新分组报告，补齐十组后复用新快照',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-old-partner-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const db=await LocalStore.open(dir)
  try {
    const old=structuredClone(batch)
    for (const row of old.shops) {
      const {live,video,card,partnerLive,partnerVideo,partnerCard}=row.segments
      row.segments=generation==='旧七组' ? {live,video,card,partnerLive,partnerVideo,partnerCard} :
        {live,video,card,partner:partnerLive}
    }
    const raw=new DatabaseSync(join(dir,'pushcenter.sqlite'))
    try {
      raw.prepare("INSERT INTO reports VALUES ('shop',?,?,?,?,?)").run(old.source,day,day,Date.parse(at),JSON.stringify(old))
      const {batches,unreadable}=await db.operations.summary()
      assert.deepEqual(unreadable,[])
      assert.deepEqual(batches[0].shops.map(row=>row.current),batch.shops.map(row=>row.current))
      assert.equal(db.tradeBatch({start:day,end:day}),undefined)
      assert.equal(raw.prepare("SELECT payload FROM reports WHERE source='shop'").get()?.payload,JSON.stringify(old))
    } finally {raw.close()}
    await assert.rejects(db.operations.save(old),/明细|十组/)
    await db.operations.save({...batch,collectedAt:next})
    assert.deepEqual(db.dailyBatch(day,0),{...batch,collectedAt:next})
  } finally {db.close()}
})

test('旧首页归档不能导入、预览或定时发送，同一天可以重新采集成交概览',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-only-trade-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const old={...batch,source:undefined}
  assert.throws(()=>parseBatch(old),/成交概览/)
  await mkdir(join(dir,'operations'))
  const oldFile=join(dir,'operations',day+'_'+day+'.json')
  await writeFile(oldFile,JSON.stringify(old))
  const db=await LocalStore.open(dir)
  try {
    const raw=new DatabaseSync(join(dir,'pushcenter.sqlite'))
    raw.prepare("INSERT INTO reports VALUES ('shop','',?,?,?,?)").run(day,day,Date.parse(at),JSON.stringify(old))
    raw.close()
    assert.deepEqual(await db.operations.summary(),{batches:[],unreadable:[]})
    for(const shop of stores) await db.performance.save({...record,shop})
    assert.throws(()=>db.dailyBatch(day,0),/不完整|成交概览/)
    await assert.rejects(db.operations.save(old),/成交概览/)
    await db.operations.save({...batch,collectedAt:next})
    assert.deepEqual(db.dailyBatch(day,0).shops[0].current,values)
    assert.equal((await db.operations.summary()).batches.length,1)
    assert.equal(await readFile(oldFile,'utf8'),JSON.stringify(old))
  } finally { db.close() }
})

test('SQLite 仅迁移有效归档，关闭后保留最新版本、进度及联系人，原文件不变', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-local-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  await mkdir(join(dir,'records'))
  await mkdir(join(dir,'trade_shop_trade_overview'))
  const source=join(dir,'records','0_'+day+'_'+day+'.json')
  await writeFile(source,JSON.stringify(record))
  await writeFile(join(dir,'records','1_'+day+'_'+day+'.json'),JSON.stringify(record))
  await writeFile(join(dir,'trade_shop_trade_overview',day+'_'+day+'.json'),JSON.stringify(batch))
  await writeFile(join(dir,'trade_shop_trade_overview','2026-06-01_2026-06-01.json'),'{')
  const contact={nickname:'测试昵称',realName:'测试姓名',role:'运营主管'}
  let db=await LocalStore.open(dir)
  try {
    const summary=await db.performance.summary()
    assert.equal(summary.hours.length,1)
    assert.match(summary.warning,/1 份/)
    const ops=await db.operations.summary()
    assert.equal(ops.batches.length,1)
    assert.equal(ops.unreadable.length,1)
    assert.equal(ops.batches[0].shops.length,3)
    await db.performance.save({...record,collectedAt:next})
    await assert.rejects(db.performance.save(record),/较新/)
    const future = new Date(Date.now()+86400000).toISOString()
    await assert.rejects(db.performance.save({...record,collectedAt:future}), /时间/)
    await assert.rejects(db.operations.save({...batch,collectedAt:future}), /时间/)
    await db.operations.save({...batch,collectedAt:next})
    await assert.rejects(db.operations.save(batch),/较新/)
    await assert.rejects(db.operations.save({...batch,shops:batch.shops.slice(1)}))
    await assert.rejects(db.performance.save({...record,shop:'不在名单'}))
    await db.performance.checkpoint({ id:'abc' })
    db.saveContact(contact)
    db.saveContact(contact)
    assert.throws(()=>db.saveContact({...contact,nickname:'a\nb'}))
  } finally { db.close() }
  assert.equal(await readFile(source,'utf8'),JSON.stringify(record))
  db=await LocalStore.open(dir)
  try {
    assert.deepEqual(db.contacts(),[contact])
    assert.deepEqual(await db.performance.pending(),{id:'abc'})
    await db.performance.checkpoint(null)
    assert.equal(await db.performance.pending(),null)
    assert.equal((await db.performance.summary()).hours[0].collectedAt,next)
    assert.equal((await db.operations.summary()).batches[0].collectedAt,next)
  } finally { db.close() }
})

test('服务退出时保留未完成店铺，用户主动停止才删除断点', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-interrupt-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const db=await LocalStore.open(dir)
  let notify!:()=>void
  const waiting=new Promise<void>(resolve=>{notify=resolve})
  const driver={collect:async (_:unknown,shops:unknown,signal:AbortSignal)=>{
    notify()
    await new Promise(resolve=>signal.addEventListener('abort', resolve,{once:true}))
    signal.throwIfAborted()
  }}
  const run=new PerformanceCollection(db.performance,driver)
  const {id}=run.start({start:day,end:day})
  await waiting
  run.interrupt()
  await run.finished
  db.close()
  const fresh=await LocalStore.open(dir)
  try {
    const second=new PerformanceCollection(fresh.performance,driver)
    await second.restore()
    assert.equal(second.view().state,'paused')
    assert.equal(second.view().id,id)
    second.stop(id)
    await second.finished
    assert.equal(await fresh.performance.pending(),null)
  } finally { fresh.close() }
})

test('旧联系人可补全部门，保留精确身份和跨重启的批次防重记录', async t => {
  const dir=await mkdtemp(join(tmpdir(),'pc-legacy-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const legacy=new DatabaseSync(join(dir,'pushcenter.sqlite'))
  legacy.exec("CREATE TABLE contacts(id INTEGER PRIMARY KEY,nickname TEXT,realName TEXT,role TEXT, UNIQUE(nickname,realName,role)); INSERT INTO contacts VALUES(1,'小林','林测试','运营主管')")
  legacy.close()
  const person={nickname:'小林',realName:'林测试',role:'运营主管'}
  const full={...person,department:'公司-运营部-事业部C'}
  let db=await LocalStore.open(dir)
  try {
    assert.deepEqual(db.contacts(),[person])
    assert.deepEqual(db.saveContact(full),[full])
    assert.deepEqual(db.saveContact(person),[full])
    assert.throws(()=>db.saveContact({...person,department:'公司\n新部门'}))
    assert.throws(()=>db.saveContact({...person,department:'公司-其他部门'}))
    db.beginDispatch('test-id')
    db.close()
    db=await LocalStore.open(dir)
    assert.deepEqual(db.contacts(),[full])
    assert.throws(()=>db.beginDispatch('test-id'),/重复/)
  } finally {db.close()}
})

test('主播逐日存档拒绝缺日、缺小时和冲突，重启复用，三店中任一家单独变动后需重新核对',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-roster-days-'))
  let db=await LocalStore.open(dir)
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  for (const shop of stores) await db.performance.save({...record,shop})
  const slot={date:day,store:stores[0],person:'测试主播',role:'主播' as const,startMinute:540,endMinute:600,
    original:'测试主播',sheet:'排班',cell:'A1',group:'一',time:'09:00-10:00'}
  const since=Date.parse(at)
  assert.throws(()=>db.saveRosterDay(day,since,{shifts:[]}),/排班/)
  assert.throws(()=>db.saveRosterDay(day,since,{shifts:[{...slot,date:'2026-06-01',endMinute:1500}]}),/排班/)
  assert.throws(()=>db.saveRosterDay(day,since,{shifts:[{...slot,endMinute:660}]}),/明细缺失/)
  assert.throws(()=>db.saveRosterDay(day,since,{shifts:[slot,{...slot,person:'另一主播'}]}),/重叠/)
  assert.equal(db.studioDay(day),undefined)
  assert.equal(db.saveRosterDay(day,since,{shifts:[],restDays:[day]}).rest,true)
  const saved=db.saveRosterDay(day,since,{shifts:[slot]})
  db.close()
  db=await LocalStore.open(dir)
  assert.deepEqual(db.studioDay(day),saved)
  await db.performance.save({...record,collectedAt:next})
  assert.equal(db.studioDay(day),undefined)
})

test('定时日报只使用本轮三店同一天数据，排除旧归档和跨日采集',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-daily-source-'))
  const db=await LocalStore.open(dir)
  t.after(async ()=>{db.close();await rm(dir,{recursive:true,force:true})})
  await db.operations.save(batch)
  for(const shop of stores) await db.performance.save({...record,shop,data:{...record.data,endDate:'2026-06-03'}})
  assert.equal(db.dailyBatch(day,Date.parse(at)).start,day)
  assert.throws(()=>db.dailyHours(day,Date.parse(at)),/三店/)
  for(const shop of stores) await db.performance.save({...record,shop})
  const current=db.dailyHours(day,Date.parse(at))
  assert.equal(current.length,3)
  assert.ok(current.every(x=>x.date===day))
  assert.throws(()=>db.dailyBatch(day,Date.parse(next)),/三店/)
  await db.operations.save({...batch,collectedAt:next})
  assert.throws(()=>db.dailyHours(day,Date.parse(next)),/三店/)
  assert.equal(db.dailyBatch(day,Date.parse(next)).collectedAt,next)
})

test('暂停的拼多多任务重启后保留绑定，旧客户端只看到支持的任务，切换类型不会重复',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-binding-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  const plan={id:'one',name:'日报',enabled:false,time:'10:05',period:'day' as const,revision:1,contacts:[person],groups:[]}
  const db=await LocalStore.open(dir)
  try {
    db.saveContact(person)
    db.saveDaily({...plan,kind:'pdd'},10)
    db.saveDaily({...plan,id:'two',kind:'studio',contacts:[]},11)
  } finally {db.close()}
  const legacy=new DatabaseSync(join(dir,'pushcenter.sqlite'),{readOnly:true})
  try {
    assert.deepEqual(legacy.prepare('SELECT id FROM daily_tasks').all().map(row=>row.id),['two'])
  } finally {legacy.close()}
  const fresh=await LocalStore.open(dir)
  try {
    assert.deepEqual(fresh.dailySettings(plan.id),{...plan,kind:'pdd',savedAt:10})
    assert.deepEqual(fresh.deleteRecipient(person),{inUse:[{id:'one',name:'日报',enabled:false}]})
    for (const kind of ['shop','pdd'] as const) {
      fresh.saveDaily({...plan,kind},12)
      assert.equal(fresh.dailySettings(plan.id)?.kind,kind)
      assert.equal(fresh.dailyTasks().length,2)
    }
    fresh.deleteDaily(plan.id)
    assert.deepEqual(fresh.dailyTasks().map(row=>row.id),['two'])
  } finally {fresh.close()}
})

test('删除前列出所有引用的任务，确认时复查新增绑定，手动解绑后才能删除',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-recipient-tasks-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const db=await LocalStore.open(dir)
  try {
    const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
    const group={name:'测试群（周报）',organization:'测试企业（总部）',members:12,confidential:false}
    const other={...group,organization:'其他公司'}
    db.saveContact(person)
    db.saveGroup(group)
    db.saveGroup(other)
    assert.deepEqual(db.recipientTasks(person),[])
    assert.deepEqual(db.recipientTasks(group),[])
    const first={id:'first',name:'每周运营',enabled:true}
    const second={id:'second',name:'月度汇总',enabled:false}
    const data={kind:'shop' as const,time:'10:20',revision:1,contacts:[{...person,department:'测试公司-旧部门'}],
      groups:[{name:'测试群(周报)',organization:'测试企业(总部)',members:10}]}
    db.saveDaily({...first,...data,period:'week'},10)
    db.saveDaily({...second,...data,period:'month'},11)
    const before=db.dailyTasks()
    for(const target of [person,group]){
      assert.deepEqual(db.recipientTasks(target),[first,second])
      assert.deepEqual(db.deleteRecipient(target),{inUse:[first,second]})
    }
    assert.deepEqual(db.dailyTasks(),before)
    assert.deepEqual(db.contacts(),[person])
    assert.deepEqual(db.groups(),[group,other])
    db.saveDaily({...before[0],contacts:[],groups:[other],revision:2},12)
    assert.deepEqual(db.deleteRecipient(person),{inUse:[second]})
    db.saveDaily({...before[1],contacts:[],groups:[other],revision:2},13)
    assert.deepEqual(db.deleteRecipient(group),{contacts:[person],groups:[other]})
    assert.deepEqual(db.deleteRecipient(person),{contacts:[],groups:[other]})
    assert.deepEqual(db.dailyTasks().map(t=>t.groups),[[other],[other]])
  } finally {db.close()}
})

test('删除仅匹配当前资料，旧群不会在重启后恢复，防重记录保留',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-recipient-legacy-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const legacy={name:'测试群',organization:'示例（公司）',members:10}
  const updated={...legacy,organization:'示例(公司)',members:11,confidential:false}
  const other={...legacy,organization:'其他企业'}
  const person={nickname:'小林',realName:'林测试',role:'运营经理'}
  const db=await LocalStore.open(dir)
  try {
    db.saveContact(person)
    db.saveStudioGroup(legacy)
    db.saveGroup(other)
    db.beginDispatch('studio-group:2026-06-02:示例(公司):测试群')
    db.saveGroup(updated)
    assert.throws(()=>db.deleteRecipient(legacy),/资料已变化/)
    assert.throws(()=>db.deleteRecipient({...updated,confidential:true}),/资料已变化/)
    assert.throws(()=>db.deleteRecipient({...person,department:'测试公司'}),/资料已变化/)
    assert.throws(()=>db.deleteRecipient(null))
    assert.deepEqual(db.deleteRecipient(other),{contacts:[person],groups:[updated]})
    assert.deepEqual(db.studioGroup(),legacy)
    assert.deepEqual(db.deleteRecipient(updated),{contacts:[person],groups:[]})
    assert.equal(db.studioGroup(),null)
    db.saveStudioGroup(legacy)
    assert.deepEqual(db.deleteRecipient(legacy),{contacts:[person],groups:[]})
    assert.deepEqual(db.deleteRecipient(person),{contacts:[],groups:[]})
    assert.throws(()=>db.deleteRecipient(person),/资料已变化/)
  } finally {db.close()}
  const fresh=await LocalStore.open(dir)
  try {
    assert.deepEqual(fresh.contacts(),[])
    assert.deepEqual(fresh.groups(),[])
    assert.ok(fresh.dispatchStarted('studio-group:2026-06-02:示例(公司):测试群'))
  } finally {fresh.close()}
})

test('移除旧组合但保留联系人、群、防重和历史，旧核验群继续使用原身份',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-task-migrate-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const file=join(dir,'pushcenter.sqlite')
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  const group={name:'直播测试群',organization:'测试公司',members:15}
  const legacy=new DatabaseSync(file)
  legacy.exec(`
    CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE daily_runs(day TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE dispatches(batchId TEXT PRIMARY KEY,started INTEGER NOT NULL);
    INSERT INTO dispatches VALUES('daily:2026-06-02',1234);
    INSERT INTO daily_runs VALUES('2026-06-03','{"phase":"submitted"}');
  `)
  const add=legacy.prepare('INSERT INTO state VALUES(?,?)')
  add.run('daily',JSON.stringify({enabled:true,contacts:[person],time:'09:05',revision:3,savedAt:1}))
  add.run('studioGroup',JSON.stringify(group))
  legacy.close()
  let db=await LocalStore.open(dir)
  try {
    assert.deepEqual(db.dailyTasks(),[])
    assert.deepEqual(db.contacts(),[person])
    assert.equal(db.dispatchStarted('daily:2026-06-02'),1234)
    assert.deepEqual(db.groups(),[group])
    const ordinary={...group,name:'单独运营群',confidential:false}
    assert.deepEqual(db.saveGroup(ordinary),[group,ordinary])
    assert.deepEqual(db.saveGroup({...ordinary,members:20}),[group,{...ordinary,members:20}])
    assert.equal(db.studioGroup()?.name,group.name)
    db.close()
    db=await LocalStore.open(dir)
    assert.deepEqual(db.dailyTasks(),[])
    assert.deepEqual(db.groups(),[group,{...ordinary,members:20}])
    const check=new DatabaseSync(file,{readOnly:true})
    try {
      assert.equal(check.prepare("SELECT value FROM state WHERE key='daily'").get(),undefined)
      assert.equal(check.prepare('SELECT day FROM daily_runs').get()?.day,'2026-06-03')
    } finally {check.close()}
  } finally {db.close()}
})
