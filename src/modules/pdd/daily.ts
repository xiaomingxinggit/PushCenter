import { addDays, clean } from '../../center/common.ts'
import type { PddBatch, PddGoods, PddMetric, PddPromotion, PddShop } from './model.ts'

const labels=['成交金额','成交订单数','客单价','退款金额','退款单数']
const promotionFields=[
  ['spend','花费'],['netGmv','净交易额'],['orderSpendNetRoi','净实际投产比'],
  ['netOrderNum','净成交笔数'],['orderSpendRoiUnified','实际投产比'],
] as const
const precision=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
const count=new Intl.NumberFormat('en-US')

function numberOf(metric?:PddMetric) {
  const value=clean(metric?.value??'').replace(/^[￥¥]\s*|\s*(元|单)$/g,'')
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return
  return Number(value.replace(/,/g,''))
}

function rate(rows:Map<string,PddMetric>) {
  const sales=numberOf(rows.get('成交金额'))
  const refund=numberOf(rows.get('退款金额'))
  if (sales && refund!==undefined) return refund/sales*100
}

function delta(value:number,unit:string) {
  const magnitude=precision.format(Math.abs(value))
  return (magnitude==='0.00'?'':value>0?'↑ ':'↓ ')+magnitude+unit
}

function changeOf(current?:PddMetric,previous?:PddMetric) {
  const original=clean(current?.change??'')
  if (/\d|持平/.test(original)) return original
  const now=numberOf(current)
  const before=numberOf(previous)
  if (now!==undefined && before) return delta((now-before)/before*100,'%')
}

// 日报的退款来自同日交易概况，售后考核中的成功退款率统计周期不同。
function summaryMetrics(store:PddShop,prior?:PddShop) {
  const current=new Map(store.trade.map(row=>[row.label,row]))
  if (!current.has('成交金额')) return // 旧版自定义归档仍按原表展示。
  const before=new Map(prior?.trade.map(row=>[row.label,row]))
  const rows=labels.map(label=>{
    const metric=current.get(label)
    return {label,value:clean(metric?.value??'—'),change:changeOf(metric,before.get(label))}
  })
  const today=rate(current)
  const yesterday=rate(before)
  rows.push({label:'退款率',value:today===undefined?'—':precision.format(today)+'%',
    change:today!==undefined && yesterday!==undefined ? delta(today-yesterday,' 个百分点') : undefined})
  return rows
}

function metric(label:string,current?:PddMetric,previous?:PddMetric):PddMetric {
  const value=numberOf(current)
  const format=label==='成交订单数'||label==='净成交笔数' ? count : precision
  return {label,value:value===undefined?clean(current?.value??'—'):format.format(value),change:changeOf(current,previous)}
}

function promotionMetrics(current:PddPromotion,previous?:PddPromotion) {
  return promotionFields.map(([key,label])=>metric(label,
    current.metrics.find(row=>row.key===key),previous?.metrics.find(row=>row.key===key)))
}

function topGoods(goods:PddGoods,previous?:PddGoods) {
  // 导入归档未必有序。只对有效金额排序，同额保留原顺序，不改动归档。
  const ranked=goods.rows.flatMap(row=>{
    const sales=row.metrics.find(item=>item.label==='成交金额')
    const amount=numberOf(sales)
    return amount===undefined?[]:[{row,sales,amount}]
  }).sort((a,b)=>b.amount-a.amount).slice(0,5)
  return ranked.map(({row,sales})=>{
    const prior=previous?.rows.find(item=>item.goodsId===row.goodsId)
    const orders=row.metrics.find(item=>item.label==='成交订单数')
    return {goodsId:row.goodsId,name:clean(row.name),
      sales:metric('成交金额',sales,prior?.metrics.find(item=>item.label==='成交金额')),
      orders:metric('成交订单数',orders,prior?.metrics.find(item=>item.label==='成交订单数'))}
  })
}

export function shopReports(batch:PddBatch,previous?:PddBatch) {
  const daily=batch.start===batch.end
  const prior=daily && previous && previous.start===previous.end && previous.end===addDays(batch.start,-1)
    ? previous.shops : undefined
  return batch.shops.map(store=>{
    const before=prior?.find(item=>item.shop===store.shop)
    return {store,
      summary:daily?summaryMetrics(store,before):undefined,
      promotion:daily && store.promotion ? promotionMetrics(store.promotion,before?.promotion) : undefined,
      goods:daily && store.goods ? topGoods(store.goods,before?.goods) : undefined}
  })
}

export type ShopReport=ReturnType<typeof shopReports>[number]
