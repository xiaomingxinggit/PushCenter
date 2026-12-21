import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { DingTalkStatus } from '../src/center/dingtalk-status.ts'
import { shopNames } from '../src/modules/operations/model.ts'
import { prepareAttachment, parseDelivery, savePictures, sendPictures, sendStudioGroup, studioGroupKey, registeredGroups, reportGroupKey } from '../electron/main/delivery.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import * as ding from '../electron/main/dingtalk.ts'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'

const blank = '<!DOCTYPE html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"/><title>日报 2026-06-16</title></head><body><article id="op-page"></article><article id="host-page"></article></body></html>'
const stores = shopNames.map(shop=>'<section class="op-store"><h2>'+shop+'</h2></section>').join('') +
  ['refundRate','adRate','totalRate'].map(key=>'<tr class="op-rate" data-metric="'+key+'"><td>15.00%</td><td>15.00%</td><td>15.00%</td></tr>').join('')
const valid = blank.replace('<article id="op-page"></article>', '<main class="pc-edition"><header class="edition-head"><h1>日报</h1><span>2026.06.16</span></header><input id="show-ops"/><input id="show-hosts"/><article id="op-page" data-source="trade_shop_trade_overview">'+stores+'</article>')
  .replace('<article id="host-page"></article>', '<article id="host-page"><section class="pc-section pc-people"><table><tbody><tr><th><div class="pc-person">示例</div></th></tr></tbody></table></section></article></main>')
const studio = valid.slice(0, valid.indexOf('<body>')).replace('<title>日报','<title>主播业绩日报') + '<body><article class="pc-report"><h1>主播业绩日报</h1><div class="pc-ratio">3.81</div><div class="pc-bars"></div>' + valid.split('<article id="host-page">')[1].replace('</main>','')
const shop = valid.slice(0, valid.indexOf('<input')).replace('<title>日报','<title>抖店运营日报').replace('<h1>日报','<h1>抖店运营日报') + valid.slice(valid.indexOf('<article id="op-page"'),valid.indexOf('<article id="host-page"')) + '</main></body></html>'
const images = [{kind:'studio' as const, html:studio},{kind:'shop' as const,html:shop}]
const groupTime='<time dateTime="2026-06-16">2026.06.16<span>周二</span></time>'
const groupHtml=studio.replace('</h1>','</h1>'+groupTime)
const groupTarget={name:'直播测试群',organization:'测试公司',members:12}
const groupRequest=(html=groupHtml)=>({kind:'studio',period:'day',date:'2026-06-16',name:'主播业绩日报_2026-06-16.html',
  bytes:Buffer.from(html),images:[{kind:'studio',html}],group:groupTarget})
const bytes = new TextEncoder().encode(shop)
const input = { kind:'shop' as const, images:[images[1]], format:'html' as const, date:'2026-06-16', period:'day' as const, name: '抖店运营日报_2026-06-16.html', bytes, contact: { nickname: '小李', realName: '李测试', role: '运营主管' } }

test('停止仅作用于当前批次，完成正在确认的一项后不再启动下一项，保留防重和匿名计时',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-dispatch-stop-'))
  const invalid=async()=>{throw new Error('不应调用其他任务')}
  const contact={...input.contact,department:'示例公司-运营'}
  const second={...contact,nickname:'小周',realName:'周测试'}
  let started!:()=>void,resume!:()=>void
  const ready=new Promise<void>(resolve=>{started=resolve})
  const pending=new Promise<void>(resolve=>{resume=resolve})
  let calls=0,notify=0,fail=false
  const service=await createLocalService({appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',
    capture:async()=>Buffer.from('模拟图片'),openFolder:invalid,onAutomation:()=>{notify++},
    adapters:{download:invalid,contact:async()=>{
      calls++
      if (fail) throw ding.deliveryError('send-picture',1,['SUBMITTING'])
      started()
      await pending
    }}})
  t.after(async()=>{resume();await service.close();await rm(dir,{recursive:true,force:true,maxRetries:4})})
  const call=(name:string,raw:unknown=null)=>service.actions.get('center:'+name)!(raw)
  const status=()=>call('dingtalk-status') as Promise<DingTalkStatus>
  for(const person of [contact,second]) await call('save-contact',person)
  const packet={...input,contacts:[contact,second],formats:['shop'],batchId:randomUUID()}
  assert.equal(await status(),null)
  await assert.rejects(call('send-dingtalk',{...packet,contacts:[contact,contact]}))
  assert.equal(await status(),null)
  const run=call('send-dingtalk',packet)
  await ready
  const active=await status()
  assert.deepEqual([active.source,active.id,active.state,active.current,active.total,active.submitted],
    ['manual',packet.batchId,'running',1,2,0])
  assert.doesNotMatch(JSON.stringify(active),/小李|李测试|示例公司|运营主管|日报/)
  await assert.rejects(call('send-dingtalk',packet),/其他任务/)
  assert.equal(await call('stop-dingtalk',randomUUID()),false)
  assert.equal(await call('stop-dingtalk',active.id),true)
  assert.equal((await status()).state,'stopping')
  resume()
  assert.deepEqual(await run,{submitted:1,error:'已停止本批次，剩余图片未发送。',stopped:true})
  const stopped=await status()
  assert.deepEqual([stopped.state,stopped.submitted,calls,notify],['stopped',1,1,1])
  assert.equal(Object.values(stopped.timings).reduce((sum,n)=>sum+n,0),stopped.elapsedMs)
  assert.deepEqual(await status(),stopped)
  assert.equal(await call('stop-dingtalk',active.id),false)
  await assert.rejects(call('send-dingtalk',packet),/重复/)
  assert.deepEqual(await status(),stopped)
  fail=true
  await call('send-dingtalk',{...packet,batchId:randomUUID()})
  assert.deepEqual([(await status()).state,calls],['uncertain',2])
  fail=false
  assert.deepEqual(await call('send-dingtalk',{...packet,batchId:randomUUID()}),{submitted:2})
  assert.deepEqual([(await status()).state,calls,notify],['completed',4,3])
  assert.deepEqual(await readdir(join(dir,'PushCenter','reports')),[])
})

test('附件生成并通过校验后才通知钉钉自动化，窗口通知失败不影响定位复制',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-locate-notify-'))
  const invalid=async()=>{throw Error('不应调取其他组件')}
  const order:string[]=[]
  const service=await createLocalService({
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,capture:invalid,
    onAutomation:async kind=>{order.push(kind);throw Error('窗口已关闭')},
    adapters:{download:invalid,contact:async (_exe,_id,_name,_contact,mode)=>{order.push(mode!)}},
  })
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:4})})
  const prepare=service.actions.get('center:prepare-dingtalk')!
  await assert.rejects(prepare({...input,contact:{}}),/昵称/)
  await assert.rejects(prepare({...input,format:'shop'}),/其他组件/)
  assert.deepEqual(order,[])
  await prepare(input)
  assert.deepEqual(order,['dingtalk','contact'])
})

test('拒绝旧组合报告以及旧首页抖店图片',()=>{
  const old=shop.replace(' data-source="trade_shop_trade_overview"','')
  assert.throws(()=>parseDelivery({...input,kind:'bundle',name:'日报.html',bytes:Buffer.from(valid),images}))
  assert.throws(()=>parseDelivery({...input,bytes:Buffer.from(old),images:[{kind:'shop',html:old}]}),/成交概览/)
})

test('跨周一零点提交周报时，群防重键始终使用预览时核实的周期',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-group-week-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-06-28T23:59:59+08:00')})
  const html=shop.replaceAll('日报','周报').replace('2026-06-16','2026-06-15 至 2026-06-21')
    .replace('2026.06.16','2026.06.15 至 2026.06.21')
  const packet={...input,period:'week',date:'2026-06-25',name:'抖店运营周报_2026-06-15.html',
    bytes:Buffer.from(html),images:[{kind:'shop',html}],contacts:[],groups:[groupTarget],formats:['shop'],
    batchId:'4f5aab86-0093-4afb-b396-8181b09b6b6e'}
  let key=''
  const sent=await sendPictures(dir,packet,{contacts:[],groups:[groupTarget],begin:()=>{},submit:async()=>{},
    capture:async()=>{t.mock.timers.tick(2000);return Buffer.from('模拟图片')},
    submitGroup:async(_id,_file,group,date,kind,period)=>{key=reportGroupKey(date,group,kind,period)}})
  assert.equal(sent.submitted,1,sent.error)
  assert.equal(key,reportGroupKey('2026-06-21',groupTarget,'shop','week'))
})

test('群推送防重统一企业名括号，兼容不同宽度的旧记录',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-group-key-'))
  const db=await LocalStore.open(dir)
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true,maxRetries:4})})
  const key=(organization:string)=>studioGroupKey(input.date,{...groupTarget,organization})
  assert.equal(key('测试（上海）'),key('测试(上海)'))
  db.beginDispatch('studio-group:2026-06-16:测试（上海）:直播测试群')
  assert.ok(db.dispatchStarted(key('测试(上海)')))
  assert.equal(db.dispatchStarted(key('测试(杭州)')),null)
})

test('群推送拒绝正文日期缺失、重复或与所选日期不符的日报',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-group-date-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  for (const html of [studio,groupHtml.replace(groupTime,groupTime+groupTime),
    groupHtml.replace('2026.06.16','2026.06.15'),groupHtml.replace('dateTime="2026-06-16"','dateTime="2026-06-15"')]) {
    await assert.rejects(sendStudioGroup(dir,groupRequest(html),groupTarget,
      async()=>Buffer.from('测试图片'),async()=>{}),/日期/)
  }
})

test('只有确认核对中止才能再次手动发起，超时及可能提交一律保留防重记录',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-group-blocked-'))
  const invalid=async()=>{throw Error('不得采集或单聊')}
  let failure=new Error('核对中止')
  const service=await createLocalService({appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,
    native:'',openFolder:invalid,capture:async()=>Buffer.from('测试图片'),
    adapters:{download:invalid,group:async (_exe,_target,file)=>{if(file)throw failure}}})
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:4})})
  const call=(name:string,raw:unknown)=>service.actions.get('center:'+name)!(raw)
  await call('save-studio-group',groupTarget)
  const blocked=['STUDIO_GROUP_BLOCKED','ERROR 输入框有草稿']
  failure=ding.deliveryError('send-studio-group',1,blocked)
  await assert.rejects(call('send-studio-group',groupRequest()),/草稿/)
  assert.deepEqual(await call('studio-group-status',input.date),{group:groupTarget,started:null})
  for (const lines of [['SUBMITTING',...blocked],['STUDIO_GROUP_VERIFIED',...blocked],['ERROR 未知']]) {
    assert.ok(!(ding.deliveryError('send-studio-group',1,lines) instanceof ding.StudioGroupBlocked))
  }
  failure=ding.deliveryError('send-studio-group',null,blocked)
  await assert.rejects(call('send-studio-group',groupRequest()))
  await assert.rejects(call('send-studio-group',groupRequest()),/重复/)
})

test('主播日报群任务只允许已核验的群和单张独立日报，重启不重复提交，不改变停用的计划', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-group-'))
  const group={name:'直播测试群',organization:'测试公司',members:12}
  const request=groupRequest()
  const invalid=async()=>{throw new Error('不应使用单聊或采集')}
  const log:string[]=[]
  const config:LocalConfig={
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,
    renderDaily:()=>{throw Error('不应启动原计划')},capture:async html=>{assert.equal(html,groupHtml);return Buffer.from('仅主播日报')},
    adapters:{now:Date.now,download:invalid,contact:invalid,group:async (_exe,target,file)=>{
      if (target.name!==group.name) throw new Error('群名不符')
      assert.deepEqual(target,group)
      if (!file) {log.push('核验');return}
      const folder=join(dir,'PushCenter','reports',file.id)
      assert.deepEqual(await readdir(folder),['直播间-日报.png'])
      assert.equal(await readFile(join(folder,file.filename),'utf8'),'仅主播日报')
      log.push('提交')
    }},
  }
  let service=await createLocalService(config)
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:4})})
  const call=(name:string,raw:unknown=null)=>service.actions.get('center:'+name)!(raw)
  const before=await call('daily-tasks')
  await assert.rejects(call('send-studio-group',request),/群/)
  for (const data of [{...group,members:0},{...group,organization:'公司\n其他人'},{...group,name:'其他群'}]) {
    await assert.rejects(call('save-studio-group',data))
  }
  assert.equal(await call('studio-group'),null)
  assert.deepEqual(await call('save-studio-group',group),group)
  await service.close()
  service=await createLocalService(config)
  assert.deepEqual(await call('studio-group'),group)
  assert.deepEqual(await call('studio-group-status',input.date),{group,started:null})
  await assert.rejects(call('studio-group-status','2026-02-30'),/日期/)
  const warning=groupHtml.replace('<body>','<body><p class="pc-warning">有重叠班次</p>')
  for(const data of [{...input,group},{...request,group:{...group,members:13}},
    {...request,group:{...group,organization:'其他公司'}},{...request,images:[images[1]]},
    {...request,bytes:Buffer.from(warning),images:[{kind:'studio',html:warning}]},
    {...request,contacts:[input.contact]},{...request,period:'month'}]){
    await assert.rejects(call('send-studio-group',data))
  }
  assert.deepEqual(log,['核验'])
  assert.deepEqual(await call('send-studio-group',request),{submitted:1})
  await service.close()
  service=await createLocalService(config)
  await assert.rejects(call('send-studio-group',request),/重复/)
  const saved=await call('studio-group-status',input.date) as {started:number}
  assert.ok(saved.started>0)
  assert.deepEqual(await call('studio-group-status','2026-06-17'),{group,started:null})
  assert.deepEqual(log,['核验','提交'])
  assert.deepEqual(await call('daily-tasks'),before)
  assert.deepEqual(await readdir(join(dir,'PushCenter','reports')),[])
})

test('钉钉附件限定为当前单份 HTML，检验收件人字段和文件名', () => {
  assert.deepEqual(parseDelivery(input),input)
  for (const value of [blank, shop.replace('2026-06-16','2026-06-15'), shop.replace(shopNames[0],shopNames[1]), shop.replace('adRate','totalRate')]) {
    assert.throws(()=>parseDelivery({...input,bytes:new TextEncoder().encode(value),images:[{kind:'shop',html:value}]}))
  }
  assert.throws(()=>parseDelivery({...input,period:'week'}))
  for (const name of ['../../日报.html','日报.exe','排班表.xlsx','周报.html']) {
    assert.throws(()=>parseDelivery({...input,name}))
  }
  for(const content of ['<script></script>', '<form>', '<a href="https://example.org">', '<svg onload="alert(1)">']){
    assert.throws(()=>parseDelivery({...input,bytes:new TextEncoder().encode(new TextDecoder().decode(bytes).replace('<body>','<body>'+content))}))
  }
  for (const value of ['', '张三\n其他人', ' 张三', '../../', 3]) {
    assert.throws(()=>parseDelivery({...input,contact:{...input.contact,realName:value}}))
  }
})

test('定位前单独暂存预览原件，核对联系人失败时清理，不覆盖前一份', async t => {
  const root = await mkdtemp(join(tmpdir(),'dispatch-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const run = async (id: string, name: string, contact: typeof input.contact) => {
    assert.match(id,/^[0-9a-f]{32}$/)
    assert.deepEqual(contact,input.contact)
    assert.equal(name,input.name)
    assert.deepEqual(await readFile(join(root,id,name)),Buffer.from(bytes))
  }
  await prepareAttachment(root,input,run)
  const first=await readdir(root)
  assert.equal(first.length,1)
  await assert.rejects(prepareAttachment(root,input,async()=>{throw new Error('未找到')}),/未找到/)
  assert.deepEqual(await readdir(root),first)
})
test('单份模板需与原稿一致，拒绝混合报告', () => {
  for (const {kind,html} of images) {
    const name = (kind === 'shop' ? '抖店运营日报' : '主播业绩日报')+'_2026-06-16.html'
    const file = {...input,kind,format:kind,bytes:new TextEncoder().encode(html),name,images:[{kind,html}]}
    assert.equal(parseDelivery(file).format,kind)
    assert.throws(()=>parseDelivery({...file,format:kind==='shop'?'studio':'shop'}))
  }
  assert.throws(()=>parseDelivery({...input,images:[images[0]]}))
  assert.throws(()=>parseDelivery({...input,images:[images[0],{kind:'shop',html:valid}]}))
  assert.throws(()=>parseDelivery({...input,images:[{kind:'studio',html:studio.replace('2026-06-16','2026-06-14')},images[1]]}))
})

test('两张图分文件导出，遇到同名文件保留原件，单次钉钉只准备选中的一张',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'two-pages-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const capture=async (html:string)=>{
    assert.ok(html===studio || html===shop)
    return Buffer.from(html===studio?'studio':'shop')
  }
  const names=[...await savePictures(dir,'elsewhere',groupRequest(studio),capture),...await savePictures(dir,'elsewhere',input,capture)]
  assert.deepEqual(names,['直播间-日报.png','抖店-日报.png'])
  assert.equal(await readFile(join(dir,names[0]),'utf8'),'studio')
  assert.equal(await readFile(join(dir,names[1]),'utf8'),'shop')
  await assert.rejects(savePictures(dir,dir,input,capture),/排班/)
  await assert.rejects(savePictures(dir,'elsewhere',input,capture),/同名/)
  await prepareAttachment(dir,{...input,format:'shop'},async(id,name)=>{
    assert.equal(name,'抖店-日报.png')
    assert.deepEqual(await readdir(join(dir,id)),[name])
    assert.equal(await readFile(join(dir,id,name),'utf8'),'shop')
  },capture)
})

test('周报和月报按周期生成独立文件名，渲染失败时不留下文件', async t => {
  const dir = await mkdtemp(join(tmpdir(),'push-cycle-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  for (const [period,title,interval] of [
    ['week','周报','2026-06-15 至 2026-06-21'], ['month','月报','2026-06-01 至 2026-06-30'],
  ] as const) {
    const update = (doc: string) => doc.replaceAll('日报',title).replaceAll('2026-06-16',interval)
      .replaceAll('2026.06.16', interval.replaceAll('-','.'))
    const file = { ...input, period, name:'抖店运营' + title + '_' + interval.slice(0,10) + '.html',
      bytes: new TextEncoder().encode(update(shop)), images:[{kind:'shop',html:update(shop)}] }
    const names = ['抖店-' + title + '.png']
    await assert.rejects(savePictures(dir, 'elsewhere', file, async () => { throw new Error('渲染中断') }), /渲染中断/)
    assert.ok(!(await readdir(dir)).includes(names[0]))
    assert.deepEqual(await savePictures(dir,'elsewhere',file,async html => Buffer.from(html)), names)
  }
})

test('多人推送先核对完整名单和图片，逐人逐张提交，失败后停止且清理副本', async t => {
  const root=await mkdtemp(join(tmpdir(),'pc-send-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const contacts=[{...input.contact,department:'公司-运营组'}, {nickname:'小张',realName:'张测试',role:'运营主管',department:'公司-项目组'}]
  const request={...input,batchId:'6a6f1416-b484-4b55-9bd8-8b3cf165a799', contacts, formats:['shop']}
  const sent:string[]=[],started:string[]=[],captures:string[]=[]
  let fail=0
  const handlers={
    contacts, begin:(id:string)=>{started.push(id)},
    capture:async (html:string)=>{ captures.push(html);return Buffer.from(html) },
    submit:async (id:string,name:string,person:typeof input.contact)=>{
      assert.equal(await readFile(join(root,id,name),'utf8'), name.startsWith('直播间')?studio:shop)
      sent.push(person.nickname+name)
      if(fail===sent.length)throw new Error('请核对会话')
    },
  }
  for(const patch of [{contacts:[]},{contacts:[contacts[0],contacts[0]]},{contacts:[input.contact]},
      {contacts:[contacts[1],{...contacts[0],department:'其他公司'}]},{formats:[]},{formats:['html']},
      {formats:['shop','shop']},{formats:['shop','studio']},{batchId:'x'},{bytes:new Uint8Array()}]){
    await assert.rejects(sendPictures(root,{...request,...patch},handlers))
  }
  await assert.rejects(sendPictures(root,{...request,contacts:[input.contact]},{...handlers,contacts:[input.contact]}),/部门/)
  assert.deepEqual([sent,started,captures],[[],[],[]])
  assert.deepEqual(await sendPictures(root,request,handlers),{submitted:2})
  assert.deepEqual(captures,[shop])
  assert.deepEqual(started,[request.batchId])
  assert.deepEqual(sent,['小李抖店-日报.png','小张抖店-日报.png'])
  assert.deepEqual(await readdir(root),[])
  sent.length=0
  fail=2
  assert.deepEqual(await sendPictures(root,request,handlers),{submitted:1,error:'请核对会话'})
  assert.deepEqual(sent,['小李抖店-日报.png','小张抖店-日报.png'])
  assert.deepEqual(await readdir(root),[])
  sent.length=0
  await assert.rejects(sendPictures(root,request,{...handlers,capture:async html=>{
    if(html===shop)throw new Error('生成失败')
    return Buffer.from(html)
  }}),/生成失败/)
  assert.deepEqual(sent,[])
  assert.deepEqual(await readdir(root),[])
})

test('分开推送日报给个人与群，群资料只接受完整已核验匹配，同一群可收两种日报',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-people-and-groups-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const person={...input.contact,department:'公司-运营组'}
  const group={name:'直播 1 组（上海）',organization:'示例公司',members:8,confidential:false}
  assert.notEqual(reportGroupKey(input.date,group,'shop'),reportGroupKey(input.date,group,'studio'))
  assert.notEqual(reportGroupKey(input.date,group,'shop'),reportGroupKey(input.date,group,'douyin'))
  assert.notEqual(reportGroupKey(input.date,group,'shop','day'),reportGroupKey(input.date,group,'shop','week'))
  assert.notEqual(reportGroupKey(input.date,group,'shop','month'),reportGroupKey(input.date,group,'shop','week'))
  assert.equal(reportGroupKey('2026-06-17',group,'shop','week'),reportGroupKey(input.date,group,'shop','week'))
  assert.equal(reportGroupKey(input.date,group,'studio'),studioGroupKey(input.date,group))
  assert.equal(studioGroupKey(input.date,group),studioGroupKey(input.date,{...group,name:'直播 1 组(上海)'}))
  assert.deepEqual(registeredGroups([group],[group]),[group])
  const sent:string[]=[]
  const packet={...input,contacts:[person],groups:[group],formats:['shop'],batchId:'6a6f1416-b484-4b55-9bd8-8b3cf165a799'}
  const handlers={contacts:[person],groups:[group],begin:()=>{},capture:async()=>Buffer.from('模拟图片'),
    submit:async()=>{sent.push('人')},
    submitGroup:async (_id:string,filename:string,target:typeof groupTarget,date:string,kind:string)=>{
      assert.deepEqual(target,group)
      assert.equal(date,input.date)
      sent.push([kind,filename].join(' '))
    }}
  for(const groups of [[{...group,confidential:true}],[{...group,members:6}],[group,group],[{...group,name:' 未知'}],
    [{...group,confidential:'false'}],[{...group,organization:'其他公司'}],null]) {
    await assert.rejects(sendPictures(dir,{...packet,groups},handlers))
  }
  await assert.rejects(sendPictures(dir,packet,{...handlers,submitGroup:undefined}))
  const warning=groupHtml.replace('<body>','<body><p class="pc-warning">警告</p>')
  const single={...packet,contacts:[],formats:['studio']}
  for(const html of [warning,studio]) {
    await assert.rejects(sendPictures(dir,{...single,...groupRequest(html)},handlers))
  }
  assert.deepEqual(sent,[])
  assert.deepEqual(await sendPictures(dir,packet,handlers),{submitted:2})
  assert.deepEqual(await sendPictures(dir,{...single,...groupRequest()},handlers),{submitted:1})
  assert.deepEqual(sent,['人','shop 抖店-日报.png','studio 直播间-日报.png'])
  assert.deepEqual(await readdir(dir),[])
})
