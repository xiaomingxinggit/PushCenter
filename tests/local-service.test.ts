import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import type { Job } from '../src/modules/operations/runtime.ts'
import type { Collection } from '../src/modules/host-performance/runtime.ts'

const date = '2026-06-02'
const range = { start:date, end:date }
const operations = { date, period:'day' }
const invalid = async () => { throw new Error('不应访问本机组件') }

test('桌面采集只连接指定店铺的内置页面，禁用旧扩展接口，不调用系统浏览器',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-inapp-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const shops=['示例官方旗舰店','示例鞋类旗舰店','示例女鞋旗舰店'].map((name,i)=>({
    name,label:name,liveName:name,compassId:String(150+i),
  }))
  await mkdir(join(dir,'PushCenter'))
  await writeFile(join(dir,'PushCenter','profile.local.json'),JSON.stringify({version:1,shops,time:'08:55',contacts:[]}))
  const pages:string[]=[]
  let ready!:()=>void
  const started=new Promise<void>(resolve=>{ready=resolve})
  const service=await createLocalService({
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    createBrowser:rows=>{
      assert.deepEqual(rows,shops)
      return {open:async (shop,source,signal)=>{
        pages.push(shop+source)
        if (pages.length===4) ready()
        await untilStopped(signal)
        throw new Error('已停止')
      }}
    },
  })
  try {
    for (const method of ['connection','configure','import-connection']) assert.equal(service.actions.has('roi:'+method),false)
    const host=await service.actions.get('roi:collect')!(range) as Collection
    const shop=await service.actions.get('operations:collect')!(operations) as Job
    await started
    assert.deepEqual(pages.sort(),[...shops.map(s=>s.name+'compass'),shops[1].name+'live'].sort())
    assert.doesNotMatch(host.message,/Chrome/)
    await service.actions.get('roi:stop')!(host.id)
    await service.actions.get('operations:stop')!(shop.id)
  } finally { await service.close() }
})
async function untilStopped(signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise(resolve => signal.addEventListener('abort', resolve, { once:true }))
  signal.throwIfAborted()
}

test('完全退出要等手动同步的钉钉助手结束，期间不释放数据锁或启动新采集',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-sync-close-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  let done!:()=>void
  const wait=new Promise<void>(resolve=>{done=resolve})
  const config:LocalConfig={
    appDir:dir,appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    adapters:{host:{settings:invalid,configure:invalid,importConnection:invalid,collect:invalid},shop:invalid,
      download:async()=>{
        await wait
        return {shifts:[],bytes:new Uint8Array(),downloadedAt:new Date().toISOString(),sameContent:true}
      }},
  }
  const service=await createLocalService(config)
  const sync=assert.rejects(service.actions.get('roi:sync')!({range,operations}),/退出/)
  let closed=false
  const closing=service.close().then(()=>{closed=true})
  try {
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(closed,false)
    await assert.rejects(createLocalService(config),/已有 PushCenter/)
  } finally {done();await Promise.all([sync,closing])}
  const reopened=await createLocalService(config)
  await reopened.close()
})

test('本机组合采集在排班成功后启动两项任务，刷新可查询，第二个服务不能占用同一份归档', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pc-service-'))
  t.after(() => rm(dir, { recursive:true, force:true, maxRetries:5 }))
  const events: string[] = []
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  const config: LocalConfig = {
    appDir:dir, appData:dir, temp:dir, scheduleDir:dir, native:'', openFolder:invalid, capture:invalid,
    adapters: {
      download: async (_native, _dir, report) => {
        events.push('sync')
        report('正在下载排班表')
        await gate
        return { shifts:[], bytes:new Uint8Array(3), downloadedAt:new Date().toISOString(), sameContent:true }
      },
      host: {
        settings:invalid, configure:invalid, importConnection:invalid,
        collect: async (_range, _pending, signal) => { events.push('host'); await untilStopped(signal) },
      },
      shop: async (_range,signal) => { events.push('shop'); await untilStopped(signal) },
    },
  }
  const session = await createLocalService(config)
  const call = (key:string, arg:unknown=null) => session.actions.get(key)!(arg)
  try {
    assert.equal(session.daily,undefined)
    assert.equal(session.actions.has('center:daily-task'),false)
    assert.equal(session.actions.has('center:save-daily-task'),false)
    await assert.rejects(createLocalService(config), /已有 PushCenter/)
    await assert.rejects(call('roi:sync',{range,operations:{...operations,date:'2026-06-01'}}),/日期/)
    assert.deepEqual(events,[])
    const task = call('roi:sync',{range,operations})
    assert.equal((await call('roi:status') as Collection).syncing,true)
    assert.equal((await call('operations:status') as Job).state,'preparing')
    assert.equal(await call('roi:progress'),'正在下载排班表')
    await assert.rejects(call('roi:sync'),/等待/)
    await assert.rejects(call('operations:collect',operations),/排班/)
    await assert.rejects(call('center:prepare-dingtalk'),/钉钉/)
    await assert.rejects(call('center:send-dingtalk'),/钉钉/)
    assert.deepEqual(events,['sync'])
    release()
    await task
    assert.equal((await call('roi:status') as Collection).state,'running')
    const job = await call('operations:status') as Job
    assert.equal(job.state,'running')
    assert.deepEqual(events.slice(1).sort(),['host','shop'])
    await call('operations:stop',job.id)
  } finally { release(); await session.close() }
  const next = await createLocalService(config)
  try {
    const state = await next.actions.get('roi:status')!(null) as Collection
    assert.equal(state.state,'paused')
    assert.equal((await next.actions.get('operations:status')!(null) as Job).state,'idle')
  } finally { await next.close() }
})

test('定时发送过期只结束发送计划，仍能继续人工验证，手动停止仍有效',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-verify-'))
  let now=Date.parse('2026-12-18T08:30:00+08:00')
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部-事业部C'}
  let ready!:()=>void
  const waiting=new Promise<void>(done=>{ready=done})
  const session=await createLocalService({
    appDir:dir, appData:dir, temp:dir, scheduleDir:dir, native:'', openFolder:invalid, capture:invalid,
    renderDaily:()=>{throw new Error('不能生成过期推送')},
    adapters:{
      now:()=>now,
      download:async()=>({shifts:[],bytes:new Uint8Array(3),downloadedAt:new Date().toISOString(),sameContent:true}),
      host:{ settings:invalid, configure:invalid, importConnection:invalid,
        collect:async (_range,_pending,signal)=>{await untilStopped(signal)} },
      shop:async (_range,signal,progress)=>{
        progress('等待人工验证',1,['示例女鞋旗舰店'])
        ready()
        await untilStopped(signal)
      },
    },
  })
  const call=(key:string,arg:unknown=null)=>session.actions.get(key)!(arg)
  try {
    await call('center:save-contact',person)
    await call('center:save-daily-task',{enabled:true,revision:0,time:'08:55',contacts:[person]})
    t.mock.timers.enable({apis:['setTimeout']})
    now=Date.parse('2026-12-18T09:04:59+08:00')
    const task=session.daily!.tick()
    await waiting
    now+=1000
    t.mock.timers.tick(1000)
    await task
    assert.equal(session.daily!.view().last?.phase,'missed')
    assert.equal(session.daily!.view().last?.submitted,0)
    const job=await call('operations:status') as Job
    assert.equal(job.state,'running')
    assert.equal(job.message,'等待人工验证')
    await call('operations:stop',job.id)
  } finally {
    t.mock.timers.reset()
    await session.close()
    await rm(dir,{recursive:true,force:true,maxRetries:5})
  }
})
