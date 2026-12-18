import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dailyReport } from '../src/modules/host-performance/daily.ts'
import { mergeSnapshots, stores, type Hour } from '../src/modules/host-performance/roi.ts'
import type { Slot } from '../src/modules/host-performance/workbooks.ts'

const date = '2026-05-02'
const [a, b, c] = stores
const shift: Slot = { store:a, role:'主播', date, person:'小林', startMinute:570, endMinute:630,
  time:'09:30-10:30', sheet:'排班', cell:'B3', group:'一', original:'小林' }
const hour: Hour = { store:a, date, hour:9, gmv:80, cost:20 }

test('只汇总各店主播有效排班，半小时按分钟分，排班外高峰和中控不参与任何指标', () => {
  const report = dailyReport([shift, shift, { ...shift, role:'中控', store:b }, { ...shift, store:c, person:'小朱' }], [
    { ...hour, hour:8, gmv:9000 }, hour, { ...hour, hour:10, gmv:40, cost:10 }, { ...hour, hour:11, gmv:6000 },
    { ...hour, store:b, gmv:5000 }, { ...hour, store:c, gmv:0, cost:0 }, { ...hour, store:c, hour:10, gmv:0, cost:0 },
  ], date)
  assert.deepEqual(report.total, { minutes:120, matched:120, cost:15, gmv:60, roi:4 })
  assert.deepEqual(report.hourly, [{hour:9, gmv:40}, {hour:10, gmv:20}])
  assert.deepEqual(report.shops.map(s => s.store), [a, c])
  assert.deepEqual(report.people.map(p => p.roi), [4, null])
  assert.equal(report.shifts, 2)
})

test('跨夜班和相邻日的重叠分钟剔除，未开始的分钟不外推', () => {
  const next = '2026-05-03'
  const night = { ...shift, startMinute:1410, endMinute:1500 }
  const report = dailyReport([night, { ...shift, person:'小陈', date:next, startMinute:0, endMinute:10 }],
    [{...hour, hour:23}, {...hour, date:next, hour:0, coveredMinutes:20}], date)
  assert.equal(report.conflicts, 1)
  assert.deepEqual(report.hourly, [{hour:23, gmv:40}, {hour:24, gmv:40}])
  assert.equal(report.total.matched, 40)
  assert.equal(report.total.gmv, 80)
  assert.equal(report.total.minutes, 90)
})

test('缺数、零消耗和无排班分开处理，不把空记录当成 0 元业绩', () => {
  const empty = dailyReport([], [hour], date)
  assert.equal(empty.shifts, 0)
  assert.deepEqual(empty.hourly, [])
  const absent = dailyReport([shift], [{...hour, hour:7}], date)
  assert.equal(absent.total.matched, 0)
  assert.equal(absent.hourly.length, 0)
  const partial = dailyReport([shift], [hour], date)
  assert.equal(partial.total.matched, 30)
  assert.equal(partial.total.minutes, 60)
  const zero = dailyReport([shift], [{ ...hour, gmv:0, cost:0 }], date)
  assert.equal(zero.total.matched, 30)
  assert.equal(zero.total.roi, null)
  assert.deepEqual(zero.hourly, [{hour:9, gmv:0}])
})

test('整体 ROI 由班内总成交和总消耗计算，多店同一小时合并一次', () => {
  const report = dailyReport([shift, {...shift, person:'小王', store:b}],
    [hour, {...hour, store:b, gmv:30, cost:10}], date)
  assert.equal(report.total.roi, 55 / 15)
  assert.deepEqual(report.hourly, [{hour:9, gmv:55}])
  assert.equal(report.shops.length, 2)
})

test('趋势按班次取偶到分，与排名和总成交逐分一致', () => {
  const first = {...shift, startMinute:540, endMinute:570}
  const second = {...shift, startMinute:570, endMinute:600, person:'小张'}
  const report = dailyReport([first, second], [{...hour, gmv:100.01}], date)
  assert.equal(report.total.gmv, 100)
  assert.deepEqual(report.hourly, [{hour:9, gmv:100}])
})

test('只看实际参与匹配的明细时间，其他日期、其他店和班外记录不能刷新日报时间', () => {
  const latest = '2026-05-03T12:00:00.000Z'
  const original = '2026-05-02T12:00:00.000Z'
  const snapshot = (shop: string, day: string, at: string) => ({
    shop, collectedAt: at,
    data:{startDate:day, endDate:day, rows:[{date:day,time:'09:00:00',gmv:80,cost:20}]},
  })
  const history = mergeSnapshots([snapshot(a, date, original), snapshot(b, date, latest), snapshot(a, '2026-05-03', latest)])
  const report = dailyReport([shift], [...history, {...hour, hour:15, collectedAt:latest}], date)
  assert.equal(report.collectedAt, original)
})

test('组合报告按自然日切分周期首尾的跨夜班，冲突仍按真实分钟剔除', () => {
  const monday = '2026-06-01', sunday = '2026-06-07'
  const night = {...shift, date:'2026-05-31', startMinute:1380, endMinute:1500}
  const overlap = {...shift, date:monday, startMinute:0, endMinute:10, person:'小李'}
  const tail = {...night, date:sunday}
  const rows = [{...hour, date:monday, hour:0, gmv:60}, {...hour, date:sunday, hour:23, gmv:70},
    {...hour, date:'2026-06-08', hour:0, gmv:9000}]
  const weekly = dailyReport([night, night, overlap, tail], rows, monday, sunday, 'calendar')
  assert.equal(weekly.total.gmv,120)
  assert.equal(weekly.total.matched,110)
  assert.equal(weekly.conflicts,2)
  assert.deepEqual(weekly.people[0].details.map(d=>[d.date,d.startMinute,d.endMinute]),[[monday,0,60],[sunday,1380,1440]])
  assert.equal(dailyReport([night], rows, monday, monday, 'calendar').total.gmv,60)
  assert.equal(dailyReport([tail], rows, sunday).total.gmv,9070)
})

test('按自然周期汇总的分时图把周期内跨夜班归到次日同一小时', () => {
  const next = '2026-05-03'
  const midnight = { ...shift, startMinute: 0, endMinute: 60 }
  const night = { ...shift, startMinute: 1380, endMinute: 1500 }
  const rows = [{ ...hour, hour: 0 }, { ...hour, hour: 23 }, { ...hour, date: next, hour: 0, gmv: 60 }]
  const result = dailyReport([midnight, night], rows, date, next, 'calendar')
  assert.deepEqual(result.hourly, [{ hour: 0, gmv: 140 }, { hour: 23, gmv: 80 }])
})
