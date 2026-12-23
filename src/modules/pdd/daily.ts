import { addDays, clean } from '../../center/common.ts'
import type { PddBatch, PddMetric, PddShop } from './model.ts'

const labels=['成交金额','成交订单数','客单价','退款金额','退款单数']
const precision=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})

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
export function dailyMetrics(batch:PddBatch,store:PddShop,previous?:PddBatch):PddMetric[]|undefined {
  if (batch.start!==batch.end) return
  const current=new Map(store.trade.map(row=>[row.label,row]))
  if (!current.has('成交金额')) return // 旧版自定义归档仍按原表展示。
  const prior=previous && previous.start===previous.end && previous.end===addDays(batch.start,-1)
    ? previous.shops.find(item=>item.shop===store.shop) : undefined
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
