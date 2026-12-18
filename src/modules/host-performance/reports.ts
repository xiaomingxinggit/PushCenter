import type { Workbook, Color } from 'exceljs'
import { addDays, clean, periodRange, stores, summarize, total, type Detail, type Hour, type Period, type Range, type Store } from './roi.ts'
import type { Slot } from './workbooks.ts'

type Lines = (string | number | null)[][]
const round = (n: number) => Math.round(n * 100) / 100
const cellKey = (slot: Slot) => slot.sheet + '!' + slot.cell
const prefix = (slot: Slot) => /^兼职/.test(slot.original)
const within = (date: string, range: Range) => date >= range.start && date <= range.end
const slotKey = (s: Detail | Slot) => [s.store, s.date, s.startMinute, s.endMinute, s.person].join('|')

function fontSignal(color?: Partial<Color> & { indexed?: number }) {
  if (!color) return ''
  const rgb = color.argb?.slice(-6).toUpperCase()
  if (rgb && /^[A-F0-9]{6}$/.test(rgb)) return ['000000', '1F1F1F'].includes(rgb) ? '' : '#' + rgb
  if (color.indexed != null) {
    if ([1, 9].includes(color.indexed)) return '#FFFFFF'
    if (color.indexed >= 2 && color.indexed < 64 && color.indexed !== 8) return '索引 ' + color.indexed
  }
  if (color.theme === 0) return '#FFFFFF'
  return color.theme != null && color.theme >= 2 ? '主题 ' + color.theme : ''
}

export async function readColors(bytes: Uint8Array, slots: Slot[]) {
  const colors = new Map<string, string>()
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(bytes).buffer)
  for (const s of slots) {
    const color = fontSignal(book.getWorksheet(s.sheet)?.getCell(s.cell).font?.color)
    if (color) colors.set(cellKey(s), color)
  }
  return colors
}

function metrics(slots: Slot[], hours: Hour[], range: Range, store?: Store) {
  const result = new Map<string, Detail>()
  for (const role of ['主播', '中控']) {
    const data = summarize(slots.filter(s => s.role === role), hours, range, store)
    for (const person of data.people) {
      for (const d of person.details) result.set(role + slotKey(d), d)
    }
  }
  return (s: Slot) => result.get(s.role + slotKey(s))
}

function hourReferences(hours: Hour[]) {
  const keys = new Map<string, Hour[]>()
  for (const h of hours) {
    const key = h.store + h.date + '|' + h.hour
    const parts = keys.get(key) ?? []
    parts.push(h)
    keys.set(key, parts)
  }
  return (row: Slot) => {
    const refs: string[] = []
    for (let at = Math.floor(row.startMinute / 60); at * 60 < row.endMinute; at++) {
      const day = addDays(row.date, Math.floor(at / 24))
      const hour = at % 24
      for (const h of keys.get(row.store + day + '|' + hour) ?? []) {
        const start = at * 60 + (h.minuteOffset ?? 0)
        if (start < row.endMinute && start + (h.coveredMinutes ?? 60) > row.startMinute) refs.push(day + ' ' + timeLabel(h))
      }
    }
    return refs.join(', ')
  }
}

export function partTimeReport(slots: Slot[], hours: Hour[], range: Range, colors: Map<string, string>, store?: Store) {
  const baseline = new Set(slots.filter(s => !prefix(s) && !colors.has(cellKey(s))).map(s => s.sheet + '|' + s.person))
  const match = metrics(slots, hours, range, store)
  const refs = hourReferences(hours)
  const index = new Map<string, { amount: number | null; ref: string }>()
  for (const shop of store ? [store] : stores) {
    storeRows(slots, hours, range, shop, (slot, line, amount) => {
      const column = slot.role === '主播' ? 'E' : 'M'
      index.set(slot.role + slotKey(slot), { amount, ref: shop + '!' + column + line })
    })
  }
  const unique = new Map<string, Slot>()
  for (const s of slots) {
    if ((store && s.store !== store) || !within(s.date, range) || (!prefix(s) && !colors.has(cellKey(s)))) continue
    const key = s.role + slotKey(s)
    if (!unique.has(key) || prefix(s)) unique.set(key, s)
  }
  const all = Array.from(unique.values(), s => {
    const detail = match(s)
    const summary = index.get(s.role + slotKey(s))
    const minutes = s.endMinute - s.startMinute
    const matched = detail?.matched ?? 0
    return { ...s, minutes, matched, amount: detail?.matched ? detail.gmv : null,
      hourRefs: refs(s), summaryRef: summary?.ref ?? '', summaryAmount: summary?.amount ?? null,
      method: prefix(s) ? '前缀' : '颜色', color: colors.get(cellKey(s)) ?? '',
      baseline: baseline.has(s.sheet + '|' + s.person), partial: matched > 0 && matched < minutes }
  })
  const rows = all.filter(s => s.baseline)
  function byPerson(source: typeof rows) {
    const people = new Map<string, { person: string; minutes: number; anchor: number; control: number; shifts: number;
      prefix: number; color: number; matched: number }>()
    for (const s of source) {
      const item = people.get(s.person) ?? { person: s.person, minutes: 0, anchor: 0, control: 0, shifts: 0, prefix: 0, color: 0, matched: 0 }
      item.minutes += s.minutes
      item[s.role === '主播' ? 'anchor' : 'control'] += s.minutes
      item[s.method === '前缀' ? 'prefix' : 'color'] += s.minutes
      item.matched += s.matched
      item.shifts++
      people.set(s.person, item)
    }
    return [...people.values()].sort((a, b) => b.minutes - a.minutes || a.person.localeCompare(b.person, 'zh'))
  }
  const byStore = stores.flatMap(shop => {
    const source = rows.filter(r => r.store === shop)
    return source.length ? [{ store: shop, minutes: source.reduce((n, r) => n + r.minutes, 0), people: byPerson(source) }] : []
  })
  const duration = (method: string) => rows.reduce((sum, row) => sum + (row.method === method ? row.minutes : 0), 0)
  return { rows, unmatched: all.filter(r => !r.baseline), people: byPerson(rows), byStore,
    prefixMinutes: duration('前缀'), colorMinutes: duration('颜色'),
    totalAmount: rows.some(row => row.amount !== null) ? round(rows.reduce((sum, row) => sum + (row.amount ?? 0), 0)) : null }
}

export const storeHeaders = ['日期', '主播时间', '主播人员', '主播时长', '时间段成交', '时间段消耗', '时间段 ROI', '当天整体 ROI',
  '直播间', '中控时间', '中控人员', '中控时长', '时间段成交']
export function storeRows(slots: Slot[], hours: Hour[], range: Range, store: Store,
  source?: (slot: Slot, line: number, amount: number | null) => void) {
  const match = metrics(slots, hours, range, store)
  const groups = new Map<string, { 主播: Slot[]; 中控: Slot[] }>()
  const known = new Set<string>()
  for (const s of slots) {
    const k = s.role + slotKey(s)
    if (s.store !== store || !within(s.date, range) || known.has(k)) continue
    known.add(k)
    const groupId = s.date + '|' + s.group
    const group = groups.get(groupId) ?? { 主播: [], 中控: [] }
    group[s.role].push(s)
    groups.set(groupId, group)
  }
  const rows: Lines = []
  function cells(s?: Slot) {
    if (!s) return [null, null, null, null]
    const result = match(s)
    const amount = result?.matched ? result.gmv : null
    source?.(s, rows.length + 2, amount)
    return [s.time, s.original, round((s.endMinute - s.startMinute) / 60), amount]
  }
  const groupDate = (g: { 主播: Slot[]; 中控: Slot[] }) => (g.主播[0] ?? g.中控[0]).date
  const ordered = [...groups.values()].sort((a,b) => groupDate(a).localeCompare(groupDate(b)))
  const daily: Detail[] = []
  for (const [index, group] of ordered.entries()) {
    const date = groupDate(group)
    daily.push(...group.主播.map(match).filter((d): d is Detail => !!d))
    for (let i = 0; i < Math.max(group.主播.length, group.中控.length); i++) {
      const host = group.主播[i]
      const detail = host && match(host)
      rows.push([date, ...cells(host), detail?.matched ? detail.cost : null, detail?.roi ?? null, null, store,
        ...cells(group.中控[i])])
    }
    const next = ordered[index + 1]
    if (next && groupDate(next) === date) continue
    const summary = total(daily)
    daily.length = 0
    rows.push(['总和', null, null, round(summary.minutes / 60), summary.matched ? summary.gmv : null,
      summary.matched ? summary.cost : null, null, summary.roi, store])
  }
  return rows
}

export function rollups(slots: Slot[], hours: Hour[], range: Range, store?: Store) {
  const hosts = slots.filter(s => s.role === '主播')
  function group(period: Period) {
    const ranges = new Map<string, Range>()
    for (const s of hosts) {
      if (!within(s.date, range) || (store && store !== s.store)) continue
      const interval = periodRange(s.date, period)
      ranges.set(interval.start, { start: interval.start < range.start ? range.start : interval.start,
        end: interval.end > range.end ? range.end : interval.end })
    }
    return [...ranges.values()].sort((a,b) => a.start.localeCompare(b.start)).flatMap(interval =>
      summarize(hosts, hours, interval, store).people.map(person => ({ ...person, ...interval })))
  }
  return { day: group('day'), week: group('week'), month: group('month') }
}

function sheet(book: Workbook, name: string, headings: string[], widths: number[], rows: Lines, money: number[]) {
  const page = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] })
  page.addRow(headings)
  page.addRows(rows)
  widths.forEach((width, i) => { page.getColumn(i + 1).width = width })
  for (const index of money) page.getColumn(index).numFmt = '#,##0.00;[Red](#,##0.00);0.00'
  page.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headings.length } }
  page.eachRow((row, index) => {
    const header = index === 1
    const subtotal = row.getCell(1).value === '总和'
    row.height = header ? 28 : 22
    row.eachCell({ includeEmpty: true }, cell => {
      cell.font = { name: '微软雅黑', size: 10, bold: header || subtotal, color: { argb: header ? 'FFFFFFFF' : 'FF142344' } }
      cell.alignment = { vertical: 'middle', horizontal: typeof cell.value === 'number' ? 'right' : 'center', indent: 1 }
      if (header || subtotal || index % 2) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: header ? 'FF012FA7' : subtotal ? 'FFE0EAFF' : 'FFF3F6FC' } }
      }
    })
  })
  return page
}

function timeLabel(h: Hour) {
  return String(h.hour).padStart(2, '0') + ':' + String(h.minuteOffset ?? 0).padStart(2, '0')
}

export function hoursCsv(hours: Hour[], range: Range, store: Store) {
  const lines = hours.filter(h => h.store === store && within(h.date, range))
    .sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || (a.minuteOffset ?? 0) - (b.minuteOffset ?? 0))
    .map(h => [h.date, timeLabel(h) + ':00', h.cost, h.gmv, h.refundRate1h, h.coveredMinutes ?? 60].join(','))
  if (!lines.length) throw new Error('该店铺在所选时段没有小时业绩。')
  return new TextEncoder().encode('\uFEFF日期,时段,消耗,GMV,1小时内退款率,覆盖分钟\r\n' + lines.join('\r\n'))
}

function storeSheet(book: Workbook, name: string, rows: Lines) {
  return sheet(book, name, storeHeaders, [16,18,18,13,17,17,15,17,27,18,18,13,17], rows, [4,5,6,7,8,12,13])
}

export async function roomWorkbook(slots: Slot[], hours: Hour[], range: Range, store?: Store) {
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  const rows = (store ? [store] : stores).flatMap(s => storeRows(slots, hours, range, s))
  if (!rows.length) throw new Error('该时段没有直播间排班。')
  storeSheet(book, store ?? '全直播间', rows)
  return new Uint8Array(await book.xlsx.writeBuffer())
}

export async function buildReport(slots: Slot[], hours: Hour[], range: Range, colors: Map<string, string>, store?: Store) {
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  const summaries = rollups(slots, hours, range, store)
  const labels = { day: '按日', week: '按周', month: '按月' }
  for (const key of ['day', 'week', 'month'] as const) {
    const rows = summaries[key].map(r => [r.start, r.end, r.person, r.details.length, round(r.minutes / 60),
      round(r.matched / 60), r.matched ? r.gmv : null, r.matched ? r.cost : null, r.roi,
      !r.matched ? '未匹配' : r.matched < r.minutes ? '部分匹配' : !r.cost ? '零消耗' : '已匹配'])
    sheet(book, labels[key], ['开始日期', '结束日期', '主播', '班次', '排班小时', '匹配小时', '成交金额', '消耗金额', 'ROI', '数据状态'],
      [16,16,18,11,14,14,18,18,13,16], rows, [5,6,7,8,9])
  }
  const selection = store ? [store] : stores
  const byStore = selection.map(s => ({ store: s, rows: storeRows(slots, hours, range, s) }))
  storeSheet(book, '全直播间', byStore.flatMap(group => group.rows))
  for (const group of byStore) storeSheet(book, group.store, group.rows)
  const part = partTimeReport(slots, hours, range, colors, store)
  const personHours = (shop: string, people: typeof part.people) => people.map(p => [shop, p.person, p.shifts,
    ...[p.anchor, p.control, p.minutes, p.prefix, p.color, p.matched].map(minutes => round(minutes / 60))])
  sheet(book, '兼职汇总', ['店铺', '人员', '班次', '主播小时', '中控小时', '兼职总小时', '前缀小时', '颜色小时', '匹配小时'],
    [28,16,11,14,14,14,14,14,14], store ? personHours(store, part.people) :
      [...personHours('全部店铺', part.people), ...part.byStore.flatMap(item => personHours(item.store, item.people))], [4,5,6,7,8,9])
  sheet(book, '兼职计费', ['日期', '店铺', '岗位', '人员', '时间段', '时长', '时段成交', '识别', '字体颜色', '排班来源', '数据状态',
    '分店表成交', '分店表位置', '小时明细时段'],
    [16,27,11,16,18,11,15,11,14,20,21,16,35,48], [...part.rows, ...part.unmatched].map(r =>
      [r.date, r.store, r.role, r.person, r.time, round(r.minutes / 60), r.baseline ? r.amount : null, r.method, r.color,
        clean(cellKey(r)), !r.baseline ? '未匹配全职基准' : r.partial ? '部分匹配' : r.matched ? '已匹配' : '未匹配',
        r.baseline ? r.summaryAmount : null, r.summaryRef, r.hourRefs]), [6,7,12])
  const source = new Map(slots.filter(s => s.role === '主播').map(s => [slotKey(s), s]))
  const refs = hourReferences(hours)
  sheet(book, '班次明细', ['日期', '店铺', '主播', '排班时段', '排班分钟', '匹配分钟', '重叠分钟', '成交金额', '消耗金额', 'ROI',
    '排班来源', '小时明细时段'], [16,27,16,18,14,14,14,16,16,12,20,48], summaries.day.flatMap(p => p.details.map(d => {
      const slot = source.get(slotKey(d))!
      return [d.date, d.store, d.person, slot.time, d.minutes, d.matched, d.conflict, d.matched ? d.gmv : null,
        d.matched ? d.cost : null, d.roi, clean(cellKey(slot)), refs(slot)]
    })), [8,9,10])
  return new Uint8Array(await book.xlsx.writeBuffer())
}
