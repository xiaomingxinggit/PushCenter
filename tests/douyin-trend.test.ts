import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { prepareDaily } from '../electron/main/daily-prepare.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import { addDays, calendarDays } from '../src/center/common.ts'
import { douyinReport, shopNames, tradeSource, type Batch } from '../src/modules/operations/model.ts'

const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
const values=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))

function batch(date:string,ad=1,gmv=10):Batch {
  return {start:date,end:date,source:tradeSource,collectedAt:addDays(date,1)+'T01:00:00Z',
    shops:shopNames.map((shop,i)=>({
      shop,indicators,segments:segments(values),previous:values,
      current:{...values,ad_cost:ad,income_amt:gmv+i,net_income_amt:gmv/2},
    }))}
}

test('抖音日报只取报告日及以前的全店原值，按店比较跨年上月同期',()=>{
  const batches=[batch('2025-12-01',1,40),batch('2025-12-02',3,12),batch('2025-12-03'),
    batch('2026-01-01',3,12),batch('2026-01-02',1,8),batch('2026-01-03')]
  const {trend}=douyinReport(batches,{start:'2026-01-02',end:'2026-01-02'})
  assert.deepEqual(trend.month,{start:'2026-01-01',end:'2026-01-02'})
  assert.deepEqual(trend.previous,{start:'2025-12-01',end:'2025-12-02'})
  assert.deepEqual(trend.missing,[])
  assert.deepEqual(trend.previousMissing,[])
  assert.deepEqual(trend.shops[0],{
    shop:shopNames[0],
    month:{ad:4,gmv:20,gsv:10,roi:5,netRoi:2.5,estimatedCommission:null},
    previous:{ad:4,gmv:52,gsv:26,roi:13,netRoi:6.5,estimatedCommission:null},
    monthDays:[{date:'2026-01-01',gmv:12},{date:'2026-01-02',gmv:8}],
    days:[{date:'2026-01-02',ad:1,gmv:8,gsv:4,roi:8,netRoi:4,estimatedCommission:null}],
    total:{ad:1,gmv:8,gsv:4,roi:8,netRoi:4,estimatedCommission:null},
  })
  assert.equal(trend.shops[2].month?.gmv,24)
})

test('跨月周报逐日排序，合计以分累加重算双 ROI，首列只含结束月',()=>{
  const range={start:'2026-03-30',end:'2026-04-05'}
  const days=calendarDays(range).map((date,i)=>batch(date,i===0?0:.1,i===0?8:2))
  days[4].shops[1].current.net_income_amt=null
  const {trend}=douyinReport([...days.reverse(),days[0]],range)
  const first=trend.shops[0]
  assert.deepEqual(first.days.map(row=>row.date),[
    '2026-03-30','2026-03-31','2026-04-01','2026-04-02','2026-04-03','2026-04-04','2026-04-05',
  ])
  assert.equal(first.days[0].roi,null)
  assert.deepEqual(first.total,{ad:.6,gmv:20,gsv:10,roi:20/.6,netRoi:10/.6,estimatedCommission:null})
  assert.deepEqual(first.month,{ad:.5,gmv:10,gsv:5,roi:20,netRoi:10,estimatedCommission:null})
  assert.equal(trend.shops[1].total.netRoi,null)
  assert.equal(trend.shops[1].month?.gsv,null)
  assert.equal(trend.shops[1].month?.gmv,15)
})

test('全店预估达人佣金按分汇总，区分缺失和零，不分摊到渠道或计入成交 ROI',()=>{
  const end='2026-04-02'
  const days=calendarDays({start:'2026-03-01',end}).map(date=>{
    const day=batch(date)
    day.shops[0].estimatedCommission=date==='2026-04-01' ? .1 : date===end ? .2 : 1
    day.shops[1].estimatedCommission=date===end?0:null
    if(date===end)day.shops[2].estimatedCommission=9.99
    return day
  })
  const report=douyinReport(days,{start:'2026-03-30',end},'week')
  const [first,second,third]=report.trend.shops
  assert.deepEqual(first.days.map(d=>d.estimatedCommission),[1,1,.1,.2])
  assert.equal(first.month?.estimatedCommission,.3)
  assert.equal(first.previous?.estimatedCommission,2)
  assert.equal(first.total.estimatedCommission,2.3)
  assert.equal(report.comparison.shops?.[0].estimatedCommission,4)
  assert.equal(report.parts[0].shops[0].estimatedCommission,2.3)
  assert.equal(report.parts[0].previous?.[0].estimatedCommission,4)
  assert.equal(second.days.at(-1)?.estimatedCommission,0)
  assert.equal(second.month?.estimatedCommission,null)
  assert.equal(third.total.estimatedCommission,null)
  assert.equal(third.days.at(-1)?.estimatedCommission,9.99)
  assert.equal(first.total.roi,10)
  assert.equal(first.total.netRoi,5)
  assert.equal('estimatedCommission' in report.groups.partnerLive[0],false)
  assert.equal(report.actual.yesterday.estimatedCommission,10.19)
  assert.equal(report.actual.month?.estimatedCommission,null)
  assert.equal(report.actual.previous?.estimatedCommission,null)
  const prior=days.at(-2)!
  prior.shops[1].estimatedCommission=1.23
  prior.shops[2].estimatedCommission=0
  const daily=douyinReport(days,{start:end,end},'day')
  assert.equal(daily.comparison.shops?.[0].estimatedCommission,.1)
  assert.equal(daily.actual.previous?.estimatedCommission,1.33)
  assert.equal(daily.actual.month?.estimatedCommission,11.52)
  const monthly=douyinReport(days,{start:'2026-04-01',end},'month')
  assert.equal(monthly.comparison.shops?.[0].estimatedCommission,2)
})

test('月报保留全部 31 天，上月同期结束日不超过平年或闰年二月末',()=>{
  for(const [year,last] of [['2024','29'],['2025','28']]) {
    const range={start:year+'-03-01',end:year+'-03-31'}
    const batches=calendarDays({...range,start:year+'-02-01'}).map(date=>batch(date))
    const {trend}=douyinReport(batches,range)
    assert.deepEqual(trend.previous,{start:year+'-02-01',end:year+'-02-'+last})
    assert.equal(trend.shops[0].days.length,31)
    assert.equal(trend.shops[0].previous?.gmv,Number(last)*10)
    assert.equal(trend.shops[0].total.gmv,310)
  }
})

test('对比缺日不显示部分累计，仍可生成本期报告，缺本期日期仍须补采',()=>{
  const range={start:'2026-03-03',end:'2026-03-03'}
  const batches=[batch('2026-02-02'),batch('2026-02-03'),batch('2026-03-01'),batch('2026-03-03')]
  const {trend,actual}=douyinReport(batches,range)
  assert.deepEqual(trend.missing,['2026-03-02'])
  assert.deepEqual(trend.previousMissing,['2026-02-01'])
  assert.equal(actual.month,null)
  assert.equal(actual.previous,null)
  assert.equal(trend.shops[0].month,null)
  assert.equal(trend.shops[0].previous,null)
  assert.deepEqual(trend.shops[0].monthDays.map(row=>row.gmv),[10,null,10])
  assert.equal(trend.shops[0].total.gmv,10)
  assert.throws(()=>douyinReport(batches,{...range,start:'2026-03-01'}),/2026-03-02/)
})

test('日报对比同店前一天全店与各载体，三店合计按实际成交除以总消耗',()=>{
  const end='2026-01-01'
  const previous=batch('2025-12-31',0,8),day=batch(end,.1,2)
  previous.shops[0].segments!.partnerVideo.current.income_amt=4.25
  day.shops[2].current.ad_cost=.8
  const report=douyinReport([previous,day,batch('2026-01-02')],{start:end,end})
  assert.deepEqual(report.comparison.range,{start:'2025-12-31',end:'2025-12-31'})
  assert.deepEqual(report.comparison.shops?.map(s=>s.gmv),[8,9,10])
  assert.equal(report.comparison.groups?.partnerVideo[0].gmv,4.25)
  assert.equal(report.comparison.groups?.allLive[1].shop,shopNames[1])
  assert.deepEqual(report.actual.month,{gmv:9,gsv:3,ad:1,roi:9,netRoi:3,estimatedCommission:null})
  assert.deepEqual(report.actual.yesterday,report.actual.month)
  assert.deepEqual(report.actual.previous,{gmv:27,gsv:12,ad:0,roi:null,netRoi:null,estimatedCommission:null})
  day.shops[1].current.net_income_amt=null
  const missing=douyinReport([day],{start:end,end})
  assert.equal(missing.actual.previous,null)
  assert.equal(missing.actual.month?.gsv,null)
  assert.equal(missing.actual.month?.roi,9)
  assert.equal(missing.comparison.shops,null)
  assert.equal(missing.comparison.groups,null)
})

test('周报截止日只与前七天同区间比较，三店月累计、昨日和前日独立计算',()=>{
  const start='2026-03-30',end='2026-04-02'
  const batches=calendarDays({start:'2026-03-23',end}).map((date,i)=>batch(date,.1,i+1))
  const report=douyinReport(batches,{start,end})
  assert.deepEqual(report.comparison.range,{start:'2026-03-23',end:'2026-03-26'})
  assert.equal(report.comparison.shops?.[0].gmv,10)
  assert.equal(report.comparison.shops?.[1].roi,14/.4)
  assert.equal(report.actual.month?.gmv,69)
  assert.equal(report.actual.yesterday.gmv,36)
  assert.equal(report.actual.previous?.gmv,33)
  assert.deepEqual(report.trend.shops[1].monthDays,[{date:'2026-04-01',gmv:11},{date:'2026-04-02',gmv:12}])
})

test('月初恰逢周一，单日范围仍可按日报、周报或月报分别对比',()=>{
  const range={start:'2026-06-01',end:'2026-06-01'}
  const data=['2026-05-01','2026-05-25','2026-05-31',range.end].map((day,i)=>batch(day,1,i+1))
  for (const [period,index] of [['day',2],['week',1],['month',0]] as const) {
    const report=douyinReport(data,range,period)
    assert.deepEqual(report.comparison.range,{start:data[index].start,end:data[index].end})
    assert.equal(report.comparison.shops?.[0].gmv,index+1)
    assert.equal(report.actual.previous?.gmv,12)
    assert.equal(report.trend.shops[0].previous?.gmv,1)
  }
})

test('二月整月月报以整个一月为基期，首列对齐日号，未满月只对比已过天数',()=>{
  for(const [year,last] of [['2024','29'],['2025','28']]) {
    const start=year+'-02-01',end=year+'-02-'+last
    const data=calendarDays({start:year+'-01-01',end}).map(d=>batch(d))
    const full=douyinReport(data,{start,end})
    assert.equal(full.trend.previous.end,year+'-01-'+last)
    assert.deepEqual(full.comparison.range,{start:year+'-01-01',end:year+'-01-31'})
    assert.equal(full.comparison.shops?.[0].gmv,310)
    const partial=douyinReport(data,{start,end:year+'-02-12'})
    assert.deepEqual(partial.comparison.range,{start:year+'-01-01',end:year+'-01-12'})
    assert.equal(partial.comparison.shops?.[0].gmv,120)
    const incomplete=douyinReport(data.filter(day=>day.start!==year+'-01-31'),{start,end})
    assert.equal(incomplete.comparison.shops,null)
    assert.equal(incomplete.comparison.groups,null)
    assert.equal(incomplete.trend.shops[0].previous?.gmv,Number(last)*10)
  }
})

test('月报分段自周一开始，首尾短段均比较提前七天的同一段，缺一天不比较',()=>{
  const start='2026-12-01',end='2026-12-16'
  const data=calendarDays({start:'2026-11-24',end}).map((d,i)=>batch(d,.1,i+1))
  const {parts}=douyinReport(data,{start,end},'month')
  assert.deepEqual(parts.map(p=>[p.start,p.end,p.shops[0].gmv,p.previous?.[0].gmv]),[
    [start,'2026-12-06',63,21],['2026-12-07','2026-12-13',119,70],['2026-12-14',end,66,45],
  ])
  assert.equal(parts[0].shops[0].roi,63/.6)
  assert.equal(parts[1].previous?.[0].roi,70/.7)
  const noNovember=douyinReport(data.slice(7),{start,end})
  assert.deepEqual(noNovember.parts.map(p=>p.previous?.[0].gmv??null),[null,null,45])
  assert.equal(noNovember.comparison.shops,null)
})

test('定时日报从本地读取月内与上月同期，不为缺失的对比日期额外采集',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-douyin-trend-'))
  const db=await LocalStore.open(dir)
  const server=await createServer({configFile:false,cacheDir:join(dir,'vite'),server:{middlewareMode:true,watch:null,hmr:false,ws:false},
    optimizeDeps:{noDiscovery:true}})
  t.after(async()=>{db.close();await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  const {renderDaily}=await server.ssrLoadModule('/src/modules/daily-preview.ts')
  const date='2026-03-02'
  const goal={month:'2026-03',gsv:60,roi:10}
  db.saveDouyinGoal(goal)
  db.saveDouyinGoal({month:'2026-04',gsv:300,roi:6})
  for (const day of ['2026-02-01','2026-03-01',date]) {
    const sample=batch(day)
    sample.shops.forEach((row,i)=>{row.estimatedCommission=day===date?i:0})
    await db.operations.save(sample)
  }
  const prepare=prepareDaily({
    capture:async(html,layout)=>{
      assert.equal(layout,'desktop')
      // 月累计 30/(6+3)，昨日 15/(3+3)，前日 15/3。
      assert.match(html,/data-month="2026-03"[\s\S]*6\.5%[\s\S]*50\.00%[\s\S]*class="verdict">−6\.67<\/span>[\s\S]*综合营销ROI=[\s\S]*3\.33[\s\S]*2\.50[\s\S]*↓50\.00%/)
      // 各店月净成交都是 10 元，计入各店不同的佣金后，综合营销 ROI 分别为 5、10/3、2.5。
      const cards=html.split('data-trend-shop=').slice(1)
      for(const [i,gap] of ['−5.00','−6.67','−7.50'].entries()){
        const progress=cards[i].split('</section>')[0]
        assert.doesNotMatch(progress,/时间进度/)
        assert.match(progress,/data-progress="gsv"[\s\S]*16\.67%/)
        assert.ok(progress.includes('<span class="verdict">'+gap+'</span>'))
      }
      return Buffer.from('模拟图片')
    },reportOriginal:()=>undefined,
    renderDaily(input){
      assert.equal(input.kind,'douyin')
      assert.deepEqual(input.goal,goal)
      const {trend}=douyinReport(input.batches,{start:date,end:date})
      assert.equal(trend.shops[0].month?.gmv,20)
      assert.deepEqual(trend.previousMissing,['2026-02-02'])
      return renderDaily(input)
    },
  },db,undefined!,undefined!,undefined!,undefined!,async()=>assert.fail('不发送'))
  await prepare(date,new AbortController().signal,'douyin','day')
})
