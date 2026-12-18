import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as XLSX from '@e965/xlsx'
import { periodRange, summarize, stores, mergeSnapshots, todayShanghai, addDays, type Shift, type Hour, type Store } from '../src/modules/host-performance/roi.ts'
import { readSchedule, readHours } from '../src/modules/host-performance/workbooks.ts'

const [a, b] = stores
const day = '2026-11-30'
const next = '2026-12-01'
const range = periodRange(day, 'day')
function book(sheets: Record<string, unknown[][]>) {
  const workbook = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name)
  }
  return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }))
}
function shift(changes: Partial<Shift> = {}): Shift {
  return { date: day, store: a, person: '小林', startMinute: 600, endMinute: 660, ...changes }
}
function hour(hour: number, cost: number, gmv: number, date = day, store: Store = a): Hour {
  return { store, date, hour, cost, gmv }
}

test('北京时间、周一到周日、闰月、跨年和月末', () => {
  assert.equal(todayShanghai(new Date('2026-11-30T16:01:00Z')), next)
  assert.deepEqual(periodRange('2027-01-03', 'week'), { start: '2026-12-28', end: '2027-01-03' })
  assert.deepEqual(periodRange('2024-02-23', 'month'), { start: '2024-02-01', end: '2024-02-29' })
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.throws(() => periodRange('2026-02-30', 'week'))
})

test('录屏中的多月双列排班结构，只取主播，合并兼职和跨店别名，跳过中控、空班', () => {
  const data = book({
    '旧表': [[null, '2026年11月30日'], ['直播号', a], ['时间安排', '主播', '中控'], ['', '兼职-小林\n23：30至1：00', '其他人 10:00-14:00']],
    '实际月份': [[null, 46357, null, '2026/12/2'], ['主播', '本人'], ['直播号', b + '-6', null, b],
      ['时间安排', '主播', '中控', '主播', '中控'], ['', '10:00-11:00\n小林', '中控 8:00-10:00', '休'],
      ['', '11:00-12:00', '', '小林 25:00-26:00'], ['直播号', a], ['时间安排', '主播', '中控'], ['', '小\u00b7陈 13:00~14:00']],
  })
  const shifts = readSchedule(data)
  assert.equal(shifts.length, 3)
  assert.ok(shifts.some(s => s.person === '小林' && s.date === day && s.startMinute === 1410 && s.endMinute === 1500))
  assert.ok(shifts.some(s => s.date === next && s.store === b && s.person === '小林'))
  assert.ok(shifts.some(s => s.person === '小 陈'))
  assert.throws(() => readSchedule(book({ 空表: [['直播号']] })), /主播班次/)
})

test('小时表跳过说明行，处理 Excel 时间、金额和 CSV，拒绝素材表', () => {
  const xlsx = book({ 明细: [['说明'], ['日期', '时间', '消耗金额', '成交金额'], [46357, 0.5, '￥1,230', 5000]] })
  assert.deepEqual(readHours(xlsx, '明细.xlsx', a), [hour(12, 1230, 5000, next)])
  const csv = new TextEncoder().encode('\uFEFF日期,时段,消耗,GMV,1小时内退款率\r\n2026/11/30,12:00:00,30,300,20%\r\n2026-11-30,12:00-13:00,20,100,10%')
  assert.deepEqual(readHours(csv, '明细.csv', a), [{ ...hour(12, 50, 400), refundRate1h: 0.175 }])
  assert.throws(() => readHours(book({ 素材: [['素材 ID', '消耗', '成交金额']] }), 'aa.xlsx', a), /时段/)
})

test('按相交分钟分摊，夜班归开播日，跨日成交按班次取偶到分', () => {
  const nights = [shift({ startMinute: 1410, endMinute: 1500 })]
  const result = summarize(nights, [hour(23, 4.01, 10.03), hour(0, 8, 50, next)], range)
  const row = result.people[0]
  assert.equal(row.gmv, 55.02)
  assert.equal(row.cost, 10)
  assert.equal(row.matched, 90)
  assert.equal(row.minutes, 90)
  assert.equal(row.roi, 55.02 / 10)
  assert.equal(summarize(nights, [], periodRange(next, 'day')).people.length, 0)
})

test('按人跨店汇总，周与月的 ROI 由金额加总后相除，按店筛选不串店', () => {
  const shifts = [shift(), shift({ date: next, store: b }), shift({ date: next, person: '小张' })]
  const rows = [hour(10, 100, 200), hour(10, 10, 100, next, b), hour(10, 0, 77, next)]
  const report = summarize(shifts, rows, periodRange(next, 'week'))
  assert.equal(report.people.length, 2)
  assert.equal(report.people.find(row => row.person === '小林')!.roi, 300 / 110)
  assert.equal(report.people.find(row => row.person === '小张')!.roi, null)
  assert.equal(report.total.gmv, 377)
  assert.equal(report.total.roi, 377 / 110)
  assert.equal(summarize(shifts, rows, periodRange(next, 'month'), b).total.roi, 10)
  assert.equal(summarize(shifts, rows, range).total.roi, 2)
})

test('缺少小时不伪造零业绩，重叠班次提示，不重复计钱', () => {
  const s = shift({ endMinute: 720 })
  const report = summarize([s, s, shift({ person: '小陆', store: b })], [hour(10, 40, 80)], range)
  assert.equal(report.total.minutes, 180)
  assert.equal(report.total.matched, 60)
  assert.equal(report.people.find(p => p.person === '小陆')?.roi, null)
  assert.equal(report.total.cost, 40)
  const overlap = summarize([s, shift({ person: '小陆' })], [hour(10, 40, 80), hour(11, 60, 150)], range)
  assert.ok(overlap.conflicts > 0)
  assert.equal(overlap.total.cost, 60)
})

test('同店重叠归档只认最新采集，其他月份保留，坏快照不会当 0 使用', () => {
  const snapshot = (collectedAt: string, cost: number, date = day) => ({
    shop: a, date, collectedAt, data: { startDate: date, endDate: date, rows: [{ date, time: '10:00:00', cost, gmv: 50 }] },
  })
  const recent = snapshot('2026-12-01T11:00:00Z', 10)
  const old = snapshot('2026-12-01T09:00:00Z', 3)
  const other = snapshot('2026-12-02T10:00:00Z', 15, next)
  const items = mergeSnapshots([recent, old, other, { ...recent, shop: '无关店铺' }])
  assert.equal(items.length, 2)
  assert.equal(items.find(row => row.date === day)?.cost, 10)
  assert.throws(() => mergeSnapshots([snapshot('2026-12-01T10:00:00Z', NaN)]), /明细/)
})

test('千川返回的未来整点零行与当天已发生的真实零行区别显示', () => {
  const result = mergeSnapshots([{ shop: a, collectedAt: '2026-11-30T02:30:00Z', data: {
    startDate: day, endDate: day, rows: [9, 10, 11].map(value => ({
      date: day, time: String(value).padStart(2, '0') + ':00:00', cost: 0, gmv: 0, refundRate1h: 0,
    })),
  } }])
  assert.deepEqual(result.map(item => item.hour), [9, 10])
  assert.equal(result[0].refundRate1h, 0)
})

test('10 点 10 分的快照不把本小时成交分给 10 点半才开班的主播', () => {
  const data = { startDate: day, endDate: day, rows: [{ date: day, time: '10:00:00', gmv: 200, cost: 20 }] }
  const partial = mergeSnapshots([{ shop: a, collectedAt: '2026-11-30T02:10:00Z', data }])
  const schedule = [shift({endMinute:630}),shift({person:'小周',startMinute:630})]
  const current = summarize(schedule, partial, range)
  assert.equal(current.total.matched, 10)
  assert.equal(current.people[0].gmv, 200)
  assert.equal(current.people[1].matched, 0)
  assert.equal(current.people[1].roi, null)
  const complete = summarize(schedule, mergeSnapshots([{ shop: a, collectedAt: '2026-11-30T03:00:00Z', data }]), range)
  assert.equal(complete.total.matched,60)
  assert.equal(complete.people[0].gmv,100)
})
