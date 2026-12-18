import { todayShanghai, validDay, type Range } from '../../center/common.ts'
import { shopNames } from '../../center/shops.ts'
export { titles, periods, rangeFor } from '../../center/common.ts'

export { shopNames }
export type Shop = typeof shopNames[number]
const countKeys = ['pay_cnt', 'pay_ucnt', 'net_pay_cnt', 'refund_order_cnt_pay_time',
  'refund_order_cnt_one_hour_pay_time', 'product_click_ucnt'] as const
const fields = [...countKeys, 'income_amt', 'pay_amt', 'per_usr_pay_amt', 'net_income_amt',
  'refund_amt_pay_time', 'rfndsuc_amt_pay_time', 'refund_amt_rate', 'refund_amt_one_hour_pay_time',
  'product_click_pay_ucnt_ratio', 'ad_costed_amt', 'ad_costed_expense_ratio_without_refund',
  'cost_amt', 'overall_ad_costed_expense_ratio_without_refund', 'settlement_amt_pay_time',
  'real_commission', 'shop_serv_amt'] as const
type Field = typeof fields[number]
type Metric = number | null
export type Values = Record<Field, Metric>
export type Batch = Range & { collectedAt: string; shops: { shop: Shop; current: Values; previous: Values }[] }

function parseValues(input: unknown): Values {
  const result = {} as Values
  for (const field of fields) {
    const v = (input as Partial<Values>)?.[field]
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 1000
      || (countKeys.some(key => key === field) && (!Number.isSafeInteger(v) || v < 0)))) {
      throw new Error('罗盘指标无效，请重新采集。')
    }
    result[field] = v
  }
  return result
}

export function parseBatch(value: unknown, expected?: Range): Batch {
  const { start, end, shops, collectedAt } = (value ?? {}) as Batch
  if (typeof start !== 'string' || typeof end !== 'string' || !validDay(start) || !validDay(end)
    || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 >= 31
    || (expected && (start !== expected.start || end !== expected.end))
    || typeof collectedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(collectedAt)
    || !Number.isFinite(Date.parse(collectedAt)) || end >= todayShanghai(new Date(collectedAt))) {
    throw new Error('运营归档日期不符或统计周期未结束。')
  }
  if (!Array.isArray(shops) || shops.length !== shopNames.length) throw new Error('运营归档必须包含完整三店数据。')
  return { start, end, collectedAt, shops: shopNames.map(shop => {
    const row = shops.find(item => item?.shop === shop)
    if (!row) throw new Error('运营归档店铺缺失或重复。')
    const current = parseValues(row.current)
    if ([current.income_amt, current.pay_cnt, current.per_usr_pay_amt, current.ad_costed_amt, current.refund_amt_rate,
      current.ad_costed_expense_ratio_without_refund, current.overall_ad_costed_expense_ratio_without_refund].every(v => v === null)) {
      throw new Error(shop + ' 关键指标未出数，未覆盖已有归档。')
    }
    return { shop, current, previous: parseValues(row.previous) }
  }) }
}

export function divide(a: Metric, b: Metric): Metric {
  return a === null || b === null || b <= 0 ? null : a / b
}

function metrics(row: Values) {
  const { income_amt: gmv, refund_amt_pay_time: refund, ad_costed_amt: ad } = row
  const gsv = gmv === null || refund === null ? null : (Math.round(gmv * 100) - Math.round(refund * 100)) / 100
  return {
    gmv, refund, gsv, ad, cost: row.cost_amt, settlement: row.settlement_amt_pay_time,
    paid: row.pay_amt, paidRefund: row.rfndsuc_amt_pay_time, buyers: row.pay_ucnt, net: row.net_income_amt,
    orders: row.pay_cnt, netOrders: row.net_pay_cnt, ticket: row.per_usr_pay_amt,
    refundRate: row.refund_amt_rate, adRate: row.ad_costed_expense_ratio_without_refund,
    totalRate: row.overall_ad_costed_expense_ratio_without_refund,
    roi: divide(gmv, ad), afterRoi: divide(gsv, ad),
    commission: row.real_commission, service: row.shop_serv_amt,
    clicks: row.product_click_ucnt, clickRate: row.product_click_pay_ucnt_ratio,
  }
}

export function evaluateReport(batch: Batch) {
  return {
    ...batch,
    shops: batch.shops.map(row => ({ shop: row.shop, values: metrics(row.current), previous: metrics(row.previous) })),
  }
}

export type Report = ReturnType<typeof evaluateReport>
