import {clean,periodRange,periods,todayShanghai,validDay,type Range} from '../../center/common.ts'

export const pddSource='pdd-overview-v1'
export type PddMetric={label:string;value:string;change?:string}
export type PddGoodsRow={goodsId:string;name:string;metrics:PddMetric[]}
export type PddGoods={total:number;rows:PddGoodsRow[]}
export type PddPromotionMetric={key:string;label:string;category?:string;value:string;unit?:string}
export type PddPromotion={metrics:PddPromotionMetric[]}
export type PddShop={shop:string;trade:PddMetric[];afterSale:PddMetric[];goods?:PddGoods;promotion?:PddPromotion}
export type PddBatch=Range & {source:typeof pddSource;collectedAt:string;shops:PddShop[]}

function field(raw:unknown) {
  if (typeof raw!=='string' || raw.length>128 || !clean(raw) || /[\u0000-\u0008]/.test(raw)) {
    throw new Error('拼多多归档中的店名或指标无效。')
  }
  return clean(raw)
}

// 保留原单位、精度、缺失标记和变化值。只存报表字段，不归档原始响应。
function metrics(raw:unknown):PddMetric[] {
  if (!Array.isArray(raw) || !raw.length || raw.length>200) throw new Error('拼多多交易或售后指标不完整。')
  const labels=new Set<string>()
  return raw.map(item=>{
    const label=field(item?.label)
    if (labels.has(label)) throw new Error('拼多多归档中有重复指标。')
    labels.add(label)
    return {label,value:field(item.value),...(item.change===undefined ? {} : {change:field(item.change)})}
  })
}

function goodsName(raw:unknown) {
  if (typeof raw!=='string' || raw.length>256 || !clean(raw)) throw new Error('拼多多商品名称无效。')
  return clean(raw)
}

function goodsData(raw:unknown): PddGoods | undefined {
  if (raw===undefined) return
  const {total,rows}=raw as PddGoods
  if (!Number.isSafeInteger(total) || total<0 || total>10000 || !Array.isArray(rows) || rows.length!==total) {
    throw new Error('拼多多商品明细数量不符。')
  }
  const seen=new Set<string>()
  return {total,rows:rows.map(item=>{
    const goodsId=typeof item?.goodsId==='string' || typeof item?.goodsId==='number' ? String(item.goodsId) : ''
    if (!/^[0-9]{1,32}$/.test(goodsId) || seen.has(goodsId)) throw new Error('拼多多商品编号无效或重复。')
    seen.add(goodsId)
    return {goodsId,name:goodsName(item.name),metrics:metrics(item.metrics)}
  })}
}

function promotionData(raw:unknown): PddPromotion | undefined {
  if (raw===undefined) return
  const {metrics:list}=raw as PddPromotion
  if (!Array.isArray(list) || !list.length || list.length>200) throw new Error('拼多多推广指标不完整。')
  const keys=new Set<string>()
  return {metrics:list.map(item=>{
    if (typeof item?.key!=='string' || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(item.key) || keys.has(item.key)) {
      throw new Error('拼多多推广指标键无效或重复。')
    }
    keys.add(item.key)
    const unit=item.unit===undefined ? undefined : field(item.unit)
    return {key:item.key,label:field(item.label),...(item.category===undefined?{}:{category:field(item.category)}),value:field(item.value),
      ...(unit===undefined?{}:{unit})}
  })}
}

export function parsePddBatch(input:unknown,expected?:Range,names?:string[]):PddBatch {
  const {source,start,end,collectedAt,shops}=(input??{}) as PddBatch
  if (source!==pddSource || typeof start!=='string' || !validDay(start) || start<'2000-01-01' ||
      typeof end!=='string' || !validDay(end) || end>=todayShanghai() ||
      !periods.some(p=>{const r=periodRange(start,p);return r.start===start && r.end===end}) ||
      (expected && (start!==expected.start || end!==expected.end))) {
    throw new Error('请核对拼多多归档来源和完整统计周期。')
  }
  const captured=typeof collectedAt==='string' ? Date.parse(collectedAt) : NaN
  if (!Number.isFinite(captured) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(collectedAt)
    || !validDay(collectedAt.slice(0,10)) || captured>Date.now()+300000 || end>=todayShanghai(new Date(captured))) {
    throw new Error('拼多多归档时间无效。')
  }
  if (!Array.isArray(shops) || !shops.length || shops.length>32) throw new Error('请核对拼多多店铺数量。')
  const rows=new Map<string,PddShop>()
  for (const item of shops) {
    const shop=field(item?.shop)
    if (rows.has(shop)) throw new Error('拼多多归档中有重复店铺。')
    rows.set(shop,{shop,trade:metrics(item.trade),afterSale:metrics(item.afterSale),
      ...(item.goods===undefined?{}:{goods:goodsData(item.goods)}),
      ...(item.promotion===undefined?{}:{promotion:promotionData(item.promotion)})})
  }
  const order=names??[...rows.keys()]
  if (order.length!==rows.size || new Set(order).size!==rows.size || order.some(name=>!rows.has(name))) {
    throw new Error('拼多多归档与当前启用的店铺不符。')
  }
  return {source,start,end,collectedAt,shops:order.map(name=>rows.get(name)!)}
}
