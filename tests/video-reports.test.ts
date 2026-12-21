import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'vite'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import { parsePreview } from '../electron/main/delivery.ts'
import { periodRange, periods, titles } from '../src/center/common.ts'
import { legacyVideoBatch, videoBatch } from './video-fixture.ts'

const invalid=async()=>{throw new Error('不应调用其他数据源或真实联系人')}
const group={name:'视频测试群',organization:'示例企业',members:23,confidential:false}
const date='2026-05-31'

async function templates(dir:string) {
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  try {
    const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts')
    const {videoDocument}=await server.ssrLoadModule('/src/modules/video/VideoMessage.tsx')
    return {renderDaily,videoDocument}
  } finally {await server.close()}
}

test('视频组日周月报渲染与手动预览一致，账户各自排名且不混入成交或主播字段',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-preview-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const {renderDaily,videoDocument}=await templates(dir)
  for (const period of periods) {
    const range=periodRange(date,period)
    const batch=videoBatch(range)
    batch.accounts[2].materials=[]
    batch.accounts[1].liveMaterials=[]
    batch.accounts[0].materials[0].title='测试\u00b7视频 <新品> & 鞋'
    const report=renderDaily({kind:'video',date,period,batch})
    const preview=videoDocument(batch,period)
    const original=()=>preview.html
    const {html}=parsePreview(report,original).images[0]
    assert.equal(report.name,'视频组'+titles[period]+'_'+range.start+'.html')
    assert.equal(preview.html,html)
    assert.match(html,/推商品卡/)
    assert.match(html,/推直播间/)
    assert.match(html,/TOP\s?5/)
    assert.match(html,/测试 视频 &lt;新品&gt; &amp; 鞋/)
    assert.equal(html.match(/class="video-account"/g)?.length,4)
    assert.equal(html.match(/data-material="/g)?.length,30)
    assert.equal(html.match(/本期无消耗/g)?.length,2)
    assert.equal(html.match(/data-goal="product">/g)?.length,4)
    assert.equal(html.match(/data-goal="live">/g)?.length,4)
    assert.match(html,/1,200\.34/)
    assert.match(html,/856\.42/)
    for (const {name,materials,liveMaterials} of batch.accounts) {
      assert.ok(html.includes('<h2>'+name+'</h2>'))
      assert.ok(preview.text.includes(name))
      const account=preview.text.split('【'+name+'】')[1].split('【')[0]
      const [product,live]=account.split('推直播间 TOP5')
      assert.match(product,/推商品卡 TOP5/)
      for (const row of materials) assert.ok(product.includes(row.materialId))
      for (const row of liveMaterials) assert.ok(live.includes(row.materialId))
      assert.equal(product.includes('本期无消耗'),!materials.length)
      assert.equal(live.includes('本期无消耗'),!liveMaterials.length)
    }
    assert.ok(preview.text.includes('测试 视频 <新品> & 鞋'))
    assert.doesNotMatch(html+preview.text,/抖店运营|罗盘|直播间业绩|成交|主播|\u00b7|NaN|undefined/)
    const corrupt=(value:string)=>({...report,images:[{kind:'video',html:value}],bytes:Buffer.from(value)})
    for (const bad of [
      html.replace('qianchuan_product_live_video','trade_shop_trade_overview'),
      html.replace('856.42','8,900.34'),
      html.replace('data-goal="live">','data-goal="product">'),
      html.replace('data-material="9876543210000000000"',''),
      html.replace('data-account="801"','data-account="800"'),
      html.replace(/<section class="video-account"[\s\S]*?<\/section>/,''),
      html.replace('data-accounts="4"','data-accounts="3"')
        .replace(/<section class="video-account" data-account="803"[\s\S]*?<\/section>/,''),
      html.replace('data-account="801"','data-account="999"'),
      html.replace(batch.accounts[3].name,'其他账户'),
      html.replace('1,200.34','8,900.34'),
      html.replace(range.start.replaceAll('-','.'),'2026.01.01'),
    ]) assert.throws(()=>parsePreview(corrupt(bad),original),/内容|报告/)
    assert.throws(()=>parsePreview(report,()=>undefined),/归档|报告/)
    assert.throws(()=>renderDaily({kind:'video',date,period,batch:{...batch,accounts:batch.accounts.slice(1)}}),/账户/)
    assert.throws(()=>renderDaily({kind:'video',date,period,batch:{...batch,start:'2026-04-01'}}),/日期|周期/)
    assert.throws(()=>renderDaily({kind:'video',date,period,batch:legacyVideoBatch(range)}),/推直播间/)
    assert.throws(()=>videoDocument(legacyVideoBatch(range),period),/推直播间/)
  }
})

test('同一视频商品卡消耗 300 元、直播间消耗 500 元，两榜均从第一名开始且不合计',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-independent-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const {videoDocument}=await templates(dir)
  const batch=videoBatch(periodRange(date,'day'))
  const item={materialId:'998877',title:'同一条视频'}
  batch.accounts[0].materials=[{...item,spendFen:30000}]
  batch.accounts[0].liveMaterials=[{...item,spendFen:50000}]
  const {html,text}=videoDocument(batch,'day')
  assert.equal(html.match(/data-material="998877"/g)?.length,2)
  assert.match(text,/推商品卡 TOP5\n1\. 同一条视频  ID 998877  消耗 300\.00 元\s+推直播间 TOP5\n1\. 同一条视频  ID 998877  消耗 500\.00 元/)
  assert.doesNotMatch(html+text,/800\.00/)
})

test('素材标题中的网址和等号只作原文显示，仍拒绝作为链接或脚本提交',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-title-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const {renderDaily,videoDocument}=await templates(dir)
  const batch=videoBatch(periodRange(date,'day'))
  const title='试穿 https://example.org/?v=3 onSize=44 <a>测试</a>'
  batch.accounts[0].materials[0].title=title
  const report=renderDaily({kind:'video',date,period:'day',batch})
  const preview=videoDocument(batch,'day')
  assert.ok(preview.text.includes(title))
  const {html}=parsePreview(report,()=>preview.html).images[0]
  assert.ok(html.includes('&lt;a&gt;测试&lt;/a&gt;'))
  for(const tag of ['<a href="https://example.org">视频</a>', '<script>bad()</script>']) {
    const value=html.replace('试穿',tag)
    const corrupt={...report,images:[{kind:'video',html:value}],bytes:Buffer.from(value)}
    assert.throws(()=>parsePreview(corrupt,()=>value),/报告/)
  }
})

test('视频组定时任务查询三段完整周期，同期复用，群聊与手动共享防重，次日缺账户阻止发送',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-video-daily-'))
  const {renderDaily}=await templates(dir)
  const calls:string[]=[],sent:string[]=[],images:string[]=[]
  let now=Date.parse('2026-06-01T09:37:00+08:00')
  const service=await createLocalService({
    appData:dir,appDir:dir,temp:dir,scheduleDir:dir,native:'',openFolder:invalid,renderDaily,
    capture:async html=>{images.push(html);return Buffer.from('模拟图片')},
    adapters:{now:()=>now,shop:invalid,download:invalid,contact:invalid,
      host:{settings:invalid,configure:invalid,importConnection:invalid,collect:invalid},
      group:async (_exe,_group,file)=>{if(file) sent.push(file.filename)},
      video:async range=>{
        calls.push(range.start+'_'+range.end)
        const batch=videoBatch(range)
        if (range.end!==date) batch.accounts.pop()
        return batch
      }},
  } satisfies LocalConfig)
  t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  await service.actions.get('center:save-group')!(group)
  const daily=service.daily!
  for (const period of periods) daily.save({
    id:'',name:'视频组'+titles[period],revision:0,time:'10:05',enabled:true,kind:'video',period,groups:[group],contacts:[],
  })
  now=Date.parse('2026-06-01T10:00:00+08:00')
  for (let i=0;i<3;i++) await daily.tick()
  assert.deepEqual(calls,['2026-05-31_2026-05-31','2026-05-25_2026-05-31','2026-05-01_2026-05-31'])
  assert.equal(sent.length,0)
  for (const {last} of daily.view()) assert.equal(last?.phase,'ready',last?.message)
  assert.equal(images.length,3)
  for (const html of images) {
    assert.equal(html.match(/data-goal="product">/g)?.length,4)
    assert.equal(html.match(/data-goal="live">/g)?.length,4)
  }
  now+=5*60_000
  await daily.tick()
  assert.deepEqual(sent,['视频组-日报.png','视频组-周报.png','视频组-月报.png'])
  const preview=renderDaily({kind:'video',date,period:'week',batch:videoBatch(periodRange(date,'week'))})
  const again=await service.actions.get('center:send-dingtalk')!({...preview,
    batchId:randomUUID(),contacts:[],groups:[group],formats:['video']}) as {error?:string;submitted:number}
  assert.equal(again.submitted,0)
  assert.match(again.error??'',/重复/)
  const cached=daily.save({id:'',name:'同日报',revision:0,time:'10:20',enabled:true,kind:'video',period:'day',groups:[group],contacts:[]})
  now+=10*60_000
  await daily.tick()
  assert.equal(daily.view().find(s=>s.settings.id===cached.settings.id)?.last?.phase,'ready')
  assert.equal(calls.length,3)
  daily.remove(cached.settings)
  now=Date.parse('2026-06-02T10:05:00+08:00')
  await daily.tick()
  assert.equal(daily.view()[0].last?.phase,'failed')
  assert.match(daily.view()[0].last?.message??'',/账户/)
  assert.equal(sent.length,3)
})
