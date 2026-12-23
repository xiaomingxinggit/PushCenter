import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {OpenTypeFont} from 'opentype.js'
import {addDays} from '../src/center/common.ts'
import {
  afterSaleDaysMatch, afterSaleListQuery, afterSaleQuery, buildPddAfterSaleMetrics, buildPddFontMap, buildPddTradeMetrics,
  decodePddString, parsePddFontInfo, pddDuration, tradeDaysMatch, tradeQuery,
} from '../electron/main/pdd-api.ts'

const range={start:'2026-12-14',end:'2026-12-20'}

test('拼多多交易和售后使用实测的只读参数，周月按区间结束日查询',()=>{
  assert.deepEqual(tradeQuery(range),{queryType:3,queryDate:'2026-12-20'})
  assert.deepEqual(tradeQuery({start:'2026-12-22',end:'2026-12-22'}),{queryType:0,queryDate:'2026-12-22'})
  assert.deepEqual(tradeQuery({start:'2026-11-01',end:'2026-11-30'}),{queryType:4,queryDate:'2026-11-30'})
  assert.deepEqual(tradeQuery({start:'2026-12-15',end:'2026-12-21'}),{queryType:7,queryDate:'2026-12-21',startDate:'2026-12-15',endDate:'2026-12-21'})
  assert.deepEqual(afterSaleQuery(range),{queryDate:'2026-12-20'})
  assert.deepEqual(afterSaleListQuery(range),{startDate:'2026-12-14',endDate:'2026-12-20'})
})

test('交易概况按页面十张指标卡的顺序和口径输出，带方向时保留变化',()=>{
  const keys=['payOrdrAmt','payOrdrCnt','payOrdrUsrCnt','payUvRto','payOrdrAup','rpayUsrRtoDth','mallFavCnt','sucRfOrdrAmt1d','sucRfOrdrCnt1d','uvCfmVal']
  const values=['1,200,000.00','16,000','15,000','5.00%','80.00','20.00%','500','60,000.00','800','4.00']
  const labels=['成交金额','成交订单数','成交买家数','成交转化率','客单价','成交老买家占比','店铺关注用户数','退款金额','退款单数','平均访客价值']
  const info:Record<string,unknown>=Object.fromEntries(keys.map((key,index)=>[key,values[index]]))
  info.payOrdrAmtPct='12.50%'; info.payOrdrAmtPctRised=true
  info.payUvRtoPct='2.75%'; info.payUvRtoPctRised=false
  const metrics=buildPddTradeMetrics(info)
  assert.deepEqual(metrics.map(item=>item.label),labels)
  assert.equal(metrics[0].value,'1,200,000.00')
  assert.equal(metrics[0].change,'↑ 12.50%')
  assert.equal(metrics[3].change,'↓ 2.75%')
  assert.equal(metrics[5].change,undefined)
  assert.throws(()=>buildPddTradeMetrics({...info,payOrdrAmt:undefined}),/成交金额/)
})

// 构造整数、百分比和跨天时长，避免将店铺真实记录带入测试。
const detail={
  statDate:'2026-05-31',dsptRfSucOrdrCnt1m:5,dsptRfSucRto1m:0.0002,
  pltInvlOrdrRto1m:0.012345,qurfOrdCnt1m:25,qurfOrdRto1m:0.0035,
  pltInvlOrdrCnt1m:1200,avgSucRfProcTime1m:(8*60+15)/1440,sucRfOrdrAmt1d:12345.6,
  sucRfOrdrCnt1d:1000,rfSucRto1m:0.125,avgSlfSucRfProcTime1mMgr:1.5,
  avgSlfSucRfProcTime1mMr:330/86400,ssslAvgSucRfProcTime1mPct:0.60789,
  freePunishOrder:2,checkInsurancePunish:0,checkRfPunish:0,
}
test('售后考核指标按页面文案、百分比、千分位和时长口径输出',()=>{
  const rows=buildPddAfterSaleMetrics(detail)
  assert.deepEqual(rows,[
    {label:'成功退款订单数',value:'1,000'},
    {label:'成功退款金额',value:'12,345.60'},
    {label:'成功退款率',value:'12.50%'},
    {label:'纠纷退款数',value:'5',change:'免罚2笔'},
    {label:'纠纷退款率',value:'0.02%'},
    {label:'介入订单数',value:'1,200'},
    {label:'平台介入率',value:'1.23%'},
    {label:'品质退款数',value:'25'},
    {label:'品质退款率',value:'0.35%'},
    {label:'平均退款时长',value:'8时15分',change:'领先 60.79% 同行同层'},
    {label:'退货退款自主完结时长',value:'1天12时'},
    {label:'退款自主完结时长',value:'5分30秒'},
  ])
  assert.throws(()=>buildPddAfterSaleMetrics({...detail,rfSucRto1m:undefined}),/rfSucRto1m/)
})

test('售后时长按页面规则取整并截断',()=>{
  assert.equal(pddDuration(0),'0秒')
  assert.equal(pddDuration(45/86400),'45秒')
  assert.equal(pddDuration(61/86400),'1分1秒')
  assert.equal(pddDuration(0.5),'12时0分')
  assert.equal(pddDuration(1),'1天0时')
})

test('日期核验拒绝缺日、多日和错期，交易/售后分别验证列表',()=>{
  const dates=['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20']
  assert.equal(tradeDaysMatch(dates.map(stateDate=>({stateDate})),range),true)
  assert.equal(tradeDaysMatch(dates.slice(1).map(stateDate=>({stateDate})),range),false)
  assert.equal(tradeDaysMatch([...dates,'2026-12-21'].map(stateDate=>({stateDate})),range),false)
  assert.equal(tradeDaysMatch(dates.reverse().map(stateDate=>({stateDate})),range),true)
  assert.equal(tradeDaysMatch(undefined,range),false)
  const day={start:'2026-12-22',end:'2026-12-22'}
  const seven=Array.from({length:7},(_,i)=>addDays('2026-12-16',i)).map(stateDate=>({stateDate}))
  assert.equal(tradeDaysMatch(seven,day),true)
  assert.equal(tradeDaysMatch(seven.slice(0,6),day),false)
  const window30=Array.from({length:30},(_,i)=>addDays('2026-11-21',i))
  assert.equal(afterSaleDaysMatch(window30.map(statDate=>({statDate})),range),true)
  assert.equal(afterSaleDaysMatch(window30.filter(date=>date!=='2026-12-16').map(statDate=>({statDate})),range),false)
})

test('phantom 字体信息只接受 https 的 pddpic 字体地址，并拒绝换行注入',()=>{
  assert.deepEqual(parsePddFontInfo({web_spider_rule:'a'.repeat(24),ttf_url:'https://pfile.pddpic.com/webspider-sdk-api/a.ttf'}),
    {rule:'a'.repeat(24),url:'https://pfile.pddpic.com/webspider-sdk-api/a.ttf'})
  assert.throws(()=>parsePddFontInfo({web_spider_rule:'a'.repeat(24),ttf_url:'https://evil.example/a.ttf'}))
  assert.throws(()=>parsePddFontInfo({web_spider_rule:'a\r\n'+'b'.repeat(24),ttf_url:'https://pfile.pddpic.com/a.ttf'}))
  assert.throws(()=>parsePddFontInfo(null))
})

test('字体映射按 glyph 名称构建，解码只替换映射中的字符',()=>{
  const glyphs:Record<string,{name:string;unicode:number}>= {
    a:{name:'zero',unicode:0xe001}, b:{name:'one',unicode:0xe002},
    c:{name:'two',unicode:0xe003}, d:{name:'three',unicode:0xe004},
    e:{name:'period',unicode:0xe005},
  }
  const map=buildPddFontMap({glyphs:{glyphs}} as unknown as OpenTypeFont)
  assert.equal(map?.['\ue002'],'1')
  assert.equal(decodePddString('\ue001\ue002\ue005',{}),'\ue001\ue002\ue005')
  assert.equal(decodePddString('\ue001\ue002\ue0057',map??{}),'01.7')
})
