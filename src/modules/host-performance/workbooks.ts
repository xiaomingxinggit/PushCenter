import * as XLSX from '@e965/xlsx'
import { clean, storeOf, validDay, type Hour, type Shift, type Store } from './roi.ts'

export const scheduleName = '全新直播间排班表.xlsx'
export const maxFileSize = 24 * 1024 * 1024
const asText = (value: unknown) => String(value ?? '').replace(/\u3000/g, ' ').trim()

function workbook(bytes: Uint8Array, csv = false) {
  if (!bytes.length || bytes.length > maxFileSize) throw new Error('请选择不超过 24 MB 的非空文件。')
  try {
    if (csv) {
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { text = new TextDecoder('gb18030').decode(bytes) }
      return XLSX.read(text, { type: 'string', raw: true })
    }
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4
    const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf
    if (bytes.length < 128 || (!zip && !ole)) throw new Error()
    return XLSX.read(bytes, { type: 'array', cellHTML: false, cellFormula: false, cellText: false })
  } catch {
    throw new Error('无法读取工作簿，请确认文件完整且未加密。')
  }
}

function grid(book: XLSX.WorkBook, name: string) {
  const sheet = book.Sheets[name]
  if (!sheet?.['!ref']) return []
  const { s, e } = XLSX.utils.decode_range(sheet['!ref'])
  if ((e.c - s.c + 1) * (e.r + 1) > 2_000_000) throw new Error('工作表范围过大，请清理空行或空列。')
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, range: 0, defval: null, blankrows: true, raw: true })
}

function dateOf(value: unknown, book: XLSX.WorkBook) {
  const date = typeof value === 'number'
    ? XLSX.SSF.parse_date_code(value, { date1904: book.Workbook?.WBProps?.date1904 === true })
    : null
  const parts = date ? [date.y, date.m, date.d]
    : asText(value).match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:\D|$)/)?.slice(1)
  if (!parts) return ''
  const day = parts.map(x => String(x).padStart(2, '0')).join('-')
  return validDay(day) ? day : ''
}

const timeRange = /(\d{1,2})\s*[:：]\s*(\d{1,2})\s*[-－–—~～至到]\s*(\d{1,2})\s*[:：]\s*(\d{1,2})/
function readShift(value: unknown) {
  const text = asText(value)
  const match = timeRange.exec(text)
  if (!match) return
  const [h1, m1, h2, m2] = match.slice(1).map(Number)
  const startMinute = h1 * 60 + m1
  let endMinute = h2 * 60 + m2
  if (startMinute > 1440 || endMinute > 1440 || m1 > 59 || m2 > 59) return
  while (endMinute <= startMinute) endMinute += 1440
  const original = clean(text.replace(match[0], ' ').split(/\r?\n/).filter(v => !timeRange.test(v)).join(' ')).normalize('NFKC')
  const person = original.replace(/^兼职[\s_—–~～:：-]*/, '').trim()
  if (!person || /^(休|休息|待定|空班|-+)$/.test(person)) return
  const time = h1 + ':' + String(m1).padStart(2, '0') + '-' + h2 + ':' + String(m2).padStart(2, '0')
  return { person, original, startMinute, endMinute, time }
}

export type Slot = Shift & {
  original: string; time: string; sheet: string; cell: string; group: string; role: '主播' | '中控'
}

export function readRoster(bytes: Uint8Array): Slot[] {
  return rosterFromBook(workbook(bytes))
}

function rosterFromBook(book: XLSX.WorkBook, rest?: Set<string>): Slot[] {
  const shifts: Slot[] = []
  for (const name of book.SheetNames) {
    const rows = grid(book, name)
    if (!rows.length) continue
    const firstColumn = XLSX.utils.decode_range(book.Sheets[name]['!ref']!).s.c
    // 顶部出勤区只用于考勤。直播号下每个日期有主播和中控两列。
    const markers = rows.flatMap((row, i) => asText(row[0]) === '直播号' ? [i] : [])
    for (const [index, marker] of markers.entries()) {
      const end = markers[index + 1] ?? rows.length
      for (let col = 1; col < rows[marker].length; col += 2) {
        const store = storeOf(asText(rows[marker][col]))
        const date = dateOf(rows[0]?.[col], book)
        if (!store || !date || asText(rows[marker + 1]?.[col]) === '中控') continue
        for (let i = marker + 2; i < end; i++) {
          if (rest && /^(休|休息|空班|停播)$/.test(asText(rows[i]?.[col]))) rest.add(date)
          for (const offset of [0, 1]) {
            const shift = readShift(rows[i]?.[col + offset])
            if (!shift) continue
            const cell = XLSX.utils.encode_cell({ r: i, c: firstColumn + col + offset })
            shifts.push({ store, date, ...shift, sheet: name, cell, group: [name, marker, col].join('|'),
              role: offset ? '中控' : '主播' })
          }
        }
      }
    }
  }
  if (!shifts.some(s => s.role === '主播')) throw new Error('没有识别到三家店的主播班次，请检查直播号和排班日期。')
  return shifts
}

export function readSchedule(bytes: Uint8Array) {
  return scheduleInfo(bytes).shifts
}

export function scheduleInfo(bytes: Uint8Array) {
  const book = workbook(bytes)
  const modified = book.Props?.ModifiedDate
  const rest=new Set<string>()
  const shifts=rosterFromBook(book,rest).filter(s => s.role === '主播')
  for (const shift of shifts) rest.delete(shift.date)
  return { shifts, restDays:[...rest],
    modifiedAt: modified instanceof Date && Number.isFinite(modified.getTime()) ? modified.getTime() : null }
}

function intervalOf(value: unknown, line: number) {
  const invalid = new Error('第 ' + line + ' 行的时段无效，请按小时拆分，保留起止分钟。')
  if (typeof value === 'number') {
    if (value > 0 && value < 1) {
      const minutes = Math.round(value * 1440)
      if (Math.abs(value * 1440 - minutes) > 1e-6 || minutes >= 1440) throw invalid
      return { hour: Math.floor(minutes / 60), offset: minutes % 60 }
    }
    if (Number.isInteger(value) && value >= 0 && value < 24) return { hour: value, offset: 0 }
    return
  }
  const time = asText(value).replaceAll('：', ':')
  const match = time.match(/^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T])?([01]?\d|2[0-3])(?::([0-5]\d)(?::([0-5]\d))?)?(?:\s*[-–—~至]\s*(\d{1,2}):([0-5]\d)(?::([0-5]\d))?)?$/)
  if (!match) return
  const hour = Number(match[1]), offset = Number(match[2] ?? 0)
  if (Number(match[3] ?? 0) !== 0) throw invalid
  if (!match[4]) return { hour, offset }
  const h = Number(match[4]), seconds = Number(match[6] ?? 0)
  if (seconds !== 0 && seconds !== 59) throw invalid
  const end = ((hour === 23 && h === 0 ? 24 : h) - hour) * 60 + Number(match[5]) + (seconds === 59 ? 1 : 0)
  if (end <= offset || end > 60) throw invalid
  return { hour, offset, span: end - offset }
}

function amount(value: unknown) {
  const text = asText(value).replace(/[,￥¥\s]/g, '')
  return text ? Number(text) : NaN
}

const aliases = [
  ['日期', 'date'], ['时段', '时间', 'time', 'hour'],
  ['消耗', '消耗金额', '消耗（元）', 'cost', 'spend'],
  ['gmv', '成交金额', '支付金额', '时间段成交'],
  ['1小时内退款率', '1小时退款率', 'refundrate1h'],
  ['覆盖分钟', 'coveredminutes'],
]
export function readHours(bytes: Uint8Array, name: string, store: Store): Hour[] {
  const book = workbook(bytes, /\.csv$/i.test(name))
  const rows = grid(book, book.SheetNames[0])
  let cols: number[] = []
  const start = rows.slice(0, 20).findIndex(row => {
    const headers = row.map(v => asText(v).toLowerCase().replace(/\s/g, ''))
    cols = aliases.map(group => headers.findIndex(header => group.includes(header)))
    return cols.slice(0, 4).every(index => index >= 0)
  })
  if (start < 0) throw new Error('千川小时明细需包含日期、时段、消耗和 GMV。')
  const totals = new Map<string, Hour>()
  const byHour = new Map<string, Hour[]>()
  const refunds = new Map<string, { amount: number; base: number }>()
  for (let i = start + 1; i < rows.length; i++) {
    const [day, time, spend, revenue, refund, duration] = cols.map(index => rows[i][index])
    const date = dateOf(day, book)
    if (!date) continue
    const interval = intervalOf(time, i + 1)
    if (!interval) continue
    const { hour, offset, span } = interval
    const cost = amount(spend), gmv = amount(revenue)
    if (!Number.isFinite(cost) || !Number.isFinite(gmv)) throw new Error('第 ' + (i + 1) + ' 行的消耗或 GMV 无效。')
    const group = date + '|' + hour
    const key = group + '|' + offset
    const covered = asText(duration) ? amount(duration) : span ?? 60
    const previous = totals.get(key)
    if (!Number.isInteger(covered) || covered < 1 || covered > (span ?? 60 - offset) || (previous && (previous.coveredMinutes ?? 60) !== covered)) {
      throw new Error('第 ' + (i + 1) + ' 行的覆盖分钟无效或与同一时段的其他明细不一致。')
    }
    const item: Hour = previous ?? { date, hour, store, gmv: 0, cost: 0 }
    if (!previous) {
      const parts = byHour.get(group) ?? []
      if (parts.some(p => offset < (p.minuteOffset ?? 0) + (p.coveredMinutes ?? 60) && (p.minuteOffset ?? 0) < offset + covered)) {
        throw new Error('第 ' + (i + 1) + ' 行的时段与同小时其他明细重叠。')
      }
      parts.push(item)
      byHour.set(group, parts)
    }
    if (offset) item.minuteOffset = offset
    if (covered < 60) item.coveredMinutes = covered
    item.cost += cost
    item.gmv += gmv
    const text = asText(refund)
    const rate = text.endsWith('%') ? amount(text.slice(0, -1)) / 100 : amount(text)
    if (Number.isFinite(rate)) {
      const ratio = refunds.get(key) ?? { amount: 0, base: 0 }
      ratio.amount += gmv * rate
      ratio.base += gmv
      refunds.set(key, ratio)
      item.refundRate1h = ratio.base ? ratio.amount / ratio.base : rate
    }
    totals.set(key, item)
  }
  if (!totals.size) throw new Error('未找到有效的千川小时明细。')
  return [...totals.values()]
}
