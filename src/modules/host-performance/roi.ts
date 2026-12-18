import { addDays, validDay, type Range } from '../../center/common.ts'
import { stores } from '../../center/shops.ts'
export { addDays, clean, todayShanghai, validDay, periodRange, type Range, type Period } from '../../center/common.ts'

export { stores }
export type Store = (typeof stores)[number]
export type Shift = { store: Store; person: string; date: string; startMinute: number; endMinute: number }
export type Hour = {
  store: Store; date: string; hour: number; cost: number; gmv: number; refundRate1h?: number
  minuteOffset?: number; coveredMinutes?: number; collectedAt?: string
}
export type Snapshot = {
  shop: string
  collectedAt: string
  data: { startDate: string; endDate: string; rows: { date: string; time: string; cost: number; gmv: number; refundRate1h?: number }[] }
}

export function storeOf(text: string) {
  return stores.find(store => text.trim().startsWith(store))
}

// 不同统计区间可能覆盖同一天。整天选择最新采集，不能把旧版本的行加回来。
export function mergeSnapshots(snapshots: Snapshot[]): Hour[] {
  const latest = new Map<string, { at: number; items: Hour[] }>()
  for (const snapshot of snapshots) {
    const store = storeOf(String(snapshot?.shop ?? ''))
    if (!store) continue
    const at = Date.parse(snapshot.collectedAt)
    const { startDate, endDate, rows } = snapshot.data ?? {}
    const invalid = new Error('本机归档的千川小时明细不完整，请重新采集。')
    if (!Number.isFinite(at) || !validDay(startDate) || !validDay(endDate) || endDate < startDate
      || Date.parse(endDate) - Date.parse(startDate) >= 32 * 86400000 || !Array.isArray(rows)) throw invalid
    const days = new Map<string, Hour[]>()
    for (let day = startDate; day <= endDate; day = addDays(day, 1)) days.set(day, [])
    for (const row of rows) {
      const items = days.get(row?.date)
      if (!items || !/^(?:[01]\d|2[0-3]):00:00$/.test(row.time)
        || !Number.isFinite(row.cost) || !Number.isFinite(row.gmv)) throw invalid
      const hour = Number(row.time.slice(0, 2))
      if (items.some(item => item.hour === hour)) throw invalid
      if (row.refundRate1h !== undefined && !Number.isFinite(row.refundRate1h)) throw invalid
      // 千川会给当天未开始的小时填零，不能把这些占位行当作采集覆盖。
      const since = at - Date.parse(row.date + 'T' + row.time + '+08:00')
      if (since <= 0) continue
      // 当前小时报表已包含正在经过的分钟。只在这些分钟之间分摊，避免提前计给下一班。
      const coveredMinutes = Math.min(60, Math.ceil(since / 60000))
      items.push({ store, date: row.date, hour, gmv: row.gmv, cost: row.cost, refundRate1h: row.refundRate1h,
        collectedAt: snapshot.collectedAt,
        ...(coveredMinutes < 60 ? { coveredMinutes } : {}) })
    }
    for (const [day, items] of days) {
      const key = store + day
      if ((latest.get(key)?.at ?? -Infinity) < at) latest.set(key, { at, items })
    }
  }
  return Array.from(latest.values()).flatMap(group => group.items)
}

// 与 w-assistant 的 shiftValue 一致，分摊到班次后按“分”取偶。
function cents(value: number) {
  const scaled = value * 100
  const low = Math.floor(scaled)
  return Math.abs(scaled - low - 0.5) < 1e-9 ? low + Math.abs(low % 2) : Math.round(scaled)
}

type Amounts = { minutes: number; matched: number; cost: number; gmv: number; roi: number | null }
export type Detail = Shift & Amounts & { conflict: number }
export type Person = Amounts & { person: string; details: Detail[] }

function amounts(minutes: number, matched: number, cost: number, gmv: number): Amounts {
  const result = { minutes, matched, cost: cost / 100, gmv: gmv / 100 }
  return { ...result, roi: cost > 0 ? result.gmv / result.cost : null }
}

export function total(details: Detail[]) {
  let minutes = 0, matched = 0, cost = 0, gmv = 0
  for (const d of details) {
    minutes += d.minutes
    matched += d.matched
    cost += cents(d.cost)
    gmv += cents(d.gmv)
  }
  return amounts(minutes, matched, cost, gmv)
}

export type Boundary = 'shift' | 'calendar'

export function summarize(schedule: Shift[], hours: Hour[], range: Range, store?: Store,
  onMatchedHour?: (hour: number, gmvCents: number, source: Hour) => void, boundary: Boundary = 'shift') {
  const first = addDays(range.start, -1)
  const last = addDays(range.end, 1)
  const selected = (s: Shift | Hour) => (!store || s.store === store) && s.date >= first && s.date <= last
  const byHour = new Map<number, Hour[]>()
  const key = (s: Shift | Hour) => Date.parse(s.date) / 60000 + stores.indexOf(s.store) * 1e9
  for (const row of hours) {
    if (!selected(row)) continue
    const at = key(row) + row.hour * 60
    const parts = byHour.get(at) ?? []
    parts.push(row)
    byHour.set(at, parts)
  }
  // 先按实际日期标记占用。相邻日期的跨夜班也参加冲突检测。
  const unique = new Map<string, Shift>()
  const occupied = new Map<number, number>()
  for (const s of schedule) {
    if (!selected(s)) continue
    const base = key(s)
    const id = [base, s.startMinute, s.endMinute, s.person].join('|')
    if (unique.has(id)) continue
    unique.set(id, s)
    for (let at = base + s.startMinute; at < base + s.endMinute; at++) {
      occupied.set(at, (occupied.get(at) ?? 0) + 1)
    }
  }
  const grouped = new Map<string, Detail[]>()
  const details: Detail[] = []
  let conflicts = 0
  for (const original of unique.values()) {
    let s = original
    // 先在原始班次上查重、标记冲突。双页报告才裁掉自然周期外的分钟。
    if (boundary === 'calendar' && s.endMinute > 1440) {
      if (s.date === first) s = { ...s, date: range.start, startMinute: 0, endMinute: s.endMinute - 1440 }
      else if (s.date === range.end) s = { ...s, endMinute: 1440 }
    }
    if (s.date < range.start || s.date > range.end) continue
    const base = key(s)
    let matched = 0, gmv = 0, cost = 0, conflict = 0
    for (let t = Math.floor(s.startMinute / 60) * 60; t < s.endMinute; t += 60) {
      const start = Math.max(t, s.startMinute)
      const end = Math.min(t + 60, s.endMinute)
      for (let i = start; i < end; i++) {
        if (occupied.get(base + i) !== 1) conflict++
      }
      for (const metric of byHour.get(base + t) ?? []) {
        const from = t + (metric.minuteOffset ?? 0)
        const covered = metric.coveredMinutes ?? 60
        let minutes = 0
        for (let i = Math.max(start, from); i < Math.min(end, from + covered); i++) {
          if (occupied.get(base + i) === 1) minutes++
        }
        if (!minutes) continue
        matched += minutes
        // 以班次累计金额的分值差记入趋势，逐时合计恰好等于该班取偶后的金额。
        const previous = onMatchedHour ? cents(gmv) : 0
        gmv += metric.gmv * (minutes / covered)
        cost += metric.cost * (minutes / covered)
        onMatchedHour?.(t / 60, cents(gmv) - previous, metric)
      }
    }
    if (conflict) conflicts++
    const d = { ...s, conflict, ...amounts(s.endMinute - s.startMinute, matched, cents(cost), cents(gmv)) }
    details.push(d)
    const rows = grouped.get(s.person) ?? []
    rows.push(d)
    grouped.set(s.person, rows)
  }
  const people: Person[] = Array.from(grouped, ([person, rows]) => ({
    person, details: rows.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute), ...total(rows),
  }))
  people.sort((a, b) => (b.roi ?? -Infinity) - (a.roi ?? -Infinity) || b.gmv - a.gmv || a.person.localeCompare(b.person, 'zh'))
  return { total: total(details), people, conflicts, shifts: details.length }
}
