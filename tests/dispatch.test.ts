import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { shopNames } from '../src/modules/operations/model.ts'
import { prepareAttachment, parseDelivery, savePictures, sendPictures } from '../electron/main/delivery.ts'

const blank = '<!DOCTYPE html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"/><title>日报 2026-06-16</title></head><body><article id="op-page"></article><article id="host-page"></article></body></html>'
const stores = shopNames.map(shop=>'<section class="op-store"><h2>'+shop+'</h2></section>').join('') +
  ['refundRate','adRate','totalRate'].map(key=>'<tr class="op-rate" data-metric="'+key+'"><td>15.00%</td><td>15.00%</td><td>15.00%</td></tr>').join('')
const valid = blank.replace('<article id="op-page"></article>', '<main class="pc-edition"><header class="edition-head"><h1>日报</h1><span>2026.06.16</span></header><input id="show-ops"/><input id="show-hosts"/><article id="op-page">'+stores+'</article>')
  .replace('<article id="host-page"></article>', '<article id="host-page"><section class="pc-section pc-people"><table><tbody><tr><th><div class="pc-person">示例</div></th></tr></tbody></table></section></article></main>')
const bytes = new TextEncoder().encode(valid)
const studio = valid.slice(0, valid.indexOf('<body>')).replace('<title>日报','<title>主播业绩日报') + '<body><article class="pc-report"><h1>主播业绩日报</h1><div class="pc-ratio">3.81</div><div class="pc-bars"></div>' + valid.split('<article id="host-page">')[1].replace('</main>','')
const shop = valid.slice(0, valid.indexOf('<input')).replace('<title>日报','<title>抖店运营日报').replace('<h1>日报','<h1>抖店运营日报') + valid.slice(valid.indexOf('<article id="op-page"'),valid.indexOf('<article id="host-page"')) + '</main></body></html>'
const images = [{kind:'studio' as const, html:studio},{kind:'shop' as const,html:shop}]
const input = { kind:'bundle' as const, images, format:'html' as const, date:'2026-06-16', period:'day' as const, name: '日报.html', bytes, contact: { nickname: '小李', realName: '李测试', role: '运营主管' } }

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
