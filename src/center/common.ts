export const clean = (text: string) => text.replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim()

export function todayShanghai(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10)
}

export function validDay(value: string) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value
}

export function addDays(value: string, delta: number) {
  return new Date(Date.parse(value) + delta * 86400000).toISOString().slice(0, 10)
}

export type Period = 'day' | 'week' | 'month'
export type Range = { start: string; end: string }

export function periodRange(value: string, period: Period): Range {
  if (!validDay(value)) throw new Error('请选择有效日期。')
  const date = new Date(value)
  if (period === 'week') {
    const start = addDays(value, -(date.getUTCDay() + 6) % 7)
    return { start, end: addDays(start, 6) }
  }
  if (period === 'month') {
    date.setUTCMonth(date.getUTCMonth() + 1, 0)
    return { start: value.slice(0, 7) + '-01', end: date.toISOString().slice(0, 10) }
  }
  return { start: value, end: value }
}

export const titles = { day: '日报', week: '周报', month: '月报' } as const
export const periods = Object.keys(titles) as Period[]

export function rangeFor(date: string, period: Period, today = todayShanghai()): Range | null {
  if (!validDay(date) || !periods.includes(period) || date > today) return null
  const range = periodRange(date, period)
  if (range.end < today) return range
  return period==='day' ? null : periodRange(addDays(range.start,-1),period)
}

// 抖音手动周月报按自然日归档，可看到昨天。周一或月初当天仍显示刚结束的周期。
export function douyinRange(date: string, period: Period, today = todayShanghai()): Range | null {
  const range = rangeFor(date, period, today)
  if (!range || period === 'day') return range
  const end = addDays(today, -1)
  const { start } = periodRange(end, period)
  return date >= start ? { start, end } : range
}

export function calendarDays({start,end}: Range) {
  const days:string[]=[]
  for (let day=start; day<=end; day=addDays(day,1)) days.push(day)
  return days
}

export function intervalLabel({start,end}: Range) {
  return start === end ? start : start + ' 至 ' + end
}
