import trade from '../../../electron/collector/trade-schema.json' with { type:'json' }
import { calendarDays, clean, todayShanghai, validDay, type Range } from '../../center/common.ts'
import { shopNames } from '../../center/shops.ts'
export { titles, periods, rangeFor } from '../../center/common.ts'

export { shopNames }
export type Shop = typeof shopNames[number]
export const tradeSource = trade.source
export const tradeScopes = trade.scopes
export type TradeScope = keyof typeof tradeScopes
export type Segment = Exclude<TradeScope,'all'>
export const scopeKeys = Object.keys(tradeScopes) as TradeScope[]
export const segmentKeys = scopeKeys.filter(key => key !== 'all')
export type Indicator = {key:string; label:string; unit:'price'|'ratio'|'number'; group:string}
type Metric = number | null
export type Values = Record<string, Metric>
type Comparison = {current:Values; previous:Values}
type ShopRow = Comparison & {shop:Shop; indicators:Indicator[]; segments?:Record<Segment,Comparison>}
export type Batch = Range & {
  source:string
  collectedAt:string
  shops:ShopRow[]
}

function parseIndicators(input:Indicator[]): Indicator[] {
  const bad = new Error('成交概览指标配置无效，请重新采集。')
  if (!Array.isArray(input) || input.length>250) throw bad
  const units = new Map<string,string>()
  const result = input.map(item => {
    const {key, label, unit, group} = item ?? {}
    if (typeof key!=='string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(key) || key in Object.prototype ||
        units.has(key) || !['price','number','ratio'].includes(unit) ||
        typeof label!=='string' || !clean(label) || label.length>100 ||
        typeof group!=='string' || !clean(group) || group.length>60) throw bad
    units.set(key,unit)
    return {key,label:clean(label),unit,group:clean(group)}
  })
  for (const [key,unit] of Object.entries(trade.required)) if (units.get(key)!==unit) throw bad
  return result
}

function parseValues(input:Values,indicators:Indicator[]): Values {
  const result:Values = {}
  for (const {key,unit} of indicators) {
    const v = input?.[key]
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 1000
      || (unit==='number' && /(?:^|_)u?cnt(?:_|$)/.test(key) && (!Number.isSafeInteger(v) || v < 0)))) {
      throw new Error('成交概览指标无效，请重新采集。')
    }
    result[key] = v
  }
  return result
}

function parseComparison(row:Comparison | undefined,indicators:Indicator[],label:string): Comparison {
  if (!row) throw new Error(label + ' 明细缺失，请重新采集。')
  const current = parseValues(row.current,indicators)
  if (Object.keys(trade.required).every(key => current[key] === null)) {
    throw new Error(label + ' 关键指标未出数，未覆盖已有归档。')
  }
  return {current,previous:parseValues(row.previous,indicators)}
}

export function parseBatch(value: unknown, expected?: Range): Batch {
  const { source, start, end, shops, collectedAt } = (value ?? {}) as Batch
  if (source!==tradeSource) throw new Error('仅支持全店成交分析的成交概览归档，请重新采集。')
  if (typeof start !== 'string' || typeof end !== 'string' || !validDay(start) || !validDay(end)
    || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 >= 31
    || (expected && (start !== expected.start || end !== expected.end))
    || typeof collectedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(collectedAt)
    || !Number.isFinite(Date.parse(collectedAt)) || end >= todayShanghai(new Date(collectedAt))) {
    throw new Error('运营归档日期不符或统计周期未结束。')
  }
  if (!Array.isArray(shops) || shops.length !== shopNames.length) throw new Error('运营归档必须包含完整三店数据。')
  const detailed = shops.some(row => row?.segments !== undefined)
  if (detailed && start !== end) throw new Error('成交概览明细仅支持单个自然日。')
  // 仅识别三店结构一致的旧归档。运营可读全店不限，抖音明细必须补采，不能由其他分组推算。
  const legacy = detailed && [
    ['live','video','card','partner'],
    ['live','video','card','partnerLive','partnerVideo','partnerCard'],
  ].some(schema => shops.every(row => {
    const keys = Object.keys(row?.segments ?? {})
    return keys.length===schema.length && schema.every(key=>keys.includes(key))
  }))
  return { source, start, end, collectedAt, shops: shopNames.map(shop => {
    const row = shops.find(item => item?.shop === shop)
    if (!row) throw new Error('运营归档店铺缺失或重复。')
    const indicators = parseIndicators(row.indicators)
    const result:ShopRow = { shop, indicators, ...parseComparison(row,indicators,shop) }
    if (detailed && !legacy) {
      const segments = {} as Record<Segment,Comparison>
      for (const key of segmentKeys) {
        segments[key] = parseComparison(row.segments?.[key],indicators,shop+' '+tradeScopes[key].label)
      }
      result.segments = segments
    }
    return result
  }) }
}

// 日采集入库和定时日报都必须拿到同一次完整的三店十组数据。
export function parseCollection(value: unknown, expected?: Range): Batch {
  const batch=parseBatch(value,expected)
  if (batch.start===batch.end && batch.shops.some(row=>!row.segments)) {
    throw new Error('日采集缺少全店、自营或合作的载体明细，请重新采集三店十组数据。')
  }
  return batch
}

export function divide(a: Metric, b: Metric): Metric {
  return a === null || b === null || b <= 0 ? null : a / b
}

function metrics(row: Values) {
  const {income_amt:gmv, net_income_amt:gsv, ad_cost:ad} = row
  return {
    gmv, gsv, ad, refund:row.refund_amt_pay_time,
    orders:row.pay_cnt, netOrders:row.net_pay_cnt, ticket:row.per_usr_pay_amt,
    refundRate:row.refund_amt_rate, adRate:row.ad_expense_ratio_without_refund,
    totalRate:row.overall_ad_expense_ratio_without_refund,
    roi:divide(gmv, ad), afterRoi:divide(gsv, ad),
  }
}

export function evaluateReport(batch: Batch) {
  if (batch.source!==tradeSource) throw new Error('请重新采集全店成交分析的成交概览。')
  return {
    ...batch,
    shops: batch.shops.map(row => ({ shop: row.shop, values: metrics(row.current), previous: metrics(row.previous) })),
  }
}

export type Report = ReturnType<typeof evaluateReport>

export function dailyTrade(batches:Batch[],range:Range) {
  const byDay=new Map(batches.filter(b=>b.start===b.end && b.source===tradeSource &&
    b.shops.length===shopNames.length && b.shops.every(row=>segmentKeys.every(key=>row.segments?.[key]))).map(b=>[b.start,b]))
  const dates=calendarDays(range)
  const missing=dates.filter(date=>!byDay.has(date))
  return {missing,days:dates.flatMap(date=>byDay.get(date) ?? [])}
}

export function douyinReport(batches:Batch[],range:Range) {
  const {days,missing}=dailyTrade(batches,range)
  if (missing.length || !days.length) throw new Error('缺少 '+(missing[0]??range.start)+' 的三店明细，请先补采。')
  function group(key:Segment) {
    return shopNames.map((shop,i)=>{
      const rows=days.map(day=>day.shops[i].segments![key].current)
      const sum=(field:string)=>{
        let cents=0
        for (const row of rows) {
          if (row[field]==null) return null
          cents+=Math.round(row[field]*100)
        }
        return cents/100
      }
      const ad=sum('ad_cost'),gmv=sum('income_amt'),gsv=sum('net_income_amt')
      return {shop,ad,gmv,gsv,roi:divide(gmv,ad),netRoi:divide(gsv,ad)}
    })
  }
  const groups={} as Record<Segment,ReturnType<typeof group>>
  for (const key of segmentKeys) groups[key]=group(key)
  const collectedAt=days.reduce((latest,b)=>Date.parse(b.collectedAt)>Date.parse(latest)?b.collectedAt:latest,days[0].collectedAt)
  return {...range,groups,collectedAt}
}
export type DouyinReport = ReturnType<typeof douyinReport>
