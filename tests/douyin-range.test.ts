import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { parsePreview, renderPreviewPicture } from '../electron/main/delivery.ts'
import { OperationsArchive } from '../electron/main/operations-archive.ts'
import { OperationJobs } from '../electron/main/operations-jobs.ts'
import { douyinRange, rangeFor, type Range } from '../src/center/common.ts'
import { douyinReport, shopNames, tradeSource } from '../src/modules/operations/model.ts'

test('仅抖音手动周月报可选进行中的周期，结束日固定为北京时间昨天',()=>{
  const today='2026-12-24'
  assert.deepEqual(douyinRange('2026-12-21','week',today),{start:'2026-12-21',end:'2026-12-23'})
  assert.deepEqual(douyinRange(today,'month',today),{start:'2026-12-01',end:'2026-12-23'})
  assert.deepEqual(douyinRange('2026-12-27','month','2026-12-28'),{start:'2026-12-01',end:'2026-12-27'})
  assert.deepEqual(rangeFor(today,'month',today),{start:'2026-11-01',end:'2026-11-30'})
  assert.deepEqual(douyinRange('2026-12-01','day',today),{start:'2026-12-01',end:'2026-12-01'})
  assert.equal(douyinRange(today,'day',today),null)
  assert.equal(douyinRange('2026-12-25','week',today),null)
  assert.equal(douyinRange('2026-11-31','month',today),null)
})

test('抖音过去的周月及新周期第一天仍取完整周期，含跨年与闰月',()=>{
  assert.deepEqual(douyinRange('2026-12-18','week','2026-12-28'),{start:'2026-12-14',end:'2026-12-20'})
  assert.deepEqual(douyinRange('2026-11-17','month','2026-12-28'),{start:'2026-11-01',end:'2026-11-30'})
  assert.deepEqual(douyinRange('2027-01-04','week','2027-01-04'),{start:'2026-12-28',end:'2027-01-03'})
  assert.deepEqual(douyinRange('2024-03-01','month','2024-03-01'),{start:'2024-02-01',end:'2024-02-29'})
})

test('周一同时是月初时，次日抖音周月报仅补采这一天，复用归档并按选定模板导图',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-douyin-range-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  const {douyinDocument}=await server.ssrLoadModule('/src/modules/operations/DouyinMessage.tsx').finally(()=>server.close())
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-06-01T16:05:00Z')})
  const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
  const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
  const requests:Range[]=[]
  const archive=new OperationsArchive(dir)
  const jobs=new OperationJobs(archive,async range=>{
    requests.push(range)
    return {...range,source:tradeSource,collectedAt:new Date().toISOString(),
      shops:shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)}))}
  })
  const date='2026-06-01',range={start:date,end:date}
  for (const period of ['week','month'] as const) {
    const job=jobs.start({date,period,source:'douyin'})
    assert.deepEqual(job.range,range)
    await jobs.settled()
    assert.equal(jobs.view().state,'done')
    assert.deepEqual(requests,[range])
    const draft=douyinDocument(douyinReport((await archive.summary()).batches,range),period)
    const preview={kind:'douyin',date,period,name:draft.filename,bytes:Buffer.from(draft.html),images:draft.images}
    assert.deepEqual(parsePreview(preview).range,range)
    const picture=await renderPreviewPicture(preview,async html=>Buffer.from(html))
    assert.equal(picture.filename,period==='week'?'抖音数据-周报.png':'抖音数据-月报.png')
    assert.throws(()=>parsePreview({...preview,date:'2026-05-31'}),/周期/)
  }
})
