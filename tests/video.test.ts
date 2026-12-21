import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { LocalStore } from '../electron/main/local-store.ts'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import { legacyVideoBatch, videoBatch, videoShops } from './video-fixture.ts'
import type { VideoJob } from '../src/modules/video/runtime.ts'

const range={start:'2026-05-01',end:'2026-05-31'}
const date='2026-05-09'
const invalid=async()=>{throw new Error('不应访问其他服务')}

test('双榜按完整区间和账户配置隔离，允许同素材分别上榜，拒绝缺失、乱序或重复的榜单',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-'))
  let db=await LocalStore.open(dir,videoShops)
  t.after(async()=>{db.close(); await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const data=videoBatch(range)
  data.accounts[0].materials=[]
  data.accounts[1].liveMaterials=[]
  data.accounts[1].materials[0].title='  示例\u00b7视频\n一 '
  const saved=db.video.save({...data,extra:'do not archive'},range)
  assert.equal('extra' in saved,false)
  assert.equal(saved.accounts[1].materials[0].title,'示例 视频 一')
  assert.deepEqual(saved.accounts[1].liveMaterials,[])
  assert.equal(saved.accounts[0].liveMaterials?.length,5)
  assert.equal(saved.accounts[2].materials[0].materialId,saved.accounts[2].liveMaterials?.[4].materialId)
  assert.equal(saved.accounts[2].materials[0].spendFen,120234)
  assert.equal(saved.accounts[2].liveMaterials?.[4].spendFen,81842)
  assert.equal(saved.accounts.length,4)
  assert.equal(saved.accounts[2].materials[0].materialId,saved.accounts[3].materials[0].materialId)
  assert.equal(db.video.read({start:date,end:date}),undefined)
  assert.deepEqual(db.video.read(range),saved)
  db.close()
  db=await LocalStore.open(dir,videoShops)
  assert.deepEqual(db.video.read(range),saved)
  const variant=videoBatch(range)
  variant.collectedAt='2026-09-02T02:00:00.000Z'
  const [first,second]=variant.accounts
  assert.throws(()=>db.video.save({...variant,accounts:[first,{...second,accountId:'999'},...variant.accounts.slice(2)]},range),/账户/)
  assert.deepEqual(db.video.read(range),saved)
  for (const patch of [
    {source:'trade_shop_trade_overview'}, {start:date}, {collectedAt:'2026-05-31T01:00:00Z'},
    {accounts:variant.accounts.slice(0,-1)},
    {accounts:[first,{...second,accountId:first.accountId},...variant.accounts.slice(2)]},
    {accounts:[{...first,shop:second.shop},...variant.accounts.slice(1)]},
    {accounts:[{...first,materials:[...first.materials,first.materials[0]]},...variant.accounts.slice(1)]},
    {accounts:[{...first,materials:[...first.materials].reverse()},...variant.accounts.slice(1)]},
    {accounts:[{...first,materials:[{...first.materials[0],spendFen:0}]},...variant.accounts.slice(1)]},
    {accounts:[{...first,materials:[first.materials[0],first.materials[0]]},...variant.accounts.slice(1)]},
    ...[undefined,null,[...first.liveMaterials,first.liveMaterials[0]],[...first.liveMaterials].reverse(),
      [first.liveMaterials[0],first.liveMaterials[0]],[{...first.liveMaterials[0],spendFen:0}]]
      .map(liveMaterials=>({accounts:[{...first,liveMaterials},...variant.accounts.slice(1)]})),
  ]) assert.throws(()=>db.video.save({...variant,...patch},range))
  assert.throws(()=>db.video.save({...variant,collectedAt:'2026-06-30T12:00:00Z'},range),/较新/)
  assert.deepEqual(db.video.list(),{batches:[saved],unreadable:[]})
  assert.deepEqual((await db.operations.summary()).batches,[])
  db.close()
  db=await LocalStore.open(dir,videoShops.map(s=>({...s,compassId:'9'+s.compassId})))
  assert.equal(db.video.read(range),undefined)
  db.close()
  const raw=new DatabaseSync(join(dir,'pushcenter.sqlite'))
  raw.exec("UPDATE video_reports SET payload='{}'")
  raw.close()
  db=await LocalStore.open(dir,videoShops)
  assert.deepEqual(db.video.list(),{batches:[],unreadable:[range.start+'_'+range.end]})
  assert.equal(db.video.read(range),undefined)
})

test('旧商品卡归档可查看但不可用于双榜任务，重采失败、错户不覆盖，成功后整期替换',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-legacy-'))
  const db=await LocalStore.open(dir,videoShops)
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const old=legacyVideoBatch(range)
  const raw=new DatabaseSync(join(dir,'pushcenter.sqlite'))
  try {
    raw.prepare('INSERT INTO video_reports(profile,start,end,captured,payload) VALUES(?,?,?,?,?)')
      .run(JSON.stringify(db.video.targets),range.start,range.end,Date.parse(old.collectedAt),JSON.stringify(old))
  } finally {raw.close()}
  assert.deepEqual(db.video.list(),{batches:[old],unreadable:[]})
  assert.equal(db.video.read(range),undefined)
  assert.throws(()=>db.video.save(old,range),/推直播间|双榜/)
  const fresh=videoBatch(range)
  const incomplete=structuredClone(fresh)
  Reflect.deleteProperty(incomplete.accounts[1],'liveMaterials')
  assert.throws(()=>db.video.save(incomplete,range),/榜单/)
  const wrong=structuredClone(fresh)
  wrong.accounts[0].accountId='999'
  assert.throws(()=>db.video.save(wrong,range),/账户/)
  assert.deepEqual(db.video.list().batches,[old])
  db.video.save(fresh,range)
  assert.deepEqual(db.video.read(range),fresh)
  assert.deepEqual(db.video.list().batches,[fresh])
})

test('视频采集与主播的千川页面互斥，失败、取消或退出均不覆盖已有整批结果',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-job-'))
  const wait=async(signal:AbortSignal)=>{
    signal.throwIfAborted()
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    signal.throwIfAborted()
  }
  let calls=0
  const events:string[]=[]
  const data=videoBatch(range)
  const config:LocalConfig={appDir:dir,appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    onAutomation:kind=>events.push(kind),
    adapters:{shop:invalid,download:invalid,host:{settings:invalid,importConnection:invalid,configure:invalid,
      collect:async(_job,_pending,signal)=>wait(signal)},video:async(r,signal,progress)=>{
        assert.deepEqual(r,range)
        progress('正在按账户采集',1)
        if(++calls===1) return data
        if(calls===2) return {...data,accounts:data.accounts.slice(1)}
        if(calls===4) {
          await wait(signal).catch(()=>{})
          throw Object.assign(new Error('未能确认千川已切回入口账户。'),{code:'QIANCHUAN_RESTORE_FAILED'})
        }
        await wait(signal)
      }}}
  const service=await createLocalService(config)
  t.after(async()=>{await service.close(); await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const call=(name:string,input:unknown=null)=>service.actions.get('video:'+name)!(input) as Promise<VideoJob>
  const start=()=>call('collect',{date,period:'month'})
  async function finished() {
    for(let i=0;i<50;i++) {
      const job=await call('status')
      if(!['running','stopping','saving'].includes(job.state)) return job
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    throw new Error('任务未结束')
  }
  assert.ok(service.actions.has('video:collect'))
  await assert.rejects(call('collect',{date,period:'year'}),/日期|周期/)
  await start()
  assert.equal((await finished()).state,'done')
  assert.deepEqual(events,['video'])
  await start()
  assert.equal((await finished()).state,'failed')
  const busy=await start()
  assert.equal(busy.total,4)
  await assert.rejects(start(),/采集/)
  await assert.rejects(service.actions.get('roi:collect')!(range),/视频|千川/)
  await assert.rejects(service.actions.get('roi:sync')!({range}),/采集|千川/)
  assert.throws(()=>service.reserveUpdate(),/采集/)
  await assert.rejects(call('stop','wrong'),/变化/)
  await call('stop',busy.id)
  assert.equal((await finished()).state,'stopped')
  await call('stop',(await start()).id)
  assert.match((await finished()).message,/切回/)
  assert.deepEqual(await call('list'),{batches:[data],unreadable:[]})
  await service.actions.get('roi:collect')!(range)
  await assert.rejects(start(),/主播|千川/)
  await service.close()
  const reopened=await createLocalService(config)
  try {
    await reopened.actions.get('video:collect')!({date,period:'month'})
  } finally {await reopened.close()}
  const db=await LocalStore.open(join(dir,'PushCenter'))
  try {assert.deepEqual(db.video.read(range),data)} finally {db.close()}
})
