// 拼多多商家后台数据中心：接口参数、响应口径和 webspider 字体解密。
// 2026-12-23 在已登录商家后台实测；只读取「交易概况」和「售后考核指标」看板数据。
import {addDays, periodRange, type Range} from '../../src/center/common.ts'
import type {PddMetric} from '../../src/modules/pdd/model.ts'
import opentype, {type OpenTypeFont} from 'opentype.js'

export const pddApi = {
  tradeInfo: '/sydney/api/mallTrade/getMallTradeInfo',
  tradeList: '/sydney/api/mallTrade/queryMallTradeList',
  afterSaleInfo: '/sydney/api/saleQuality/querySaleQualityDetailInfo',
  afterSaleList: '/sydney/api/saleQuality/querySaleQualityList',
  font: 'https://api.yangkeduo.com/api/phantom/web/en/ft',
} as const

export type PddTradeQuery =
  | {queryType: 0 | 3 | 4; queryDate: string}
  | {queryType: 7; queryDate: string; startDate: string; endDate: string}

// 与页面时间轴同一口径：日=昨日(0)、周(3)、月(4) 只带 queryDate。
// 实测单日用自定义(7)时 mallFavCntPct 等变化值会与页面不同，所以不能全部用自定义。
export function tradeQuery(range: Range): PddTradeQuery {
  if (range.start === range.end) return {queryType: 0, queryDate: range.end}
  const week = periodRange(range.start, 'week')
  if (week.start === range.start && week.end === range.end) return {queryType: 3, queryDate: range.end}
  const month = periodRange(range.start, 'month')
  if (month.start === range.start && month.end === range.end) return {queryType: 4, queryDate: range.end}
  return {queryType: 7, queryDate: range.end, startDate: range.start, endDate: range.end}
}

// 售后考核指标接口只接受单个 queryDate；周/月取周期结束日的看板快照，不自行汇总。
export function afterSaleQuery(range: Range) {return {queryDate: range.end}}
export function afterSaleListQuery(range: Range) {return {startDate: range.start, endDate: range.end}}

type Wire = Record<string, unknown>
function record(raw: unknown): Wire {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('拼多多看板接口返回格式无效。')
  return raw as Wire
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

export type PddFontInfo = {rule: string; url: string}
// 页面请求拦截里的同款流程：先从 phantom 接口取本次规则和 ttf 地址，再带着规则请求。
export function parsePddFontInfo(raw: unknown): PddFontInfo {
  const data = record(raw)
  const rule = data.web_spider_rule, url = data.ttf_url
  if (typeof rule !== 'string' || rule.length < 16 || rule.length > 4096 || /[\r\n]/.test(rule)) {
    throw new Error('拼多多字体规则无效。')
  }
  if (typeof url !== 'string' || !/^https:\/\/(?:[a-z0-9-]+\.)*pddpic\.com\//i.test(url)) {
    throw new Error('拼多多字体地址无效。')
  }
  return {rule, url}
}

const nameMap: Record<string,string> = {period: '.', zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9'}
const reference = [
  {value: '2', lastX: 0x2c}, {value: '.', lastX: 0x53}, {value: '0', lastX: 0x84},
  {value: '9', lastX: 0x86}, {value: '8', lastX: 0x9b}, {value: '3', lastX: 0xda},
  {value: '4', lastX: 0x153}, {value: '1', lastX: 0x164}, {value: '6', lastX: 0x19e},
  {value: '5', lastX: 0x1d6}, {value: '7', lastX: 0x1fd},
]
function lastXOf(glyph: NonNullable<ReturnType<typeof glyphAt>>): number | null {
  const commands = glyph.path?.commands ?? []
  for (let i = commands.length - 1; i >= 0; i--) if (typeof commands[i].x === 'number') return commands[i].x!
  const points = glyph.points ?? []
  return points.length ? typeof points[points.length - 1].x === 'number' ? points[points.length - 1].x! : null : null
}
function glyphAt(font: OpenTypeFont, key: string) {return font.glyphs.glyphs[key]}

// 字形表映射。优先用 glyph 名称 digit；名称缺失时按原字体横向排布指纹匹配。
export function buildPddFontMap(font: OpenTypeFont): Record<string, string> | null {
  const glyphs = font.glyphs.glyphs
  const keys = Object.keys(glyphs).filter(key => glyphs[key] && typeof glyphs[key].unicode === 'number')
  if (!keys.length) return null
  const byName: Record<string,string> = {}
  for (const key of keys) {
    const glyph = glyphs[key]
    const digit = glyph.name ? nameMap[glyph.name] : ''
    if (digit) byName[String.fromCharCode(glyph.unicode!)] = digit
  }
  if (Object.keys(byName).length === keys.length) return byName
  const entries: Array<{unicode: number; lastX: number}> = []
  for (const key of keys) {
    const glyph = glyphs[key], lastX = lastXOf(glyph)
    if (lastX === null) return null
    entries.push({unicode: glyph.unicode!, lastX})
  }
  if (entries.length !== reference.length) return null
  entries.sort((a, b) => a.lastX - b.lastX)
  const map: Record<string,string> = {}
  for (let i = 0; i < entries.length; i++) {
    if (Math.abs(entries[i].lastX - reference[i].lastX) > 8) return null
    map[String.fromCharCode(entries[i].unicode)] = reference[i].value
  }
  return map
}
export function parsePddFont(buffer: ArrayBuffer | Uint8Array): OpenTypeFont {return opentype.parse(buffer)}

export function decodePddString(value: string, map: Record<string,string>): string {
  if (!value || !map) return value
  return Array.from(value).map(ch => map[ch] ?? ch).join('')
}

// 接口响应里的 PUA 字符用同一字体的 map 还原；非字符串原样保留。
export function decodePddValue<T>(value: T, map: Record<string,string>): T {
  if (typeof value === 'string') return decodePddString(value, map) as T
  if (Array.isArray(value)) return value.map(item => decodePddValue(item, map)) as T
  if (value && typeof value === 'object') {
    const out: Record<string,unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = decodePddValue(item, map)
    return out as T
  }
  return value
}

// 顺序取自交易数据「交易概况」的十张指标卡。
const tradeFields = [
  ['payOrdrAmt', '成交金额'], ['payOrdrCnt', '成交订单数'], ['payOrdrUsrCnt', '成交买家数'],
  ['payUvRto', '成交转化率'], ['payOrdrAup', '客单价'], ['rpayUsrRtoDth', '成交老买家占比'],
  ['mallFavCnt', '店铺关注用户数'], ['sucRfOrdrAmt1d', '退款金额'],
  ['sucRfOrdrCnt1d', '退款单数'], ['uvCfmVal', '平均访客价值'],
] as const

export function buildPddTradeMetrics(raw: unknown): PddMetric[] {
  const data = record(raw)
  const metrics: PddMetric[] = []
  for (const [key, label] of tradeFields) {
    const value = text(data[key])
    if (value === undefined) throw new Error('拼多多交易概况缺少指标：' + label + '。')
    const pct = text(data[key + 'Pct'])
    let change: string | undefined
    if (pct !== undefined) {
      const rised = data[key + 'PctRised']
      change = (typeof rised === 'boolean' ? (rised ? '↑ ' : '↓ ') : '') + pct
    }
    metrics.push({label, value, ...(change === undefined ? {} : {change})})
  }
  return metrics
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}
function thousands(n: number, digits = 0) {
  return n.toLocaleString('en-US', {minimumFractionDigits: digits, maximumFractionDigits: digits})
}
function ratio(n: number) {return (n * 100).toFixed(2) + '%'}
// 页面 Bt/Ft 同款：先按秒四舍五入，再拆成 天/时、时/分、分/秒，不显示零段。
export function pddDuration(days: number): string {
  const seconds = Math.max(0, Math.round(days * 24 * 60 * 60 + 1e-7))
  if (seconds >= 86400) {
    const hours = Math.round(seconds / 3600)
    return Math.floor(hours / 24) + '天' + (hours % 24) + '时'
  }
  if (seconds >= 3600) {
    const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60)
    if (hours >= 24) return '1天0时'
    return hours + '时' + (minutes % 60) + '分'
  }
  if (seconds >= 60) return Math.floor(seconds / 60) + '分' + (seconds % 60) + '秒'
  return seconds + '秒'
}

const afterSaleCounts = [
  ['sucRfOrdrCnt1d', '成功退款订单数'],
  ['dsptRfSucOrdrCnt1m', '纠纷退款数'], ['pltInvlOrdrCnt1m', '介入订单数'], ['qurfOrdCnt1m', '品质退款数'],
] as const
const afterSaleRatios = [
  ['rfSucRto1m', '成功退款率'], ['dsptRfSucRto1m', '纠纷退款率'],
  ['pltInvlOrdrRto1m', '平台介入率'], ['qurfOrdRto1m', '品质退款率'],
] as const
const afterSaleAmounts = [['sucRfOrdrAmt1d', '成功退款金额']] as const
const afterSaleDurations = [
  ['avgSucRfProcTime1m', '平均退款时长'],
  ['avgSlfSucRfProcTime1mMgr', '退货退款自主完结时长'],
  ['avgSlfSucRfProcTime1mMr', '退款自主完结时长'],
] as const
const afterSaleKeys = [...afterSaleCounts, ...afterSaleAmounts, ...afterSaleRatios, ...afterSaleDurations].map(([key]) => key)

export function buildPddAfterSaleMetrics(raw: unknown): PddMetric[] {
  const data = record(raw)
  for (const key of afterSaleKeys) if (data[key] === undefined) {
    throw new Error('拼多多售后考核指标缺少字段：' + key + '。')
  }
  const metric = (label: string, value: string, change?: string): PddMetric =>
    ({label, value, ...(change === undefined ? {} : {change})})
  const rows: PddMetric[] = []
  const count = (key: string) => numberValue(data[key])
  const ratioText = (key: string) => {const n = count(key); return n === null ? '--' : ratio(n)}
  const countText = (key: string) => {const n = count(key); return n === null ? '--' : thousands(Math.round(n))}
  const amountText = (key: string) => {const n = count(key); return n === null ? '--' : thousands(n, 2)}
  const durationText = (key: string) => {const n = count(key); return n === null ? '--' : pddDuration(n)}

  rows.push(metric('成功退款订单数', countText('sucRfOrdrCnt1d')))
  rows.push(metric('成功退款金额', amountText('sucRfOrdrAmt1d')))
  rows.push(metric('成功退款率', ratioText('rfSucRto1m')))
  const disputes = count('dsptRfSucOrdrCnt1m')
  const free = count('freePunishOrder')
  rows.push(metric('纠纷退款数', countText('dsptRfSucOrdrCnt1m'),
    free !== null && free > 0 ? '免罚' + thousands(Math.round(free)) + '笔' : undefined))
  rows.push(metric('纠纷退款率', ratioText('dsptRfSucRto1m')))
  rows.push(metric('介入订单数', countText('pltInvlOrdrCnt1m')))
  rows.push(metric('平台介入率', ratioText('pltInvlOrdrRto1m')))
  rows.push(metric('品质退款数', countText('qurfOrdCnt1m')))
  rows.push(metric('品质退款率', ratioText('qurfOrdRto1m')))
  const lead = count('ssslAvgSucRfProcTime1mPct')
  rows.push(metric('平均退款时长', durationText('avgSucRfProcTime1m'),
    lead === null ? undefined : '领先 ' + ratio(lead) + ' 同行同层'))
  rows.push(metric('退货退款自主完结时长', durationText('avgSlfSucRfProcTime1mMgr')))
  rows.push(metric('退款自主完结时长', durationText('avgSlfSucRfProcTime1mMr')))
  return rows
}

function rangeDays(range: Range): string[] {
  const days: string[] = []
  for (let day = range.start; day <= range.end; day = addDays(day, 1)) {
    days.push(day)
    if (days.length > 370) throw new Error('拼多多统计周期过长。')
  }
  return days
}
function datesFromList(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  return list.map(item => {
    if (!item || typeof item !== 'object') return ''
    const date = (item as Wire).stateDate ?? (item as Wire).statDate
    return typeof date === 'string' ? date : ''
  })
}

// 交易趋势的 dayList 必须包含所选周期的每一天且不能出现晚于区间结束日的数据。
// 实测 queryType=7 的单日查询仍返回结束日前 7 天（用于趋势图），不能要求长度等于 1。
export function tradeDaysMatch(list: unknown, range: Range): boolean {
  const expected = rangeDays(range), dates = datesFromList(list)
  if (!dates.length || dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > range.end)) return false
  const actual = new Set(dates)
  return expected.every(day => actual.has(day))
}
// 售后列表固定返回截至结束日的近 30 日；至少要求包含所选周期内的每一天。
export function afterSaleDaysMatch(list: unknown, range: Range): boolean {
  const actual = new Set(datesFromList(list))
  return rangeDays(range).every(day => actual.has(day))
}
