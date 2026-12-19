import trade from '../../../electron/collector/trade-schema.json' with { type:'json' }
import { clean, todayShanghai, validDay, type Range } from '../../center/common.ts'
import { shopNames } from '../../center/shops.ts'
export { titles, periods, rangeFor } from '../../center/common.ts'

export { shopNames }
export type Shop = typeof shopNames[number]
export const tradeSource = trade.source
export type Indicator = {key:string; label:string; unit:'price'|'ratio'|'number'; group:string}
type Metric = number | null
export type Values = Record<string, Metric>
export type Batch = Range & {
  source:string
  collectedAt:string
  shops:{shop:Shop; indicators:Indicator[]; current:Values; previous:Values}[]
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
  return { source, start, end, collectedAt, shops: shopNames.map(shop => {
    const row = shops.find(item => item?.shop === shop)
    if (!row) throw new Error('运营归档店铺缺失或重复。')
    const indicators = parseIndicators(row.indicators)
    const current = parseValues(row.current,indicators)
    if (Object.keys(trade.required).every(key => current[key] === null)) {
      throw new Error(shop + ' 关键指标未出数，未覆盖已有归档。')
    }
    return { shop, indicators, current, previous:parseValues(row.previous,indicators) }
  }) }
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
