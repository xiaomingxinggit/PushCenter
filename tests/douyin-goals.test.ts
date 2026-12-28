import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createLocalService } from '../electron/main/local-service.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import { shopNames, tradeSource } from '../src/modules/operations/model.ts'
import { marketingRoi } from '../src/modules/operations/goals.ts'
import { webApi } from '../web/api.ts'

const goal={month:'2026-06',gsv:100000.29,roi:4.25}
const unexpected=async()=>{throw new Error('不应调用外部服务')}

test('综合营销 ROI 用净成交除以消耗与预估佣金之和，零和缺值区分',()=>{
  const totals={gsv:21.21,ad:3.03,estimatedCommission:4.04}
  assert.equal(marketingRoi(totals),3)
  assert.equal(marketingRoi({...totals,ad:0}),5.25)
  assert.equal(marketingRoi({...totals,estimatedCommission:0}),7)
  assert.equal(marketingRoi({...totals,gsv:0}),0)
  assert.equal(marketingRoi({...totals,ad:0,estimatedCommission:0}),null)
  for(const key of ['gsv','ad','estimatedCommission'])assert.equal(marketingRoi({...totals,[key]:null}),null)
  assert.equal(marketingRoi(null),null)
})

test('从没有月目标表的旧库升级，按月保存三店合计目标，重开后原日报与防重记录不变',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-goals-upgrade-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
  const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
  const date='2026-06-02'
  const batch={source:tradeSource,start:date,end:date,collectedAt:'2026-06-03T01:00:00Z',
    shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)}))}
  const old=new DatabaseSync(join(dir,'pushcenter.sqlite'))
  try {
    old.exec(`CREATE TABLE reports(source TEXT,shop TEXT,start TEXT,end TEXT,captured INTEGER,payload TEXT,
      PRIMARY KEY(source,shop,start,end)) STRICT;
      CREATE TABLE dispatches(batchId TEXT PRIMARY KEY,started INTEGER NOT NULL) STRICT;
      INSERT INTO dispatches VALUES('sample',1000);`)
    old.prepare("INSERT INTO reports VALUES('shop',?,?,?,?,?)")
      .run(tradeSource,date,date,Date.parse(batch.collectedAt),JSON.stringify(batch))
  } finally {old.close()}

  const next={month:'2026-07',gsv:123456,roi:3}
  const edited={...goal,gsv:200000.01,roi:3.15}
  const db=await LocalStore.open(dir)
  try {
    assert.deepEqual(db.listDouyinGoals(),[])
    assert.deepEqual(db.saveDouyinGoal(goal),goal)
    assert.deepEqual(db.saveDouyinGoal(next),next)
    assert.deepEqual(db.saveDouyinGoal(edited),edited)
  } finally {db.close()}
  const reopened=await LocalStore.open(dir)
  try {
    assert.deepEqual(reopened.listDouyinGoals(),[next,edited])
    assert.deepEqual(reopened.dailyBatch(date,0),batch)
    assert.equal(reopened.dispatchStarted('sample'),1000)
  } finally {reopened.close()}
})

test('抖音目标独立于成交归档，本机接口写入与桌面读取一致，非法输入和更新期间均不覆盖',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-goals-api-'))
  const service=await createLocalService({
    appDir:dir,appData:dir,local:dir,temp:dir,scheduleDir:dir,native:'',openFolder:unexpected,capture:unexpected,
    adapters:{download:unexpected,shop:unexpected,host:{settings:unexpected,configure:unexpected,importConnection:unexpected,collect:unexpected}},
  })
  const api=webApi(service.actions)
  const server=createServer((req,res)=>void api.handle(req,res,()=>res.end()))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.close()
    await once(server,'close')
    await service.close()
    await rm(dir,{recursive:true,force:true,maxRetries:5})
  })
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port
  const call=(method:string,input:unknown=null)=>fetch(origin+'/api/operations/'+method,{
    method:'POST',headers:{origin,'content-type':'application/json','x-pushcenter':api.token},body:JSON.stringify(input),
  })
  const saved=await call('save-goal',goal)
  assert.equal(saved.status,200)
  assert.deepEqual(await saved.json(),{data:goal})
  const save=service.actions.get('operations:save-goal')!
  await assert.rejects(save({...goal,roi:3.145}),/^Error: 综合营销 ROI 目标.*两位小数/)
  for (const input of [null,{...goal,month:'2026-13'},{...goal,month:'2026-6'},{...goal,month:'2026-00'},{...goal,month:'2100-01'},
    {...goal,gsv:0},{...goal,gsv:1.001},{...goal,gsv:'1'},{...goal,roi:-1},{...goal,roi:0},{...goal,roi:NaN},
    {...goal,gsv:Infinity},{...goal,roi:Infinity},{...goal,roi:'1'}]) {
    await assert.rejects(save(input),/目标|月份/)
  }
  const cancel=service.reserveUpdate()
  await assert.rejects(save({...goal,roi:6}),/更新/)
  cancel()
  assert.deepEqual(await service.actions.get('operations:list-goals')!(null),[goal])
  assert.deepEqual(await (await call('list-goals')).json(),{data:[goal]})
  assert.deepEqual(await service.actions.get('operations:list')!(null),{batches:[],unreadable:[]})
})
