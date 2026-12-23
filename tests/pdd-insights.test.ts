import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildPddGoods,buildPddGoodsMetrics,buildPddPromotionMetrics,goodsQuery,pddGoodsFields} from '../electron/main/pdd-insights.ts'
import {parsePddBatch} from '../src/modules/pdd/model.ts'

const range={start:'2026-05-11',end:'2026-05-17'}
// 仅使用虚构店铺、商品及经营数值。
const item={goodsId:10001,goodsName:'示例商品',goodsUv:1000,goodsUvPpr:0.0325,goodsPv:1500,goodsPvPpr:0.05,
  payOrdrAmt:'1200.50',payOrdrAmtPpr:0.125,payOrdrGoodsQty:45,payOrdrGoodsQtyPpr:0.10,
  payOrdrCnt:40,payOrdrCntPpr:0.08,payOrdrUsrCnt:35,payOrdrUsrCntPpr:0.07,
  goodsVcr:'3.50%',goodsVcrPpr:0.04,goodsFavCnt:100,goodsFavCntPpr:0.02,
  ordrVstrRto:'5.00%',ordrVstrRtoPpr:0.03,payOrdrRto:'80.00%',payOrdrRtoPpr:-0.0175,
  imprUsrCnt:'0',imprUsrCntPpr:0}

test('商品明细的请求与页面勾选全部 11 项一致，成交金额排序参数为 8 / 倒序 1',()=>{
  assert.deepEqual(goodsQuery(range,2,'token'),{startDate:range.start,endDate:range.end,queryType:3,
    sortCol:8,sortType:1,pageSize:50,pageNum:2,actVs:1,crawlerInfo:'token'})
  assert.equal(pddGoodsFields.length,11)
  assert.deepEqual(pddGoodsFields.map(([,label])=>label),['商品访客数','商品浏览量','成交金额','成交件数','成交订单数',
    '成交买家数','成交转化率','商品收藏用户数','下单率','成交率','流量损失指数'])
})

test('商品明细保留 11 项指标原值、单位和变化方向',()=>{
  const rows=buildPddGoodsMetrics(item)
  assert.equal(rows.length,11)
  assert.deepEqual(rows[0],{label:'商品访客数',value:'1000',change:'↑ 3.25%'})
  assert.deepEqual(rows[2],{label:'成交金额',value:'1200.50',change:'↑ 12.50%'})
  assert.equal(rows[8].value,'5.00%')
  assert.equal(rows[9].change,'↓ 1.75%')
  assert.deepEqual(rows[10],{label:'流量损失指数',value:'0',change:'持平'})
  assert.throws(()=>buildPddGoodsMetrics({...item,goodsVcr:undefined}),/成交转化率/)
})

test('商品归档校验总数、编号唯一与指标非空',()=>{
  const goods=buildPddGoods(2,[{...item,goodsId:1},{...item,goodsId:2}])
  assert.equal(goods.rows.length,2)
  assert.equal(goods.rows[0].goodsId,'1')
  assert.throws(()=>buildPddGoods(2,[item,item]))
  assert.throws(()=>buildPddGoods(2,[{...item,goodsId:'abc'},item]))
  assert.throws(()=>buildPddGoods(2,[{...item,goodsName:''},item]))
})

test('推广概览按页面 21 项汇总顺序输出，花费/净实际投产比/实际投产比可按键识别',()=>{
  const sum={spend:{unit:'YUAN',value:'100.00',unitCode:1},netGmv:{unit:'YUAN',value:'625.00',unitCode:1},
    orderSpendNetRoi:{unit:'PER_ONE',value:'6.25',unitCode:1},netOrderNum:25,gmv:{unit:'YUAN',value:'750.00',unitCode:1},
    orderSpendRoiUnified:{unit:'PER_ONE',value:'7.50',unitCode:1},ctr:{unit:'PERCENT',value:'5.25',unitCode:100}}
  const rows=buildPddPromotionMetrics(sum)
  assert.deepEqual(rows[0],{key:'spend',label:'花费(元)',category:'总花费数据',value:'100.00',unit:'YUAN'})
  assert.deepEqual(rows[2],{key:'orderSpendNetRoi',label:'净实际投产比',category:'净成交数据',value:'6.25',unit:'PER_ONE'})
  assert.deepEqual(rows[5],{key:'orderSpendRoiUnified',label:'实际投产比',category:'原始成交数据',value:'7.50',unit:'PER_ONE'})
  assert.deepEqual(rows.find(item=>item.key==='ctr'),{key:'ctr',label:'点击率',category:'其他数据',value:'5.25',unit:'PERCENT'})
  assert.deepEqual(rows.map(item=>item.key),['spend','netGmv','orderSpendNetRoi','netOrderNum','gmv','orderSpendRoiUnified','ctr'])
  assert.throws(()=>buildPddPromotionMetrics(null))
})

test('含商品和推广的拼多多归档可往返解析，旧归档不需要这两个字段',()=>{
  const batch={source:'pdd-overview-v1' as const,...range,collectedAt:'2026-05-18T01:00:00Z',shops:[{
    shop:'示例店',trade:[{label:'成交金额',value:'1'}],afterSale:[{label:'成功退款率',value:'1%'}],
    goods:buildPddGoods(1,[item]),promotion:{metrics:buildPddPromotionMetrics({spend:{unit:'YUAN',value:'1'}})}}]}
  const parsed=parsePddBatch(batch,range,['示例店'])
  assert.equal(parsed.shops[0].goods?.rows.length,1)
  assert.equal(parsed.shops[0].promotion?.metrics[0].key,'spend')
  const plain=parsePddBatch({...batch,shops:[{shop:'示例店',trade:[{label:'成交金额',value:'1'}],afterSale:[{label:'成功退款率',value:'1%'}]}]},range,['示例店'])
  assert.equal('goods' in plain.shops[0],false)
  assert.equal('promotion' in plain.shops[0],false)
})
