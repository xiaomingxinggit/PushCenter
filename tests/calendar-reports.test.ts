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
import { addDays, calendarDays, periodRange, periods, titles, type Period, type Range } from '../src/center/common.ts'
import { shopNames } from '../src/modules/operations/model.ts'
import { reportTitles } from '../src/center/attachments.ts'
import { videoBatch } from './video-fixture.ts'

const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
const group={name:'示例日报群',organization:'测试公司',members:7,confidential:false}
const invalid=async()=>{throw new Error('不能使用真实服务')}
const pddBatch=(range:Range)=>({...range,source:'pdd-overview-v1' as const,collectedAt:addDays(range.end,1)+'T01:00:00.000Z',
  shops:[{shop:'测试店',trade:[{label:'支付金额',value:'1,032.25'}],afterSale:[{label:'退款率',value:'3.4%'}]}]})

test('拼多多日报仅比较同店前一自然日，手动原稿与定时渲染一致，周月不取前日',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-previous-'))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts')
  const {pddDocument}=await server.ssrLoadModule('/src/modules/pdd/PddMessage.tsx')
  const date='2026-05-31'
  function trade(range:Range,refund:string) {
    const batch=pddBatch(range)
    batch.shops[0].trade=[
      {label:'成交金额',value:'1000'},{label:'成交订单数',value:'10'},{label:'客单价',value:'100'},
      {label:'退款金额',value:refund},{label:'退款单数',value:'1'},
    ]
    batch.shops[0].afterSale=[{label:'成功退款率',value:'3.4%'}]
    return batch
  }
  const previous=trade(periodRange(addDays(date,-1),'day'),'50')
  const batch=trade(periodRange(date,'day'),'100')
  const source={kind:'pdd',date,period:'day',batch,shops:['测试店']}
  assert.throws(()=>renderDaily({...source,previous:batch}),/周期/)
  assert.throws(()=>renderDaily({...source,previous:{...previous,shops:[{...previous.shops[0],shop:'其他店'}]}}),/店铺/)
  const report=renderDaily({...source,previous})
  const original=pddDocument(batch,'day',previous).html
  assert.equal(parsePreview(report,()=>original).images[0].html,original)
  assert.match(original,/10\.00%/)
  assert.match(original,/↑\s*5\.00\s*个百分点/)
  const without=renderDaily(source).images[0].html
  assert.equal(without,pddDocument(batch,'day').html)
  assert.doesNotMatch(without,/5\.00\s*个百分点/)
  assert.throws(()=>parsePreview(report,()=>without),/归档/)
  for (const period of ['week','month'] as const) {
    const batch=trade(periodRange(date,period),'100')
    assert.equal(renderDaily({...source,period,batch,previous}).images[0].html,pddDocument(batch,period).html)
  }
})

test('拼多多日周月报仅使用本期本店的交易和售后归档，预览、导出和定时共用原稿',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-preview-'))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts')
  const {pddDocument}=await server.ssrLoadModule('/src/modules/pdd/PddMessage.tsx')
  const date='2026-05-31'
  for (const period of periods) {
    const range=periodRange(date,period)
    const batch=pddBatch(range)
    const source={kind:'pdd',date,period,batch,shops:['测试店']}
    const report=renderDaily(source)
    const {html}=pddDocument(batch,period)
    assert.equal(report.name,'拼多多'+titles[period]+'_'+range.start+'.html')
    assert.throws(()=>renderDaily({...source,shops:['其他店']}))
    assert.throws(()=>renderDaily({...source,batch:{...batch,start:'2026-04-01'}}))
    assert.throws(()=>parsePreview(report),/归档/)
    assert.throws(()=>parsePreview({...report,layout:'desktop'},()=>html),/版式/)
    const original=()=>html
    const capture=async (source:string)=>{assert.equal(source,html);return Buffer.from('模拟图片')}
    const image=await renderPreviewPicture(report,capture,(r,p,k)=>{
      assert.deepEqual([r,p,k],[range,period,'pdd'])
      return html
    })
    assert.equal(image.filename,'拼多多-'+titles[period]+'.png')
    assert.deepEqual(await savePictures(dir,join(dir,'schedule'),report,capture,original),[image.filename])
    for (const wrong of [html.replace('测试店','其他店'),html.replace('3.4%','4.2%'),html.replace('1,032.25','0.00'),
      html.replace('data-group="trade"','data-group="afterSale"'),html.replace('pdd-overview-v1','other')]) {
      const changed={...report,images:[{kind:'pdd',html:wrong}],bytes:Buffer.from(wrong)}
      assert.throws(()=>parsePreview(changed,original),/报告/)
    }
  }
})

test('拼多多定时独立于抖店配置，同群同日手动防重，缺售后时不提交',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-daily-'))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts').finally(()=>server.close())
  let now=Date.parse('2026-06-01T09:30:00+08:00')
  const submitted:string[]=[]
  const service=await createLocalService({
    appDir:process.cwd(),appData:dir,local:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,renderDaily,
    capture:async ()=>Buffer.from('模拟图片'),
    adapters:{now:()=>now,contact:invalid,shop:invalid,download:invalid,pddShops:['测试店'],
      group:async (_exe,_group,file)=>{if(file) submitted.push(file.filename)},
      pdd:async range=>{
        const batch=pddBatch(range)
        if (range.end!=='2026-05-31') batch.shops[0].afterSale=[]
        return batch
      }},
  })
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  await service.actions.get('center:save-group')!(group)
  const save=service.actions.get('center:save-daily-task')!
  const task={id:'',name:'经营日报',revision:0,time:'10:05',enabled:true,period:'day',groups:[group],contacts:[]}
  await assert.rejects(save({...task,kind:'douyin'}),/三店/)
  await save({...task,kind:'pdd'})
  now=Date.parse('2026-06-01T10:05:00+08:00')
  await service.daily!.tick()
  assert.deepEqual(submitted,['拼多多-日报.png'])
  const date='2026-05-31'
  const report=renderDaily({kind:'pdd',date,batch:pddBatch(periodRange(date,'day')),shops:['测试店']})
  const duplicate=await service.actions.get('center:send-dingtalk')!({...report,
    batchId:randomUUID(),contacts:[],groups:[group],formats:['pdd']}) as {submitted:number;error:string}
  assert.equal(duplicate.submitted,0)
  assert.match(duplicate.error,/重复/)
  now+=86400000
  await service.daily!.tick()
  assert.equal(service.daily!.view()[0].last?.phase,'failed')
  assert.deepEqual(submitted,['拼多多-日报.png'])
})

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

test('抖音三期全店首列比较上月同期，周月报按日展开并以汇总收尾，导出校验每店日期',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-douyin-columns-'))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts')
  const {douyinDocument}=await server.ssrLoadModule('/src/modules/operations/DouyinMessage.tsx')
  const {douyinReport}=await server.ssrLoadModule('/src/modules/operations/model.ts')
  const date='2026-05-31'
  const batches=calendarDays({start:'2026-04-01',end:date}).map(day=>({
    start:day,end:day,collectedAt:'2026-06-01T05:00:00Z',source:'trade_shop_trade_overview',
    shops:shopNames.map(shop=>({shop,indicators,estimatedCommission:1,current:{...values,income_amt:day<'2026-05'?31:60},
      previous:values,segments:segments(values)})),
  }))
  for (const period of periods) {
    const range=periodRange(date,period)
    const days=calendarDays(range)
    const goal={month:'2026-05',gsv:100,roi:50}
    const preview=renderDaily({kind:'douyin',date,period,batches,goal})
    const html:string=preview.images[0].html
    const report=douyinReport(batches,range,period)
    const manual=douyinDocument(report,period,goal)
    assert.equal(manual.html,html)
    assert.match(manual.text,/本月累计[\s\S]*1,860\.00[\s\S]*↑100\.00%/)
    assert.doesNotMatch(html+manual.text,/\u00b7|NaN|undefined|Infinity/)
    assert.ok(html.indexOf('class="goalSection"')<html.indexOf('class="overview"'))
    assert.match(html,/<header class="edition-head"><img [^>]*src="data:image\/jpeg;base64,[^>]*><h1>/)
    assert.doesNotMatch(html,/<th[^>]*>完成率<\/th>/)
    assert.match(html,/月度目标[\s\S]*时间进度[\s\S]*93\.00%[\s\S]*class="verdict">−49\.50<\/span>[\s\S]*<table/)
    // 三店累计 93，单店累计 31。累计 ROI 均为 0.50，与目标 50.00 相差 −49.50。
    const cards=html.split('data-trend-shop=').slice(1)
    assert.equal(html.match(/data-progress="time"/g)?.length,1)
    for(const card of cards) assert.match(card.split('</section>')[0],/data-progress="gsv"[\s\S]*31\.00%[\s\S]*data-progress="roi" data-state="low"[\s\S]*class="verdict">−49\.50<\/span>/)
    assert.match(manual.text,/三店合计[\s\S]*93\.00%[\s\S]*ROI\n综合营销ROI=[\s\S]*累计 0\.50  −49\.50/)
    if(period==='week'){
      assert.match(html,/上周汇总<small>05\/18 – 05\/24<\/small><\/th><th[^>]+><div class="col-pair"><span>本周汇总/)
      assert.match(html,/data-column="previous" data-value="gmv"[^>]*><span class="amount">420\.00<\/span><\/td><td data-column="total"/)
      assert.match(manual.text,/上周汇总[\s\S]*成交金额 420\.00/)
      const invalid=html.replace('data-column="previous"','data-column="total"')
      assert.throws(()=>parsePreview({...preview,images:[{kind:'douyin',html:invalid}],bytes:Buffer.from(invalid)}),/报告内容/)
    }
    assert.match(douyinDocument(report,period,{...goal,month:'2026-04'}).html,/未设置/)
    const variants=[manual,...period==='month'?[douyinDocument(report,period,goal,'month')]:[]]
    for(const draft of variants){
      const markup=draft.html
      assert.equal(markup.match(/data-progress="time"/g)?.length,1)
      for(const metric of ['gsv','roi'])assert.equal(markup.split('data-progress="'+metric+'"').length,5)
      assert.equal(markup.split('data-trend-shop=').length,4)
      assert.equal(markup.split('data-channel-shop=').length,4)
      assert.equal(markup.split('data-segment=').length,136)
      for(const day of days)assert.equal(markup.split('data-column="'+day+'"').length,19)
      assert.equal(markup.split('data-column="total"').length,period==='day'?1:19)
      assert.equal(markup.split('data-column="previous"').length,period==='week'?19:1)
      if(period!=='day'){
        assert.match(markup,/data-column="total" data-value="gmv"[^>]*>[\s\S]*?(420|1,860)\.00/)
        assert.doesNotMatch(markup,/<td data-column="\d{4}-[^<]+>(?:(?!<\/td>)[\s\S])*?%<\/small>/)
      }
      assert.deepEqual(parsePreview({...preview,images:draft.images,bytes:Buffer.from(markup)}).range,range)
    }
    assert.deepEqual(parsePreview(preview).range,range)
    const wrong=html.replace('data-column="'+date+'"','data-column="2026-05-02"')
    assert.throws(()=>parsePreview({...preview,bytes:new TextEncoder().encode(wrong),images:[{kind:'douyin',html:wrong}]}),/报告内容/)
  }
  const partial={start:'2026-05-25',end:'2026-05-27'}
  const week=(rows:typeof batches)=>douyinDocument(douyinReport(rows,partial,'week'),'week')
  const partialWeek=week(batches)
  assert.match(partialWeek.html,/上周同期<small>05\/18 – 05\/20<\/small>/)
  assert.match(partialWeek.html,/data-column="previous" data-value="gmv"[^>]*><span class="amount">180\.00<\/span><\/td>/)
  const missing=week(batches.filter(row=>row.start!=='2026-05-19'))
  assert.equal(missing.html.match(/data-column="previous"[^>]*>—<\/td>/g)?.length,18)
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
  assert.equal(parsePreview(report).layout,'desktop')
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
  assert.ok(seen.length>=4 && seen.every(mode=>mode==='desktop'))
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
  const videoRequests:string[]=[],pddRequests:string[]=[]
  const config:LocalConfig={
    appDir:dir,appData:dir,temp:dir,native:'',scheduleDir:dir,openFolder:invalid,renderDaily,
    capture:async (html,layout)=>{
      assert.equal(layout,html.includes('id="douyin-page"')?'desktop':undefined)
      if (html.includes('id="douyin-page"')) {
        assert.equal(html.split('data-channel-shop=').length,4)
        assert.equal(html.split('data-segment=').length,136)
        if(html.includes('data-period="month"'))assert.match(html,/data-layout="split"/)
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
      pddShops:['测试店'],
      pdd:async range=>{
        pddRequests.push(range.start+'_'+range.end)
        return pddBatch(range)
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
  assert.equal(pddRequests.length,30)
  for (const {settings} of service.daily!.view()) service.daily!.remove(settings)
  add('week')
  add('month')
  add('day')
  await service.close()
  service=await createLocalService(config)
  sent.length=reports.length=requests.length=hours.length=videoRequests.length=pddRequests.length=0
  await run('2026-06-01')
  assert.deepEqual(hours,['2026-05-31_2026-05-31'])
  assert.deepEqual(requests.sort(),['2026-05-01_2026-05-31','2026-05-25_2026-05-31','2026-05-31_2026-05-31'])
  assert.deepEqual(videoRequests.sort(),['2026-05-01_2026-05-31','2026-05-25_2026-05-31','2026-05-31_2026-05-31'])
  assert.deepEqual(pddRequests.sort(),['2026-05-01_2026-05-31','2026-05-25_2026-05-31','2026-05-31_2026-05-31'])
  assert.equal(new Set(sent).size,15)
  for(const title of Object.values(reportTitles)) {
    assert.ok(reports.includes(title+'日报 2026-05-31'))
    assert.ok(reports.includes(title+'周报 2026-05-25 至 2026-05-31'))
    assert.ok(reports.includes(title+'月报 2026-05-01 至 2026-05-31'))
  }
  await service.daily!.tick()
  assert.equal(sent.length,15)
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
    assert.equal(sent.length,15)
  } finally {release()}
})
