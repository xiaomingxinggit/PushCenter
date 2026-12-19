import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shopNames, rangeFor, evaluateReport, parseBatch, type Values } from '../src/modules/operations/model.ts'
import { OperationJobs } from '../electron/main/operations-jobs.ts'
import { OperationsArchive } from '../electron/main/operations-archive.ts'
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

const date = '2026-06-03'
const {indicators}=createRequire(import.meta.url)('./trade-fixture.cjs')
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

test('日报、自然周、自然月只用已结束的北京时间业务日', () => {
  const now = '2026-06-04'
  assert.deepEqual(rangeFor(date,'day',now), { start:date, end:date })
  assert.deepEqual(rangeFor(date,'week',now), { start:'2026-06-01', end:date })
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
  const source=batch()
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
    return batch()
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
  assert.deepEqual((await archive.summary()).batches,[batch()])
})
test('采集状态提示保留的验证窗口，下次普通采集不会沿用提示',async()=>{
  let first=true
  const jobs=new OperationJobs({save:async raw=>parseBatch(raw)},async (_,signal,progress)=>{
    signal.throwIfAborted()
    if(first) progress('等待人工验证',1,[shopNames[2]])
    return batch()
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
  const good = batch()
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
  const older=batch()
  await archive.save(older)
  const next=batch()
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
