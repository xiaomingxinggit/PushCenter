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
const {indicators}=createRequire(import.meta.url)('./trade-fixture.cjs')
const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
const batch = { source:'trade_shop_trade_overview', start:day, end:day, collectedAt:at,
  shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values})) }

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
    assert.throws(()=>db.dailySources(day,0),/不完整|成交概览/)
    await assert.rejects(db.operations.save(old),/成交概览/)
    await db.operations.save({...batch,collectedAt:next})
    assert.deepEqual(db.dailySources(day,0).batch.shops[0].current,values)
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

test('定时日报只使用本轮三店同一天数据，排除旧归档和跨日采集',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-daily-source-'))
  const db=await LocalStore.open(dir)
  t.after(async ()=>{db.close();await rm(dir,{recursive:true,force:true})})
  await db.operations.save(batch)
  for(const shop of stores) await db.performance.save({...record,shop,data:{...record.data,endDate:'2026-06-03'}})
  assert.throws(()=>db.dailySources(day,Date.parse(at)),/三店/)
  for(const shop of stores) await db.performance.save({...record,shop})
  const current=db.dailySources(day,Date.parse(at))
  assert.equal(current.batch.start,day)
  assert.equal(current.hours.length,3)
  assert.ok(current.hours.every(x=>x.date===day))
  assert.throws(()=>db.dailySources(day,Date.parse(next)),/三店/)
  await db.operations.save({...batch,collectedAt:next})
  assert.throws(()=>db.dailySources(day,Date.parse(next)),/三店/)
})
