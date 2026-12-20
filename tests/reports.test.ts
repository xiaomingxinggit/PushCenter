import assert from 'node:assert/strict'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import * as XLSX from '@e965/xlsx'
import { readRoster, scheduleInfo } from '../src/modules/host-performance/workbooks.ts'
import { periodRange, stores, type Hour } from '../src/modules/host-performance/roi.ts'
import { buildReport, partTimeReport, readColors, storeRows, rollups } from '../src/modules/host-performance/reports.ts'

const month = periodRange('2026-12-12', 'month')
const [a,b] = stores
const day = '2026-12-01'
const hours: Hour[] = [
  { store: a, date: day, hour: 9, cost: 20, gmv: 80 },
  { store: a, date: day, hour: 10, cost: 10, gmv: 70 },
  { store: a, date: day, hour: 11, cost: 40, gmv: 50 },
  { store: b, date: '2026-12-02', hour: 9, cost: 30, gmv: 150 },
]

async function fixture() {
  const workbook = new ExcelJS.Workbook()
  const s = workbook.addWorksheet('26年12月')
  s.addRows([
    [null, day, null, '2026-12-02'],
    ['直播号', a, null, b],
    ['时间安排', '主播', '中控', '主播', '中控'],
    ['', '小林 9:00-10:00', '小吴 9:00-10:00', '兼职-小林 9:00-10:00'],
    ['', '兼职-小林 10:00-11:00', '小吴 10:00-11:00'],
    ['', '兼职-小新 11:00-12:00'],
  ])
  s.getCell('B5').font = { color: { argb: 'FFFF0000' } }
  s.getCell('C5').font = { color: { argb: 'FFFF0000' } }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

test('排班表只承认主播列明确标注的休息日，未排班和中控休息不能替代',async()=>{
  const workbook=new ExcelJS.Workbook()
  workbook.addWorksheet('排班').addRows([
    [null, day, null, '2026-12-02', null, '2026-12-03', null, '2026-12-04'],
    ['直播号', a, null, b, null, a, null, a],
    ['时间安排', '主播', '中控', '主播', '中控', '主播','中控','主播'],
    ['', '小林 9:00-10:00', null, '休息', null, '待定', '休', null],
  ])
  const info=scheduleInfo(new Uint8Array(await workbook.xlsx.writeBuffer()))
  assert.deepEqual(info.restDays,['2026-12-02'])
})

test('全店/分店汇总保留主播和中控双列，成交不重复累加，按天提供合计', async () => {
  const slots = readRoster(await fixture())
  assert.equal(slots.length, 6)
  const lines = storeRows(slots, hours, month, a)
  assert.equal(lines.length, 4)
  assert.deepEqual(lines[0].slice(0, 7), [day, '9:00-10:00', '小林', 1, 80, 20, 4])
  assert.deepEqual(lines[0].slice(9), ['9:00-10:00', '小吴', 1, 80])
  assert.deepEqual(lines[3].slice(0, 1), ['总和'])
  assert.equal(lines[3][4], 200)
  assert.equal(lines[3][7], 200 / 70)
  const summary = rollups(slots, hours, month)
  assert.equal(summary.day.filter(x => x.person === '小林').length, 2)
  assert.equal(summary.week.find(x => x.person === '小林')?.roi, 5)
  assert.equal(summary.month.find(x => x.person === '小林')?.roi, 5)
})

test('兼职按前缀或字体颜色识别，前缀优先，非全职基准单独列出，按角色核算金额', async () => {
  const bytes = await fixture()
  const slots = readRoster(bytes)
  const colors = await readColors(bytes, slots)
  const result = partTimeReport(slots, hours, month, colors)
  assert.equal(result.rows.length, 3)
  assert.equal(result.unmatched.length, 1)
  assert.equal(result.prefixMinutes, 120)
  assert.equal(result.colorMinutes, 60)
  assert.equal(result.rows.find(r => r.cell === 'B5')?.method, '前缀')
  assert.equal(result.rows.find(r => r.cell === 'C5')?.role, '中控')
  assert.equal(result.totalAmount, 290)
  assert.equal(result.rows.find(r => r.cell === 'D4')?.amount, 150)
  assert.equal(result.rows.find(r => r.cell === 'C5')?.summaryAmount, 70)
  assert.equal(result.rows.find(r => r.cell === 'C5')?.summaryRef, a + '!M3')
  assert.equal(result.rows.find(r => r.cell === 'B5')?.hourRefs, '2026-12-01 10:00')
  assert.equal(result.byStore.length, 2)
  assert.equal(result.byStore.find(r => r.store === a)?.minutes, 120)
})

test('同一天多个排班块的主播与中控各自对齐，只在最后输出当日加权总和', async () => {
  const slots = readRoster(await fixture()).filter(s => s.store === a)
  const selected = slots.filter(s => ['B4', 'B5', 'C5'].includes(s.cell)).map(s =>
    ({ ...s, group: s.cell === 'B4' ? '1' : '2' }))
  const rows = storeRows(selected, hours, month, a)
  assert.equal(rows.length, 3)
  assert.equal(rows[0][10],null)
  assert.equal(rows[1][10],'小吴')
  assert.equal(rows[2][7],5)
})

test('导出的 Excel 可回读，含日周月、分店、兼职，空消耗 ROI 留空', async () => {
  const bytes = await fixture()
  const slots = readRoster(bytes)
  const report = await buildReport(slots, hours, month, await readColors(bytes, slots))
  const book = XLSX.read(report, { type: 'array' })
  for (const label of ['按日', '按周', '按月', '全直播间', a, b, '兼职计费']) assert.ok(book.Sheets[label], label)
  const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['按月'], { header: 1 })
  const person = rows.find(row => row.includes('小林'))
  assert.ok(person?.includes(5))
  assert.equal(rows.filter(row => row.includes('小吴')).length, 0)
  assert.equal(book.Sheets['兼职汇总'].A2.v, '全部店铺')
  assert.equal(book.Sheets['兼职汇总'].D2.v, 2)
  assert.equal(book.Sheets['班次明细']['!ref']?.split(':')[1].replace(/\D/g, ''), '5')
})
