import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shopNames, rangeFor, evaluateReport, parseBatch, type Values } from '../src/modules/operations/model.ts'
import * as trade from '../src/modules/operations/model.ts'
import { addDays } from '../src/center/common.ts'
import { OperationJobs } from '../electron/main/operations-jobs.ts'
import { sameCollection } from '../src/modules/operations/runtime.ts'
import { OperationsArchive } from '../electron/main/operations-archive.ts'
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

const date = '2026-06-03'
const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
function sample(scale: number, ad: number): Values {
  return {
    ...Object.fromEntries(indicators.map(({key}:{key:string})=>[key,0])),
    income_amt:1000*scale, pay_amt:900*scale, pay_cnt:60*scale, pay_ucnt:30*scale, per_usr_pay_amt:30,
    net_income_amt:950*scale, net_pay_cnt:55*scale, refund_amt_pay_time:200*scale, rfndsuc_amt_pay_time:135*scale,
    refund_amt_rate:.15, refund_amt_one_hour_pay_time:50*scale, refund_order_cnt_one_hour_pay_time:5*scale,
    refund_order_cnt_pay_time:12*scale, product_click_ucnt:600*scale, product_click_pay_ucnt_ratio:.05, ad_costed_amt:900,
    ad_cost:ad,ad_expense_ratio_without_refund:ad/(800*scale),
    overall_ad_expense_ratio_without_refund:(ad+70*scale)/(800*scale), settlement_amt_pay_time:800*scale,
    shop_bound_efficiency_ratio_without_refund:3.47,
  }
}
const batch = () => ({
  source:'trade_shop_trade_overview',
  start:date,end:date,collectedAt:'2026-06-04T08:05:00Z',
  shops:shopNames.map((shop,i)=>({shop,indicators,current:sample(i+1,160),previous:sample(i+1,80)})),
})
const daily = () => {
  const data=batch()
  return {...data,shops:data.shops.map(row=>({...row,segments:segments(row.current)}))}
}

test('按店保留预估达人佣金，兼容旧日归档，不允许无效金额',()=>{
  const old=daily()
  assert.deepEqual(parseBatch(old),old)
  const raw={...old,shops:old.shops.map((s,i)=>({...s,estimatedCommission:[0,58.71,null][i]}))}
  assert.deepEqual(parseBatch(raw),raw)
  for (const fee of [-1,0.099,Infinity,NaN,'0',{}]) {
    assert.throws(()=>parseBatch({...raw,shops:raw.shops.map(s=>({...s,estimatedCommission:fee}))}),/预估达人佣金/)
  }
})

test('三店十组保留本期上期、零和空值，运营日报仍只读全店，拒绝缺组、错期或漏指标',()=>{
  const data=daily()
  data.shops[0].segments.partnerVideo.current.ad_cost=null
  data.shops[2].segments.live.current.ad_cost=0
  const result=parseBatch(data)
  assert.deepEqual(result,data)
  assert.deepEqual(evaluateReport(result),evaluateReport(batch()))
  assert.throws(()=>parseBatch({...data,start:'2026-06-02'}),/单日|自然日/)
  delete data.shops[2].segments.live.previous.gpm
  assert.throws(()=>parseBatch(data),/指标/)
  delete data.shops[2].segments.live
  assert.throws(()=>parseBatch(data),/明细|自营直播/)
  const mixed={...data,shops:[...data.shops.slice(0,2),batch().shops[2]]}
  assert.throws(()=>parseBatch(mixed),/明细|自营直播/)
  const missing=daily()
  for (const key of Object.keys(missing.shops[1].segments.video.current)) missing.shops[1].segments.video.current[key]=null
  assert.throws(()=>parseBatch(missing),/自营短视频.*未出数/)
})

test('三个全店载体和全店不限均读各自原值，不使用自营加合作，缺任一组不能入库',()=>{
  const data=daily()
  for(const [i,key] of ['allLive','allCard','allVideo'].entries()){
    const amount=(i+1)*99
    Object.assign(data.shops[0].segments[key].current,{ad_cost:amount,income_amt:amount*3,net_income_amt:amount*2})
  }
  const range={start:date,end:date}
  const batch=trade.parseCollection(data,range)
  const report=trade.douyinReport([batch],range)
  for(const [i,key] of (['allLive','allCard','allVideo'] as const).entries()){
    const amount=(i+1)*99
    assert.deepEqual(report.groups[key][0],{shop:shopNames[0],ad:amount,gmv:amount*3,gsv:amount*2,roi:3,netRoi:2})
    const partial=structuredClone(data)
    delete partial.shops[1].segments[key]
    assert.throws(()=>trade.parseCollection(partial,range),/全店.*明细/)
    assert.deepEqual(trade.dailyTrade([partial],range).missing,[date])
  }
  assert.equal(evaluateReport(batch).shops[0].values.gmv,1000)
})

test('日采集不能只返回全店，缺组失败保留同日完整快照，多日区间仍只读全店',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-daily-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive=new OperationsArchive(dir)
  const previous=daily()
  await archive.save(previous)
  const jobs=new OperationJobs(archive,async range=>({...batch(),...range,collectedAt:'2026-06-10T08:05:00Z'}))
  jobs.start({date,period:'day'})
  await jobs.settled()
  assert.equal(jobs.view().state,'failed')
  assert.match(jobs.view().message,/明细|十组/)
  assert.deepEqual((await archive.summary()).batches,[previous])
  jobs.start({date,period:'week'})
  await jobs.settled()
  assert.equal(jobs.view().state,'done')
  assert.equal((await archive.summary()).batches.length,2)
})

test('九组按店汇总每日金额后算双 ROI，全店不限、被投消耗和上期不参与，未出数不补零',()=>{
  const range={start:'2026-06-01',end:'2026-06-07'}
  const days=Array.from({length:7},(_,i)=>{
    const day=addDays(range.start,i)
    const row=daily()
    Object.assign(row,{start:day,end:day,collectedAt:'2026-06-08T08:05:00Z'})
    Object.assign(row.shops[0].segments.live.current,{ad_cost:i?1:4,ad_costed_amt:100,income_amt:i?3:18,net_income_amt:i?2:5})
    Object.assign(row.shops[0].segments.allLive.current,{ad_cost:i?10:20,income_amt:i?52:48,net_income_amt:i?44:36})
    row.shops[1].segments.allCard.current.ad_cost=0
    if (!i) row.shops[2].segments.allVideo.current.net_income_amt=null
    row.shops[1].segments.card.current.ad_cost=0
    row.shops[2].segments.video.current.ad_cost=0.1
    if (!i) row.shops[1].segments.partnerLive.current.income_amt=null
    Object.assign(row.shops[0].segments.partnerVideo.current,{ad_cost:i?2:8,income_amt:i?5:20,net_income_amt:i?3:14})
    row.shops[2].segments.partnerCard.current.ad_cost=0
    return parseBatch(row)
  })
  const report=trade.douyinReport([...days].reverse(),range)
  assert.deepEqual(Object.keys(report.groups),['allLive','allVideo','allCard','live','video','card','partnerLive','partnerVideo','partnerCard'])
  assert.deepEqual(report.groups.allLive[0],{shop:shopNames[0],ad:80,gmv:360,gsv:300,roi:4.5,netRoi:3.75})
  assert.equal(report.groups.allCard[1].roi,null)
  assert.equal(report.groups.allVideo[2].netRoi,null)
  assert.deepEqual(report.groups.live[0],{shop:shopNames[0],ad:10,gmv:36,gsv:17,roi:3.6,netRoi:1.7})
  assert.equal(report.groups.card[1].roi,null)
  assert.equal(report.groups.card[1].netRoi,null)
  assert.equal(report.groups.video[2].ad,.7)
  assert.equal(report.groups.partnerLive[1].gmv,null)
  assert.equal(report.groups.partnerLive[1].roi,null)
  assert.equal(report.groups.partnerLive[1].netRoi,1900/14)
  assert.deepEqual(report.groups.partnerVideo[0],{shop:shopNames[0],ad:20,gmv:50,gsv:32,roi:2.5,netRoi:1.6})
  assert.deepEqual(report.groups.partnerCard[2],{shop:shopNames[2],ad:0,gmv:742,gsv:19950,roi:null,netRoi:null})
  assert.throws(()=>trade.douyinReport([...days.slice(1),days[1]],range),/2026-06-01/)
  assert.throws(()=>trade.douyinReport([parseBatch(batch())],{start:date,end:date}),/明细|缺少/)
})

test('抖音周报按自然日补缺，复用十组完整的日期，五组和七组归档都需补采',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-calendar-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive=new OperationsArchive(dir)
  const calls:string[]=[]
  const jobs=new OperationJobs(archive,async range=>{
    assert.equal(range.start,range.end)
    calls.push(range.start)
    return {...daily(),...range,collectedAt:'2026-06-08T08:05:00Z'}
  })
  await archive.save(daily())
  const oldDay='2026-06-02'
  const old={...daily(),start:oldDay,end:oldDay}
  for (const row of old.shops) {
    const {live,video,card,partnerLive}=row.segments
    row.segments={live,video,card,partner:partnerLive}
  }
  const oldRange={start:oldDay,end:oldDay}
  assert.deepEqual(trade.dailyTrade([old],oldRange).missing,[oldDay])
  assert.throws(()=>trade.parseCollection(old),/明细|十组/)
  await writeFile(join(dir,oldDay+'_'+oldDay+'.json'),JSON.stringify(old))
  const seven={...daily(),start:'2026-06-01',end:'2026-06-01'}
  for(const row of seven.shops) for(const key of ['allLive','allCard','allVideo']) delete row.segments[key]
  await writeFile(join(dir,seven.start+'_'+seven.end+'.json'),JSON.stringify(seven))
  const history=await archive.summary()
  assert.deepEqual(history.unreadable,[])
  assert.equal(history.batches.length,3)
  assert.deepEqual(trade.dailyTrade(history.batches,{start:seven.start,end:date}).missing,[seven.start,oldDay])
  for(let i=0;i<2;i++){
    jobs.start({date,period:'week',source:'douyin'})
    await jobs.settled()
    assert.equal(jobs.view().state,'done',jobs.view().message)
  }
  assert.deepEqual(calls,[1,2,4,5,6,7].map(n=>'2026-06-0'+n))
  assert.equal((await archive.summary()).batches.length,7)
})

test('周报补采中途失败后只继续缺失的日期，完整日归档可直接供运营使用',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-resume-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive=new OperationsArchive(dir)
  const calls:string[]=[]
  const jobs=new OperationJobs(archive,async range=>{
    calls.push(range.start)
    if(calls.length===3) throw new Error('罗盘需要验证')
    return {...daily(),...range,collectedAt:'2026-06-08T08:05:00Z'}
  })
  const request={date,period:'week',source:'douyin'}
  jobs.start(request)
  await jobs.settled()
  assert.equal(jobs.view().state,'failed')
  const {batches}=await archive.summary()
  assert.equal(batches.length,2)
  assert.ok(evaluateReport(batches[0]).shops.every(shop=>shop.values.gmv!==null))
  assert.throws(()=>trade.douyinReport(batches,jobs.view().range!),/2026-06-03/)
  jobs.start(request)
  await jobs.settled()
  assert.equal(jobs.view().state,'done')
  assert.deepEqual(calls,[1,2,3,3,4,5,6,7].map(n=>'2026-06-0'+n))
})

test('失败的运营区间任务和抖音日补采分别提示，只有单日共用同一任务结果',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ops-job-kind-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const jobs=new OperationJobs(new OperationsArchive(dir),async()=>{throw new Error('测试未完成')})
  for (const period of ['day','week'] as const) for (const source of ['shop','douyin'] as const) {
    jobs.start({date,period,source})
    await jobs.settled()
    const job=jobs.view()
    assert.equal(job.state,'failed')
    assert.equal(sameCollection(job,job.range!,source),true)
    assert.equal(sameCollection(job,job.range!,source==='shop'?'douyin':'shop'),period==='day')
  }
})

test('日报、自然周、自然月只用已结束的北京时间业务日', () => {
  const now = '2026-06-04'
  assert.deepEqual(rangeFor(date,'day',now), { start:date, end:date })
  assert.deepEqual(rangeFor(date,'week',now), { start:'2026-05-25', end:'2026-05-31' })
  assert.deepEqual(rangeFor(date,'month',now), { start:'2026-05-01', end:'2026-05-31' })
  assert.deepEqual(rangeFor('2026-01-02','month','2026-01-03'), {start:'2025-12-01',end:'2025-12-31'})
  assert.deepEqual(rangeFor('2024-03-01','month','2024-03-01'), {start:'2024-02-01',end:'2024-02-29'})
  assert.deepEqual(rangeFor('2026-05-30','week',now), { start:'2026-05-25', end:'2026-05-31' })
  assert.deepEqual(rangeFor('2026-05-21','month',now), { start:'2026-05-01', end:'2026-05-31' })
  assert.equal(rangeFor(now,'day',now),null)
  assert.equal(rangeFor('2026-02-30','month',now),null)
})

test('三店逐店读取罗盘净成交金额，退后 ROI 使用后台原值，费比与退款各自保留原口径', () => {
  const data = batch()
  Object.assign(data.shops[2].current, {pay_ucnt:45, per_usr_pay_amt:60, rfndsuc_amt_pay_time:270,refund_amt_rate:.1,
    net_income_amt:2847.13})
  const report = evaluateReport(parseBatch(data))
  assert.equal('total' in report,false)
  assert.deepEqual(report.shops.map(r=>r.values.orders),[60,120,180])
  const {values:v,previous} = report.shops[2]
  assert.equal(v.gmv,3000)
  assert.equal(v.gsv,2847.13)
  assert.equal(v.refund,600)
  assert.equal(v.orders,180)
  assert.equal(v.netOrders,165)
  assert.equal(v.ticket,60)
  assert.equal(v.refundRate,.1)
  assert.equal(v.ad,160)
  assert.equal(v.adRate,160/2400)
  assert.equal(v.totalRate,370/2400)
  assert.equal(v.roi,3000/160)
  assert.equal(v.afterRoi,2847.13/160)
  assert.equal(previous.gsv,2850)
  assert.equal(previous.afterRoi,2850/80)
  assert.equal(previous.adRate,80/2400)
  assert.equal(report.shops[0].values.adRate,.2)
})

test('店铺绑定消耗未出数时，不能用店铺被投消耗或后台的投放效率填充 ROI',()=>{
  const data=batch()
  data.shops[0].current.ad_cost=null
  const {values:v}=evaluateReport(parseBatch(data)).shops[0]
  assert.deepEqual([v.ad,v.roi,v.afterRoi,v.adRate,v.totalRate],[null,null,null,.2,230/800])
})

test('全部成交概览指标按店归档，包含不在日报中的字段，缺少必需指标或混合来源时拒收',()=>{
  const data=batch()
  const extra={key:'future_amount',label:'新增指标',group:'交易指标',unit:'price'}
  data.shops[0].indicators=[...indicators,extra]
  data.shops[0].current.future_amount=12.34
  data.shops[0].previous.future_amount=0
  const copy=parseBatch(data)
  assert.deepEqual(copy,data)
  assert.equal(copy.shops[1].current.future_amount,undefined)
  delete data.shops[0].current.future_amount
  assert.throws(()=>parseBatch(data),/指标/)
  data.shops[0].indicators=indicators.filter((item:{key:string})=>item.key!=='ad_cost')
  assert.throws(()=>parseBatch(data),/指标/)
  delete data.shops[0].indicators
  assert.throws(()=>parseBatch(data),/来源|指标/)
})

test('净成交金额缺失不反推，零值保留，成交退款暂缺也可读取后台净额', () => {
  const data = batch()
  data.shops[0].current.net_income_amt = null
  data.shops[1].current.net_income_amt = 0
  data.shops[2].current.refund_amt_pay_time = null
  const report = evaluateReport(parseBatch(data))
  assert.deepEqual(report.shops.map(({values:v})=>[v.gsv,v.afterRoi]),[
    [null,null], [0,0], [2850,2850/160],
  ])
})

test('真实零值保留，未出数与缺店不能被当作 0 或混批', () => {
  const data = batch()
  data.shops[0].current.pay_cnt = null
  const report = evaluateReport(parseBatch(data))
  assert.equal(report.shops[0].values.orders,null)
  for(const row of data.shops) row.current.ad_cost = 0
  assert.equal(evaluateReport(parseBatch(data)).shops[1].values.afterRoi,null)
  assert.throws(() => parseBatch({...data, shops:data.shops.slice(1)}),/三店/)
  assert.throws(() => parseBatch({...data, shops:[data.shops[0],data.shops[0],data.shops[1]]}),/店铺/)
  assert.throws(() => parseBatch({...data,start:'2026-03-01'}),/日期/)
  assert.throws(() => parseBatch(data,{start:date,end:'2026-06-04'}),/日期/)
  data.shops[0].current.pay_cnt = -5
  assert.throws(() => parseBatch(data),/指标/)
})

test('三店归档按日期原子替换，失败与旧批次不改原结果，不保留未知字段', async t => {
  const dir=await mkdtemp(join(tmpdir(),'ops-batch-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive = new OperationsArchive(dir)
  const source=daily()
  await archive.save({...source,extra:'untrusted'})
  await assert.rejects(archive.save({...source,shops:[]}),/三店/)
  await assert.rejects(archive.save({...source,collectedAt:'2026-06-04T07:00:00Z'}),/较新/)
  assert.deepEqual((await archive.summary()).batches,[source])
})
test('独立采集拒绝重入、未来日期、错误周期和过期停止请求，取消不落盘', async t => {
  const dir = await mkdtemp(join(tmpdir(),'ops-jobs-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive = new OperationsArchive(dir)
  let mode = 'pending'
  const jobs = new OperationJobs(archive, async (_,signal,progress) => {
    progress('正在核对三店',1)
    if (mode === 'pending') await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return daily()
  })
  assert.throws(()=>jobs.start({date:'2099-01-01',period:'day'}),/日期/)
  assert.throws(()=>jobs.start({date,period:'hour'}),/日期/)
  const first=jobs.start({ date, period:'day' })
  assert.equal(jobs.view().completed,1)
  assert.throws(()=>jobs.start({date,period:'day'}),/进行/)
  assert.throws(()=>jobs.stop('old'),/变化/)
  jobs.stop(first.id)
  await jobs.settled()
  assert.equal(jobs.view().state,'stopped')
  assert.deepEqual((await archive.summary()).batches,[])
  mode = 'normal'
  jobs.start({date,period:'week'})
  await jobs.settled()
  assert.equal(jobs.view().state,'failed')
  assert.deepEqual((await archive.summary()).batches,[])
  jobs.start({date,period:'day'})
  await jobs.settled()
  assert.equal(jobs.view().state,'done')
  assert.deepEqual((await archive.summary()).batches,[daily()])
})
test('采集状态提示保留的验证窗口，下次普通采集不会沿用提示',async()=>{
  let first=true
  const jobs=new OperationJobs({save:async raw=>parseBatch(raw),summary:async()=>({batches:[],unreadable:[]})},async (_,signal,progress)=>{
    signal.throwIfAborted()
    if(first) progress('等待人工验证',1,[shopNames[2]])
    return daily()
  })
  jobs.start({date,period:'day'})
  assert.equal(jobs.view().message,'等待人工验证')
  await jobs.settled()
  assert.match(jobs.view().message,/女鞋旗舰店.*验证窗口已保留.*手动关闭/)
  first=false
  jobs.start({date,period:'day'})
  await jobs.settled()
  assert.doesNotMatch(jobs.view().message,/验证窗口/)
})
test('一份损坏的历史归档不会阻断其他日期，同期重新采集前留存原件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ops-recovery-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  const archive = new OperationsArchive(dir)
  const good = daily()
  await archive.save(good)
  const day='2026-06-02'
  const damaged=day+'_'+day+'.json'
  await writeFile(join(dir,damaged),'{"broken":')
  assert.deepEqual(await archive.summary(), {batches:[good],unreadable:[damaged]})
  const updated={...good,start:day,end:day}
  await archive.save(updated)
  const backup=(await readdir(dir)).find(name=>name.endsWith('.bak'))
  assert.ok(backup)
  assert.equal(await readFile(join(dir,backup),'utf8'),'{"broken":')
  assert.deepEqual(await archive.summary(),{batches:[good,updated],unreadable:[]})
})
test('整店关键指标未出数时不覆盖旧归档，真实零成交可以保存', async t => {
  const dir = await mkdtemp(join(tmpdir(),'ops-missing-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const archive = new OperationsArchive(dir)
  const older=daily()
  await archive.save(older)
  const next=daily()
  next.collectedAt='2026-06-04T10:30:00Z'
  const row=next.shops[2].current
  for(const key of Object.keys(row) as (keyof Values)[]) row[key]=null
  await assert.rejects(archive.save(next),/未出数/)
  assert.deepEqual((await archive.summary()).batches,[older])
  row.income_amt=0
  row.pay_cnt=0
  row.ad_cost=0
  await archive.save(next)
  assert.deepEqual((await archive.summary()).batches,[next])
})
