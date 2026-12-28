import trade from '../../../electron/collector/trade-schema.json' with { type:'json' }
import { addDays, calendarDays, clean, periodRange, todayShanghai, validDay, type Period, type Range } from '../../center/common.ts'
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
type ShopRow = Comparison & {
  shop:Shop; indicators:Indicator[]; segments?:Record<Segment,Comparison>
  // 来自同店、同一日期范围的罗盘首页收支概况，金额单位元。旧归档可能没有。
  estimatedCommission?:Metric
}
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
    if (row.estimatedCommission!==undefined) {
      const fee=row.estimatedCommission
      if (fee!==null && (!Number.isFinite(fee) || fee<0 || !Number.isSafeInteger(Math.round(fee*100)) ||
        Math.round(fee*100)/100!==fee)) throw new Error('预估达人佣金金额无效，未保存。')
      result.estimatedCommission=fee
    }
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

function tradeIndex(batches:Batch[],range:Range) {
  return new Map(batches.filter(b=>b.start>=range.start && b.end<=range.end && b.start===b.end && b.source===tradeSource &&
    b.shops.length===shopNames.length && b.shops.every(row=>segmentKeys.every(key=>row.segments?.[key]))).map(b=>[b.start,b]))
}

function tradeDays(byDay:Map<string,Batch>,range:Range) {
  const dates=calendarDays(range)
  const missing=dates.filter(date=>!byDay.has(date))
  return {missing,days:dates.flatMap(date=>byDay.get(date) ?? [])}
}

export function dailyTrade(batches:Batch[],range:Range) {
  return tradeDays(tradeIndex(batches,range),range)
}

export function douyinTrendRanges(end:string) {
  const month={start:end.slice(0,8)+'01',end}
  const last=addDays(month.start,-1)
  const sameDay=last.slice(0,8)+end.slice(8)
  const previous={start:last.slice(0,8)+'01',end:sameDay<last?sameDay:last}
  return {month,previous}
}

function sumMoney(values:(Metric|undefined)[]) {
  let cents=0
  for (const value of values) {
    if (value==null) return null
    cents+=Math.round(value*100)
  }
  return cents/100
}

function douyinMetrics(rows:Values[]) {
  const sum=(field:string)=>sumMoney(rows.map(row=>row[field]))
  const ad=sum('ad_cost'),gmv=sum('income_amt'),gsv=sum('net_income_amt')
  return {ad,gmv,gsv,roi:divide(gmv,ad),netRoi:divide(gsv,ad)}
}
export type DouyinMetrics = ReturnType<typeof douyinMetrics>

function bySegment(days:Batch[]) {
  function group(key:Segment) {
    return shopNames.map((shop,i)=>({shop,...douyinMetrics(days.map(day=>day.shops[i].segments![key].current))}))
  }
  const groups={} as Record<Segment,ReturnType<typeof group>>
  for (const key of segmentKeys) groups[key]=group(key)
  return groups
}

// 首页佣金只对应全店。缺少旧日佣金时，仍按原口径计算成交和 ROI。
function shopMetrics(rows:ShopRow[]) {
  return {
    ...douyinMetrics(rows.map(row=>row.current)),
    estimatedCommission:sumMoney(rows.map(row=>row.estimatedCommission)),
  }
}

function byShop(days:Batch[]) {
  return shopNames.map((_,i)=>shopMetrics(days.map(day=>day.shops[i])))
}

function allShops(days:Batch[]) {
  return shopMetrics(days.flatMap(day=>day.shops))
}

function shifted(range:Range,offset:number) {
  return {start:addDays(range.start,offset),end:addDays(range.end,offset)}
}

function comparisonRange(range:Range,previous:Range,period?:Period) {
  if (!period) {
    if (range.start===range.end) period='day'
    else period=range.start===periodRange(range.end,'week').start?'week':'month'
  }
  if (period==='day') return shifted(range,-1)
  if (period==='week') return shifted(range,-7)
  // 首列固定对齐上月日号，只有整月月报的末列比较整个上月。
  return range.end===periodRange(range.end,'month').end?periodRange(previous.start,'month'):previous
}

export function douyinReport(batches:Batch[],range:Range,period?:Period) {
  const {month,previous}=douyinTrendRanges(range.end)
  const priorWeekStart=addDays(range.start,-7)
  const byDay=tradeIndex(batches,{start:priorWeekStart<previous.start?priorWeekStart:previous.start,end:range.end})
  const {days,missing}=tradeDays(byDay,range)
  if (missing.length || !days.length) throw new Error('缺少 '+(missing[0]??range.start)+' 的三店明细，请先补采。')
  // 全店取不限载体原值。历史缺日只影响相应累计，不以部分天数代替整段。
  const current=tradeDays(byDay,month)
  const prior=tradeDays(byDay,previous)
  const monthDates=calendarDays(month)
  const shops=shopNames.map((shop,i)=>{
    const wholeShop=(day:Batch)=>day.shops[i]
    return {
      shop,
      month:current.missing.length?null:shopMetrics(current.days.map(wholeShop)),
      previous:prior.missing.length?null:shopMetrics(prior.days.map(wholeShop)),
      monthDays:monthDates.map(date=>({date,gmv:byDay.get(date)?.shops[i].current.income_amt??null})),
      days:days.map(day=>({date:day.start,...shopMetrics([wholeShop(day)])})),
      total:shopMetrics(days.map(wholeShop)),
    }
  })
  const trend={month,previous,missing:current.missing,previousMissing:prior.missing,shops}
  const before=byDay.get(addDays(range.end,-1))
  const actual={
    month:current.missing.length?null:allShops(current.days),
    yesterday:allShops([days[days.length-1]]),
    previous:before?allShops([before]):null,
  }

  const baseRange=comparisonRange(range,previous,period)
  const base=tradeDays(byDay,baseRange)
  const comparison={
    range:baseRange,
    shops:base.missing.length?null:byShop(base.days),
    groups:base.missing.length?null:bySegment(base.days),
  }

  const weeks:Batch[][]=[]
  for (const day of days) {
    if (!weeks.length || new Date(day.start).getUTCDay()===1) weeks.push([])
    weeks[weeks.length-1].push(day)
  }
  const parts=weeks.map(week=>{
    const span={start:week[0].start,end:week[week.length-1].end}
    const priorWeek=tradeDays(byDay,shifted(span,-7))
    return {...span,shops:byShop(week),previous:priorWeek.missing.length?null:byShop(priorWeek.days)}
  })
  const collectedAt=days.reduce((latest,b)=>Date.parse(b.collectedAt)>Date.parse(latest)?b.collectedAt:latest,days[0].collectedAt)
  return {...range,groups:bySegment(days),trend,comparison,parts,actual,collectedAt}
}
export type DouyinReport = ReturnType<typeof douyinReport>
