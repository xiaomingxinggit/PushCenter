import { stores, summarize, total, type Boundary, type Hour } from './roi.ts'
import { addDays } from '../../center/common.ts'
import type { Slot } from './workbooks.ts'

// 跨夜班的尾段不能证明次日排班已齐。无班次的日期必须在原表明确标为休息。
export function requireRosterDate(day:string, shifts:Slot[], restDays:string[]=[]) {
  if (!shifts.some(s=>s.role==='主播' && s.date===day) && !restDays.includes(day)) {
    throw new Error('缺少 '+day+' 的主播排班，请核对排班表。')
  }
}

// 趋势和排名共享同一次按分钟匹配，按班次日统计时保留跨夜时间轴，自然周期内合并同一小时。
export function dailyReport(slots: Slot[], hours: Hour[], date: string, end = date, boundary: Boundary = 'shift') {
  const sales = new Map<number, number>()
  let collectedAt = ''
  const hosts = slots.filter(s => s.role === '主播')
  const first = addDays(date, -1)
  const clipped = boundary === 'calendar' && hosts.some(s => (s.date === first || s.date === end) && s.endMinute > 1440)
  const report = summarize(hosts, hours, { start: date, end }, undefined,
    (hour, amount, source) => {
      const bucket = boundary === 'calendar' ? hour % 24 : hour
      sales.set(bucket, (sales.get(bucket) ?? 0) + amount)
      if (source.collectedAt && (!collectedAt || Date.parse(source.collectedAt) > Date.parse(collectedAt))) {
        collectedAt = source.collectedAt
      }
    }, boundary)
  const details = report.people.flatMap(p => p.details)
  const shops = stores.map(store => ({ store, ...total(details.filter(d => d.store === store)) }))
    .filter(row => row.minutes > 0)
    .sort((a, b) => (b.roi ?? -Infinity) - (a.roi ?? -Infinity) || b.gmv - a.gmv)
  const hourly = Array.from(sales, ([hour, cents]) => ({ hour, gmv: cents / 100 })).sort((a, b) => a.hour - b.hour)
  return { ...report, date, end, clipped, shops, hourly, collectedAt }
}

export type DailyReport = ReturnType<typeof dailyReport>
