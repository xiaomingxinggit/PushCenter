import {clean,periodRange,periods,todayShanghai,validDay,type Range} from '../../center/common.ts'

export const pddSource='pdd-overview-v1'
export type PddMetric={label:string;value:string;change?:string}
export type PddShop={shop:string;trade:PddMetric[];afterSale:PddMetric[]}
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
    rows.set(shop,{shop,trade:metrics(item.trade),afterSale:metrics(item.afterSale)})
  }
  const order=names??[...rows.keys()]
  if (order.length!==rows.size || new Set(order).size!==rows.size || order.some(name=>!rows.has(name))) {
    throw new Error('拼多多归档与当前启用的店铺不符。')
  }
  return {source,start,end,collectedAt,shops:order.map(name=>rows.get(name)!)}
}
