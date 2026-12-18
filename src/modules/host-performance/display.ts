import { addDays, periodRange, todayShanghai, type Period, type Range } from './roi.ts'

const monetary = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export const money = (n: number | null) => n === null ? '—' : monetary.format(n)
export const ratio = (n: number | null) => n === null ? '—' : n.toFixed(2)
export const duration = (minutes: number) => Number((minutes / 60).toFixed(2)) + ' h'
export { shortStore } from '../../center/shops.ts'
export const timeStamp = (iso: string) => iso ? timestamp.format(new Date(iso)) : '暂无记录'
export const clock = (t: number) => (t >= 1440 ? '次日 ' : '') +
  String(Math.floor(t / 60) % 24).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0')

export function displayRange(date: string, period: Period, today = todayShanghai()): Range {
  const range = periodRange(date, period)
  if (range.start <= today && range.end > today) range.end = today
  return range
}

export function stepPeriod(date: string, period: Period, direction: -1 | 1) {
  const { start, end } = periodRange(date, period)
  const value = addDays(direction === -1 ? start : end, direction)
  return periodRange(value, period).start
}
