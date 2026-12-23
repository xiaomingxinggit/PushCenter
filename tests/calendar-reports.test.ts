import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { createServer } from 'vite'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import { parsePreview, prepareAttachment, renderPreviewPicture, savePictures, sendPictures, sharePreviewCapture } from '../electron/main/delivery.ts'
import { addDays, calendarDays, type Period } from '../src/center/common.ts'
import { shopNames } from '../src/modules/operations/model.ts'
import { reportTitles } from '../src/center/attachments.ts'
import { videoBatch } from './video-fixture.ts'

const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
const group={name:'示例日报群',organization:'测试公司',members:7,confidential:false}
const invalid=async()=>{throw new Error('不能使用真实服务')}

test('仅复用内容、版式相同的最后一张手动预览图，失败可重试',async()=>{
  let count=0
  const capture=sharePreviewCapture(async()=>{
    if (++count===1) throw new Error('模拟失败')
    return Buffer.from([count])
  })
  await assert.rejects(capture('甲','desktop'),/模拟失败/)
  const [a,b]=await Promise.all([capture('甲','desktop'),capture('甲','desktop')])
  assert.deepEqual(a,b)
  assert.equal((await capture('甲','desktop'))[0],2)
  assert.equal((await capture('甲','phone'))[0],3)
  assert.equal((await capture('乙','phone'))[0],4)
  assert.equal((await capture('甲','phone'))[0],5)
})

test('抖音手动导图、复制和群发沿用预览版式，缺全店载体或版式异常时拒绝投递',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-layout-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts').finally(()=>server.close())
  const date='2026-05-31'
  const batches=[{start:date,end:date,collectedAt:'2026-06-01T05:00:00Z',source:'trade_shop_trade_overview',
    shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)}))}]
  const report=renderDaily({kind:'douyin',date,batches})
  const html=report.images[0].html
  assert.equal(parsePreview(report).layout,'phone')
  assert.throws(()=>parsePreview({...report,layout:'bad'}),/版式/)
  for (const key of ['allLive','allCard','allVideo']) {
    const wrong=html.replace('data-segment="'+key+'"','data-segment="live"')
    assert.throws(()=>parsePreview({...report,bytes:new TextEncoder().encode(wrong),images:[{kind:'douyin',html:wrong}]}),/报告内容/)
  }
  const seen:string[]=[]
  const capture:LocalConfig['capture']=async(source,layout)=>{
    assert.equal(source,html)
    seen.push(layout??'phone')
    return Buffer.from('模拟图片'+seen.length)
  }
  const previewCapture=sharePreviewCapture(capture)
  const contact={nickname:'小林',realName:'林测试',role:'运营',department:'示例公司-运营组'}
  for(const layout of ['desktop','phone'] as const) {
    const folder=await mkdtemp(join(dir,'output-'))
    const preview={...report,layout}
    const copied=await renderPreviewPicture(preview,previewCapture)
    const [filename]=await savePictures(folder,'elsewhere',preview,previewCapture)
    assert.equal(copied.filename,filename)
    assert.deepEqual(copied.data,await readFile(join(folder,filename)))
    await assert.rejects(renderPreviewPicture({...preview,images:[]},previewCapture),/原始报告/)
    await prepareAttachment(folder,{...preview,contact,format:'douyin'},async()=>{},capture)
    await sendPictures(folder,{...preview,batchId:randomUUID(),contacts:[contact],groups:[group],formats:['douyin']},
      {begin:()=>{},contacts:[contact],groups:[group],capture,submit:async()=>{},submitGroup:async()=>{}})
  }
  assert.deepEqual(seen,['desktop','desktop','desktop','phone','phone','phone'])
})

test('连续日采集后周一恰逢月初，三份日周月报共用自然日数据，分周期防重且不请求当月累计',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-calendar-'))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts').finally(()=>server.close())
  const at=(day:string,time:string)=>Date.parse(day+'T'+time+':00+08:00')
  let now=at('2026-05-01','22:00')
  let pending:Promise<void>|undefined
  const requests:string[]=[],hours:string[]=[],sent:string[]=[],reports:string[]=[]
  const videoRequests:string[]=[]
  const config:LocalConfig={
    appDir:dir,appData:dir,temp:dir,native:'',scheduleDir:dir,openFolder:invalid,renderDaily,
    capture:async (html,layout)=>{
      assert.notEqual(layout,'desktop','定时任务固定生成手机长图')
      if (html.includes('id="douyin-page"')) {
        const groups=html.split('<section ').slice(1)
        assert.equal(groups.length,3)
        assert.deepEqual(groups.map(g=>g.match(/<h2>([^<]+)<\/h2>/)?.[1]),['全店','自营','合作'])
        assert.deepEqual(groups.map(g=>Array.from(g.matchAll(/data-segment="(\w+)"/g),m=>m[1])),
          [['allLive','allVideo','allCard'],['live','video','card'],['partnerLive','partnerVideo','partnerCard']])
        for (const section of groups) assert.deepEqual(Array.from(section.matchAll(/<thead><tr><th scope="col">([^<]+)/g),m=>m[1]),
          ['直播','短视频','商品卡'])
      }
      reports.push(html.match(/<title>([^<]+)<\/title>/)?.[1]??'')
      return Buffer.from('模拟测试图片')
    },
    adapters:{
      now:()=>now,contact:invalid,
      group:async(_exe,target,file)=>{assert.equal(target.name,group.name);if(file)sent.push(file.filename)},
      download:async()=>({
        shifts:calendarDays({start:'2026-05-01',end:'2026-05-31'}).map(date=>({
          date,store:shopNames[0],person:'测试主播',role:'主播' as const,startMinute:540,endMinute:600,
          original:'测试主播',sheet:'排班',cell:'A1',group:'一',time:'09:00-10:00',
        })),bytes:new Uint8Array(1),downloadedAt:new Date().toISOString(),sameContent:true,
      }),
      host:{settings:invalid,configure:invalid,importConnection:invalid,
        collect:async({startDate,endDate},pending,_signal,_progress,save)=>{
          hours.push(startDate+'_'+endDate)
          for(const shop of pending) await save({shop,collectedAt:new Date().toISOString(),
            data:{startDate,endDate,rows:[{date:startDate,time:'09:00:00',gmv:100,cost:25}]}})
        }},
      video:async range=>{
        videoRequests.push(range.start+'_'+range.end)
        return videoBatch(range)
      },
      shop:async range=>{
        requests.push(range.start+'_'+range.end)
        await pending
        return {...range,source:'trade_shop_trade_overview',collectedAt:new Date().toISOString(),
          shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,
            ...(range.start===range.end?{segments:segments(values)}:{})}))}
      },
    },
  }
  let service=await createLocalService(config)
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  await service.actions.get('center:save-group')!(group)
  function add(period:Period) {
    for(const kind of Object.keys(reportTitles)) service.daily!.save({
      id:'',revision:0,kind,period,name:kind+period,time:'10:05',enabled:true,contacts:[],groups:[group],
    })
  }
  async function run(day:string) {
    now=at(day,'10:00')
    const count=sent.length
    for (let round=0;round<5;round++) {
      await service.daily!.tick()
      if(service.daily!.view().every(t=>t.last?.phase!=='waiting')) break
    }
    for(const {last} of service.daily!.view()) assert.equal(last?.phase,'ready',last?.message)
    assert.equal(sent.length,count)
    now=at(day,'10:05')
    await service.daily!.tick()
    for(const {last} of service.daily!.view()) assert.equal(last?.phase,'submitted',last?.message)
  }
  add('day')
  for (let i=1;i<=30;i++) await run(addDays('2026-05-01',i))
  assert.equal(requests.length,30)
  assert.equal(hours.length,30)
  assert.equal(videoRequests.length,30)
  for (const {settings} of service.daily!.view()) service.daily!.remove(settings)
  add('week')
  add('month')
  add('day')
  await service.close()
  service=await createLocalService(config)
  sent.length=reports.length=requests.length=hours.length=videoRequests.length=0
  await run('2026-06-01')
  assert.deepEqual(hours,['2026-05-31_2026-05-31'])
  assert.deepEqual(requests.sort(),['2026-05-01_2026-05-31','2026-05-25_2026-05-31','2026-05-31_2026-05-31'])
  assert.deepEqual(videoRequests.sort(),['2026-05-01_2026-05-31','2026-05-25_2026-05-31','2026-05-31_2026-05-31'])
  assert.equal(new Set(sent).size,12)
  for(const title of Object.values(reportTitles)) {
    assert.ok(reports.includes(title+'日报 2026-05-31'))
    assert.ok(reports.includes(title+'周报 2026-05-25 至 2026-05-31'))
    assert.ok(reports.includes(title+'月报 2026-05-01 至 2026-05-31'))
  }
  await service.daily!.tick()
  assert.equal(sent.length,12)
  // 另一周期等待人工认证时，已有数据的计划不等待采集器。
  const plan=service.daily!.save({id:'',revision:0,kind:'douyin',period:'day',name:'第二次预览',time:'10:15',
    enabled:true,contacts:[],groups:[group]})
  let release!:()=>void
  pending=new Promise<void>(resolve=>{release=resolve})
  try {
    await service.actions.get('operations:collect')!({date:'2026-04-30',period:'month',source:'shop'})
    now=at('2026-06-01','10:10')
    await service.daily!.tick()
    assert.equal(service.daily!.view().find(task=>task.settings.id===plan.settings.id)?.last?.phase,'ready')
    assert.equal(sent.length,12)
  } finally {release()}
})
