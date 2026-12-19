import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { shopNames } from '../src/modules/operations/model.ts'
import { prepareAttachment, parseDelivery, savePictures, sendPictures, sendStudioGroup, studioGroupKey } from '../electron/main/delivery.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import * as ding from '../electron/main/dingtalk.ts'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'

const blank = '<!DOCTYPE html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"/><title>日报 2026-06-16</title></head><body><article id="op-page"></article><article id="host-page"></article></body></html>'
const stores = shopNames.map(shop=>'<section class="op-store"><h2>'+shop+'</h2></section>').join('') +
  ['refundRate','adRate','totalRate'].map(key=>'<tr class="op-rate" data-metric="'+key+'"><td>15.00%</td><td>15.00%</td><td>15.00%</td></tr>').join('')
const valid = blank.replace('<article id="op-page"></article>', '<main class="pc-edition"><header class="edition-head"><h1>日报</h1><span>2026.06.16</span></header><input id="show-ops"/><input id="show-hosts"/><article id="op-page" data-source="trade_shop_trade_overview">'+stores+'</article>')
  .replace('<article id="host-page"></article>', '<article id="host-page"><section class="pc-section pc-people"><table><tbody><tr><th><div class="pc-person">示例</div></th></tr></tbody></table></section></article></main>')
const bytes = new TextEncoder().encode(valid)
const studio = valid.slice(0, valid.indexOf('<body>')).replace('<title>日报','<title>主播业绩日报') + '<body><article class="pc-report"><h1>主播业绩日报</h1><div class="pc-ratio">3.81</div><div class="pc-bars"></div>' + valid.split('<article id="host-page">')[1].replace('</main>','')
const shop = valid.slice(0, valid.indexOf('<input')).replace('<title>日报','<title>抖店运营日报').replace('<h1>日报','<h1>抖店运营日报') + valid.slice(valid.indexOf('<article id="op-page"'),valid.indexOf('<article id="host-page"')) + '</main></body></html>'
const images = [{kind:'studio' as const, html:studio},{kind:'shop' as const,html:shop}]
const groupTime='<time dateTime="2026-06-16">2026.06.16<span>周二</span></time>'
const groupHtml=studio.replace('</h1>','</h1>'+groupTime)
const groupTarget={name:'直播测试群',organization:'测试公司',members:12}
const groupRequest=(html=groupHtml)=>({kind:'studio',period:'day',date:'2026-06-16',name:'主播业绩日报_2026-06-16.html',
  bytes:Buffer.from(html),images:[{kind:'studio',html}],group:groupTarget})
const input = { kind:'bundle' as const, images, format:'html' as const, date:'2026-06-16', period:'day' as const, name: '日报.html', bytes, contact: { nickname: '小李', realName: '李测试', role: '运营主管' } }

test('组合报告和抖店图片中出现旧首页模板时拒绝推送',()=>{
  const old=(html:string)=>html.replace(' data-source="trade_shop_trade_overview"','')
  assert.throws(()=>parseDelivery({...input,bytes:Buffer.from(old(valid))}),/成交概览/)
  assert.throws(()=>parseDelivery({...input,images:images.map(i=>({...i,html:old(i.html)}))}),/成交概览/)
  assert.throws(()=>parseDelivery({...input,kind:'shop',name:'抖店运营日报_2026-06-16.html',
    bytes:Buffer.from(old(shop)),images:[{kind:'shop',html:old(shop)}]}),/成交概览/)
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
  const before=await call('daily-task')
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
  assert.deepEqual(await call('daily-task'),before)
  assert.deepEqual(await readdir(join(dir,'PushCenter','reports')),[])
})

test('钉钉附件限定为当前双页 HTML，检验收件人字段和文件名', () => {
  assert.deepEqual(parseDelivery(input),input)
  for (const value of [blank, valid.replace('2026-06-16','2026-06-15'), valid.replace(shopNames[0],shopNames[1]), valid.replace('pc-person','missing'), valid.replace('adRate','totalRate')]) {
    assert.throws(()=>parseDelivery({...input,bytes:new TextEncoder().encode(value)}))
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
    assert.equal(name,'日报.html')
    assert.deepEqual(await readFile(join(root,id,name)),Buffer.from(bytes))
  }
  await prepareAttachment(root,input,run)
  const first=await readdir(root)
  assert.equal(first.length,1)
  await assert.rejects(prepareAttachment(root,input,async()=>{throw new Error('未找到')}),/未找到/)
  assert.deepEqual(await readdir(root),first)
})
test('独立模板各自可用，组合只接受同期两份独立原稿，不能把标签页当图片来源', () => {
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
  const names=await savePictures(dir,'elsewhere',input,capture)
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

test('周报和月报按周期生成两个独立文件名，第二张失败时回滚第一张', async t => {
  const dir = await mkdtemp(join(tmpdir(),'push-cycle-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  for (const [period,title,interval] of [
    ['week','周报','2026-06-15 至 2026-06-21'], ['month','月报','2026-06-01 至 2026-06-30'],
  ] as const) {
    const update = (doc: string) => doc.replaceAll('日报',title).replaceAll('2026-06-16',interval)
      .replaceAll('2026.06.16', interval.replaceAll('-','.'))
    const file = { ...input, period, name:title + '.html', bytes: new TextEncoder().encode(update(valid)),
      images:images.map(img=>({...img,html:update(img.html)})) }
    const names = ['直播间-' + title + '.png','抖店-' + title + '.png']
    await assert.rejects(savePictures(dir, 'elsewhere', file, async html => {
      if (html.includes('抖店运营')) throw new Error('渲染中断')
      return Buffer.from(html)
    }), /渲染中断/)
    assert.ok(!(await readdir(dir)).includes(names[0]))
    assert.deepEqual(await savePictures(dir,'elsewhere',file,async html => Buffer.from(html)), names)
  }
})

test('多人推送先核对完整名单和图片，逐人逐张提交，失败后停止且清理副本', async t => {
  const root=await mkdtemp(join(tmpdir(),'pc-send-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const contacts=[{...input.contact,department:'公司-运营组'}, {nickname:'小张',realName:'张测试',role:'运营主管',department:'公司-项目组'}]
  const request={...input,batchId:'6a6f1416-b484-4b55-9bd8-8b3cf165a799', contacts, formats:['studio','shop']}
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
  assert.deepEqual(await sendPictures(root,request,handlers),{submitted:4})
  assert.deepEqual(captures,[studio,shop])
  assert.deepEqual(started,[request.batchId])
  assert.deepEqual(sent,['小李直播间-日报.png','小李抖店-日报.png','小张直播间-日报.png','小张抖店-日报.png'])
  assert.deepEqual(await readdir(root),[])
  sent.length=0
  fail=2
  assert.deepEqual(await sendPictures(root,request,handlers),{submitted:1,error:'请核对会话'})
  assert.deepEqual(sent,['小李直播间-日报.png','小李抖店-日报.png'])
  assert.deepEqual(await readdir(root),[])
  sent.length=0
  await assert.rejects(sendPictures(root,request,{...handlers,capture:async html=>{
    if(html===shop)throw new Error('生成失败')
    return Buffer.from(html)
  }}),/生成失败/)
  assert.deepEqual(sent,[])
  assert.deepEqual(await readdir(root),[])
})
