import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { DeliveryBlocked, parsePreview, reportGroupKey, sendPictures } from '../electron/main/delivery.ts'
import { calendarDays } from '../src/center/common.ts'
import { douyinReport, shopNames, tradeSource } from '../src/modules/operations/model.ts'

const group={name:'示例群',organization:'示例公司',members:8}
const start='2026-06-01'

test('抖音群防重独立区分各截止日，保留已发完整自然周、月和日报的历史键',()=>{
  for (const [period,end] of [['week','2026-06-07'],['month','2026-06-30']] as const) {
    const key=(date:string)=>reportGroupKey(date,group,'douyin',period)
    assert.equal(key(end),'douyin-group:'+period+':'+start+':示例公司:示例群')
    assert.notEqual(key(start),key(end))
    assert.notEqual(key('2026-06-02'),key(start))
    assert.equal(key(start),reportGroupKey(start,{...group,members:9},'douyin',period))
    assert.equal(reportGroupKey(start,group,'shop',period),reportGroupKey(end,group,'shop',period))
  }
  assert.equal(reportGroupKey(start,group,'douyin'),'douyin-group:2026-06-01:示例公司:示例群')
})

test('抖音手动群推送以核验后的截止日防重，跨零点后可提交新一期和完整周期',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-douyin-dispatch-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  const {douyinDocument}=await server.ssrLoadModule('/src/modules/operations/DouyinMessage.tsx').finally(()=>server.close())
  const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
  const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
  const shops=shopNames.map(shop=>({shop,indicators,current:values,previous:values,segments:segments(values)}))
  const seen=new Set<string>()
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-06-02T23:59:59+08:00')})
  async function send(period:'week'|'month',end:string,advance=0) {
    const range={start,end}
    const days=calendarDays(range).map(date=>({start:date,end:date,shops,source:tradeSource,collectedAt:new Date().toISOString()}))
    const draft=douyinDocument(douyinReport(days,range,period),period)
    if (end===start && !advance) {
      const preview={kind:'douyin',period,date:start,name:draft.filename,bytes:Buffer.from(draft.html),images:draft.images}
      for(const layout of [undefined,'desktop','phone','wide']) assert.equal(parsePreview({...preview,layout}).layout,'desktop')
      for(const html of [
        draft.html.replace('data-days="1"','data-days="2"'),
        draft.html.replace(/data-layout="\w+" data-days=/,'data-layout="day" data-days='),
        draft.html.replace('data-month="2026-06"','data-month="2026-05"'),
        draft.html.replace('<td data-column="total"','<td data-column="month"'),
        draft.html.replace('data-column="'+start+'"','data-column="2026-06-02"'),
      ]) {
        assert.throws(()=>parsePreview({...preview,bytes:Buffer.from(html),images:[{kind:'douyin',html}]}),/报告内容/)
      }
    }
    return sendPictures(dir,{kind:'douyin',period,date:start,name:draft.filename,bytes:Buffer.from(draft.html),images:draft.images,
      batchId:randomUUID(),contacts:[],groups:[group],formats:['douyin']},{
      contacts:[],groups:[group],begin:()=>{},submit:async()=>assert.fail('不应单聊'),
      capture:async()=>{if (advance) t.mock.timers.tick(advance);return Buffer.from('模拟图片')},
      submitGroup:async(_id,_file,target,date,kind,cycle)=>{
        const key=reportGroupKey(date,target,kind,cycle)
        if (seen.has(key)) throw new DeliveryBlocked('重复提交')
        seen.add(key)
      },
    })
  }
  for (const period of ['week','month'] as const) {
    assert.equal((await send(period,start)).submitted,1)
    assert.equal((await send(period,start,period==='month'?2000:0)).blocked,true)
  }
  for (const period of ['week','month'] as const) assert.equal((await send(period,'2026-06-02')).submitted,1)
  t.mock.timers.tick(30*86400000)
  for (const [period,end] of [['week','2026-06-07'],['month','2026-06-30']] as const) {
    assert.equal((await send(period,end)).submitted,1)
    assert.ok(seen.has(reportGroupKey(end,group,'douyin',period)))
    assert.equal((await send(period,end)).blocked,true)
  }
})
