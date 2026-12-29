import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import type { Job } from '../src/modules/operations/runtime.ts'
import type { Collection } from '../src/modules/host-performance/runtime.ts'
import { shopNames } from '../src/modules/operations/model.ts'
import type { DailyStatus } from '../src/center/schedule.ts'
import type { DailyPreview } from '../src/modules/daily-preview.ts'
import { addDays, todayShanghai } from '../src/center/common.ts'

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
  await writeFile(join(dir,'PushCenter','profile.local.json'),JSON.stringify({version:1,shops,time:'10:55',contacts:[]}))
  const pages:string[]=[]
  const startedSources:string[]=[]
  let ready!:()=>void
  const started=new Promise<void>(resolve=>{ready=resolve})
  const service=await createLocalService({
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    onAutomation:source=>startedSources.push(source),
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
    await assert.rejects(service.actions.get('roi:collect')!(null),/采集/)
    const today=todayShanghai()
    await assert.rejects(service.actions.get('roi:collect')!({start:today,end:addDays(today,1),boundary:'calendar'}),/今天/)
    await assert.rejects(service.actions.get('operations:collect')!(null),/日期/)
    assert.deepEqual(startedSources,[])
    const host=await service.actions.get('roi:collect')!({...range,boundary:'calendar'}) as Collection
    assert.equal(host.start,range.start)
    assert.equal(host.end,range.end,'助手确认的自然日范围不包含次日')
    assert.deepEqual(startedSources,['live'])
    const shop=await service.actions.get('operations:collect')!(operations) as Job
    await started
    assert.throws(()=>service.reserveUpdate(),/采集/)
    assert.deepEqual(pages.sort(),[...shops.map(s=>s.name+'compass'),shops[1].name+'live'].sort())
    assert.doesNotMatch(host.message,/Chrome/)
    await service.actions.get('roi:stop')!(host.id)
    await service.actions.get('operations:stop')!(shop.id)
    assert.deepEqual(startedSources,['live','compass'])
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
  const sync=assert.rejects(service.actions.get('roi:sync')!({range}),/退出/)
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

test('排班只启动千川，拒绝旧关联采集，刷新可查询，第二个服务不能占用同一份归档', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pc-service-'))
  t.after(() => rm(dir, { recursive:true, force:true, maxRetries:5 }))
  const events: string[] = []
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  const config: LocalConfig = {
    appDir:dir, appData:dir, temp:dir, scheduleDir:dir, native:'', openFolder:invalid, capture:invalid,
    onAutomation:kind=>events.push(kind),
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
    const cancelUpdate=session.reserveUpdate()
    await assert.rejects(call('operations:collect',operations),/更新/)
    cancelUpdate()
    assert.equal(session.actions.has('center:daily-tasks'),false)
    assert.equal(session.actions.has('center:save-daily-task'),false)
    await assert.rejects(createLocalService(config), /已有 PushCenter/)
    await assert.rejects(call('roi:sync',{range,operations}),/分别/)
    assert.deepEqual(events,[])
    const task = call('roi:sync',{range})
    assert.throws(()=>session.reserveUpdate(),/排班/)
    assert.equal((await call('roi:status') as Collection).syncing,true)
    assert.equal((await call('operations:status') as Job).state,'idle')
    assert.equal(await call('roi:progress'),'正在下载排班表')
    await assert.rejects(call('roi:sync'),/等待/)
    await assert.rejects(call('operations:collect',operations),/排班/)
    await assert.rejects(call('center:prepare-dingtalk'),/钉钉/)
    await assert.rejects(call('center:send-dingtalk'),/钉钉/)
    assert.deepEqual(events,['live','sync'])
    release()
    await task
    assert.equal((await call('roi:status') as Collection).state,'running')
    const job = await call('operations:status') as Job
    assert.equal(job.state,'idle')
    assert.deepEqual(events,['live','sync','host'])
  } finally { release(); await session.close() }
  const next = await createLocalService(config)
  try {
    const state = await next.actions.get('roi:status')!(null) as Collection
    assert.equal(state.state,'paused')
    assert.equal((await next.actions.get('operations:status')!(null) as Job).state,'idle')
    events.length=0
    await assert.rejects(next.actions.get('roi:resume')!('过期编号'),/变化/)
    assert.deepEqual(events,[])
    await next.actions.get('roi:sync')!(null)
    assert.deepEqual(events,['roster','sync'])
    await next.actions.get('roi:resume')!(state.id)
    assert.equal(events[2],'live')
    assert.equal(events.filter(event=>event==='live').length,1)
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
    await call('center:save-daily-task',{id:'',kind:'shop',name:'运营',enabled:true,revision:0,time:'10:55',contacts:[person],groups:[]})
    t.mock.timers.enable({apis:['setTimeout']})
    now=Date.parse('2026-12-18T11:04:59+08:00')
    const task=session.daily!.tick()
    await waiting
    now+=1000
    t.mock.timers.tick(1000)
    await task
    assert.equal(session.daily!.view()[0].last?.phase,'missed')
    assert.equal(session.daily!.view()[0].last?.submitted,0)
    assert.equal((await call('roi:status') as Collection).state,'idle')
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

test('无店铺配置时可以在本机识别和核验群，不存截图、不发送，未核验的群不入库',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-targets-'))
  const group={name:'运营测试群',organization:'测试公司',members:12,confidential:false}
  const actions:string[]=[]
  const service=await createLocalService({
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'模拟原生助手',openFolder:invalid,capture:invalid,
    onAutomation:kind=>{actions.push(kind);throw new Error('窗口已关闭')},
    adapters:{download:invalid,contact:invalid,recognize:async (exe,bytes)=>{
      assert.equal(exe,'模拟原生助手')
      assert.deepEqual(bytes,new Uint8Array([1,2,3]))
      actions.push('识别')
      return ['运营测试群','测试公司']
    },group:async (_exe,target,file)=>{
      assert.equal(file,undefined)
      actions.push('核验'+target.members)
      if (target.members!==12) throw new Error('群人数不符')
    }},
  })
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const call=(key:string,input:unknown=null)=>service.actions.get('center:'+key)!(input)
  assert.deepEqual(await call('recognize-screenshot',new Uint8Array([1,2,3])),['运营测试群','测试公司'])
  assert.deepEqual(await call('groups'),[])
  await assert.rejects(call('save-group',{...group,members:-1}),/人数/)
  assert.deepEqual(actions,['识别'])
  await assert.rejects(call('save-group',{...group,members:15}),/人数/)
  assert.deepEqual(await call('groups'),[])
  assert.deepEqual(await call('save-group',group),[group])
  assert.deepEqual(await call('recipient-tasks',group),[])
  const verifying=call('save-group',group)
  await assert.rejects(call('delete-recipient',group),/钉钉正在/)
  assert.deepEqual(await verifying,[group])
  assert.deepEqual(await call('delete-recipient',group),{contacts:[],groups:[]})
  assert.deepEqual(await call('groups'),[])
  assert.deepEqual(actions,['识别','dingtalk','核验15','dingtalk','核验12','dingtalk','核验12'])
})

test('重启后店铺配置缺失，已启用的抖店计划不能使用默认示例店铺采集',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-missing-profile-'))
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  let now=Date.parse('2026-06-03T10:40:00+08:00')
  let opened=false
  const adapters={now:()=>now,download:invalid,contact:invalid,group:invalid,
    shop:async()=>{opened=true;throw new Error('不应访问示例店铺')}}
  const config={appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    renderDaily:()=>{throw new Error('不应生成任何报告')}}
  let service=await createLocalService({...config,adapters:{...adapters,
    host:{settings:invalid,configure:invalid,importConnection:invalid,collect:invalid}}})
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  await service.actions.get('center:save-contact')!(person)
  await service.actions.get('center:save-daily-task')!({id:'',name:'运营',kind:'shop',enabled:true,revision:0,
    time:'10:55',contacts:[person],groups:[]})
  await service.close()
  service=await createLocalService({...config,adapters})
  now+=15*60_000
  await service.daily!.tick()
  assert.equal(opened,false)
  assert.equal(service.daily!.view()[0].last?.phase,'failed')
  assert.match(service.daily!.view()[0].last!.message,/配置/)
})

test('单模板定时采集和渲染走真实日报，混合目标逐一提交，两种日报独立防重并与手动入口共享',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-distinct-sources-'))
  let service:Awaited<ReturnType<typeof createLocalService>>
  t.after(async()=>{await service?.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {createServer}=await import('vite')
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false},
    optimizeDeps:{noDiscovery:true}})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts').finally(()=>server.close())
  const studio={date,kind:'studio',shifts:[{store:shopNames[0],person:'示例主播',date,role:'主播',startMinute:540,endMinute:600}],
    hours:[{store:shopNames[0],date,hour:9,cost:20,gmv:100,collectedAt:'2026-06-03T01:00:00Z'}]}
  assert.equal(renderDaily(studio).kind,'studio')
  assert.throws(()=>renderDaily({...studio,kind:'bundle'}))
  assert.throws(()=>renderDaily({...studio,hours:[{...studio.hours[0],date:'2026-06-01'}]}))
  assert.throws(()=>renderDaily({...studio,shifts:[{...studio.shifts[0],endMinute:660}]}))
  const week={...studio,date:'2026-06-07',period:'week'}
  assert.throws(()=>renderDaily(week),/2026-06-01.*排班/)
  const restDays=['2026-06-01','2026-06-03','2026-06-04','2026-06-05','2026-06-06','2026-06-07']
  assert.equal(renderDaily({...week,restDays}).period,'week')
  const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
  const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  const group={name:'测试群',organization:'测试公司',members:12,confidential:false}
  const calls:string[]=[], files:string[]=[]
  const previews:DailyPreview[]=[]
  let now=Date.parse('2026-06-03T10:40:00+08:00')
  const submit=async (id:string,filename:string,who:string)=>{
    const content=await readFile(join(dir,'PushCenter','reports',id,filename),'utf8')
    assert.equal(content,filename==='抖店-日报.png' ? '抖店运营日报' : '主播业绩日报')
    files.push(who+filename)
  }
  const config:LocalConfig={
    appDir:dir,appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,
    onAutomation:kind=>calls.push(kind),
    renderDaily:input=>{
      const report=renderDaily(input)
      previews.push(report)
      return report
    },
    capture:async html=>Buffer.from(html.match(/<h1>(.*?)<\/h1>/)![1]),
    adapters:{
      now:()=>now,
      contact:async (_exe,id,filename,target,mode)=>{
        assert.equal(mode,'send-picture')
        await submit(id,filename,target.nickname)
      },
      group:async (_exe,target,file)=>{
        if (file) await submit(file.id,file.filename,target.name)
      },
      download:async()=>{
        calls.push('排班')
        return {shifts:[{store:shopNames[0],date,person:'测试主播',role:'主播',startMinute:540,endMinute:600,
          time:'09:00-10:00',sheet:'排班',cell:'A1',group:'一',original:'测试主播'}],
          bytes:new Uint8Array(3),downloadedAt:new Date().toISOString(),sameContent:true}
      },
      host:{settings:invalid,configure:invalid,importConnection:invalid,
        collect:async ({startDate,endDate},pending,_signal,_report,save)=>{
          calls.push('千川')
          for (const shop of pending) await save({shop,collectedAt:new Date().toISOString(),
            data:{startDate,endDate,rows:[{date,time:'09:00:00',cost:20,gmv:100}]}})
        }},
      shop:async current=>{
        calls.push('抖店')
        return {...current,source:'trade_shop_trade_overview',collectedAt:new Date().toISOString(),
          shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)}))}
      },
    },
  }
  service=await createLocalService(config)
  const call=(name:string,raw:unknown=null)=>service.actions.get('center:'+name)!(raw)
  await call('save-contact',person)
  await call('save-group',group)
  assert.deepEqual(calls,['dingtalk'])
  calls.length=0
  assert.deepEqual(await call('daily-tasks'),[])
  const plan={id:'',name:'运营',kind:'shop',enabled:true,revision:0,time:'10:55',contacts:[person],groups:[group]}
  const shop=await call('save-daily-task',plan) as DailyStatus
  await call('save-daily-task',{...plan,name:'主播',kind:'studio',time:'11:05',contacts:[]})
  now+=15*60_000
  await service.daily!.tick()
  const [status]=await call('daily-tasks') as DailyStatus[]
  assert.equal(status.last?.phase,'submitted',status.last?.message)
  const dispatch=await call('dingtalk-status') as import('../src/center/dingtalk-status.ts').DingTalkStatus
  assert.deepEqual([dispatch.source,dispatch.state,dispatch.submitted,dispatch.total],['scheduled','completed',2,2])
  assert.deepEqual(calls,['compass','抖店','dingtalk'])
  assert.deepEqual(files,['小林抖店-日报.png','测试群抖店-日报.png'])
  now+=10*60_000
  await service.daily!.tick()
  const [,host]=await call('daily-tasks') as DailyStatus[]
  assert.equal(host.last?.phase,'submitted',host.last?.message)
  assert.deepEqual(calls,['compass','抖店','dingtalk','live','排班','千川','dingtalk'])
  assert.deepEqual(files,['小林抖店-日报.png','测试群抖店-日报.png','测试群直播间-日报.png'])
  assert.deepEqual(previews.map(p=>p.name),['抖店运营日报_2026-06-02.html','主播业绩日报_2026-06-02.html'])
  await call('delete-daily-task',shop.settings)
  await service.close()
  service=await createLocalService(config)
  calls.length=0
  assert.deepEqual((await call('daily-tasks') as DailyStatus[]).map(s=>s.settings.kind),['studio'])
  for (const p of previews) {
    const result=await call('send-dingtalk',{...p,contacts:[],groups:[group],formats:[p.kind],batchId:randomUUID()}) as {submitted:number;error?:string}
    assert.equal(result.submitted,0)
    assert.match(result.error!,/重复/)
  }
  assert.equal(files.length,3)
  assert.deepEqual(calls,[])
})
