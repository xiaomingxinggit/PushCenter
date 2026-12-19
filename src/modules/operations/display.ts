export { intervalLabel as span } from '../../center/common.ts'
import type { Report } from './model.ts'
import { divide } from './model.ts'
import { money, ratio } from '../host-performance/display.ts'

export const count = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-CN')
export const percent = (n: number | null) => n === null ? '—' : (n * 100).toFixed(2) + '%'
export type ShopStats = Report['shops'][number]

export function comparison(value: number | null, previous: number | null) {
  const current = divide(value, previous)
  if (current === null) return ''
  const change = (current - 1) * 100
  return Math.abs(change) < 0.005 ? '持平' : (change > 0 ? '↑' : '↓') + Math.abs(change).toFixed(2) + '%'
}

export const operating = [
  ['orders', '成交订单数', count], ['netOrders', '净成交订单数', count], ['ticket', '客单价', money],
] as const

export const rates = [
  ['refundRate', '退款率'], ['adRate', '投放费比'], ['totalRate', '综合费比'],
] as const

export const salesDetails = [
  ['refund', '成交退款', money], ['gsv', '净成交金额', money],
] as const

export const promotion = [
  ['ad', '投放消耗', money],
  ['roi', '退前 ROI', ratio], ['afterRoi', '退后 ROI', ratio],
] as const

export const details = [...salesDetails, ...promotion] as const
export const tradeNote = '净成交金额取罗盘原值，投放消耗按店铺绑定统计，两项费比均为剔除退款后的店铺绑定费比。'
