import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as XLSX from '@e965/xlsx'
import { saveExport } from '../electron/main/save.ts'
import { hoursCsv, roomWorkbook, storeRows } from '../src/modules/host-performance/reports.ts'
import { stores, summarize, type Hour } from '../src/modules/host-performance/roi.ts'
import { readHours, type Slot } from '../src/modules/host-performance/workbooks.ts'
import { displayRange, stepPeriod } from '../src/modules/host-performance/display.ts'

const [a,b] = stores
const day = '2026-12-01'
const range = { start: day, end: day }
const rows: Hour[] = [
  { store: a, date: day, hour: 10, cost: 10, gmv: 70, refundRate1h: 0.01 },
  { store: a, date: day, hour: 9, cost: 20, gmv: 80 },
  { store: b, date: day, hour: 9, cost: 30, gmv: 150 },
  { store: a, date: '2026-12-02', hour: 2, cost: 50, gmv: 80 },
]

test('按店导出时段 CSV，保留退款率，可以回读且没有附带次日数据', () => {
  const bytes = hoursCsv(rows, range, a)
  const hours = readHours(bytes, '日明细.csv', a)
  assert.deepEqual(hours, [rows[1], rows[0]])
  assert.throws(() => hoursCsv(rows, range, stores[2]), /没有/)
  const live = [{...rows[0], coveredMinutes: 14}]
  assert.deepEqual(readHours(hoursCsv(live, range, a), '小时.csv', a), live)
})

test('桌面导出只写对话框确认的合法文件，取消或选择排班目录不会写入', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pc-save-'))
  try {
    const request = { name: '明细.csv', bytes: hoursCsv(rows, range, a) }
    const target = join(folder, request.name)
    const dir = join(folder, 'pushcenter')
    assert.equal(await saveExport(dir, request, async () => undefined), false)
    await assert.rejects(saveExport(dir, request, async () => join(dir, request.name)), /排班/)
    await assert.rejects(saveExport(dir, { ...request, name: '../a.csv' }, async () => target), /导出/)
    await assert.rejects(saveExport(dir, request, async () => target + '.cmd'), /扩展名/)
    assert.equal(await saveExport(dir, request, async () => target), true)
    assert.deepEqual(new Uint8Array(await readFile(target)), request.bytes)
    const draft = { name: '推送日报_2026-05-02.html', bytes: new TextEncoder().encode('<!doctype html><title>日报</title>') }
    await assert.rejects(saveExport(dir, draft, async () => join(dir, draft.name)), /排班/)
    assert.equal(await saveExport(dir, draft, async (name, ext) => {
      assert.equal(ext, 'html')
      return join(folder, name)
    }), true)
    assert.deepEqual(new Uint8Array(await readFile(join(folder, draft.name))), draft.bytes)
  } finally { await rm(folder, {recursive:true,force:true}) }
})

test('跨月夜班和次日排班重叠时，分店小计与主播合计使用相同范围', async () => {
  const slot: Slot = { date:day,role:'主播',store:a,person:'小林',original:'小林',time:'0:00-1:00',startMinute:0,endMinute:60,
    sheet:'排班',cell:'B3',group:'12' }
  const before = {...slot, person:'小陈',date:'2026-11-30',startMinute:1380,endMinute:1470,group:'11'}
  const source = [{...rows[0], hour:0}]
  const result = storeRows([slot, before], source, range, a)
  assert.equal(result[0][4], 35)
  assert.equal(result[1][4], 35)
  const book = XLSX.read(await roomWorkbook([slot, before], source, range, a))
  assert.equal(book.SheetNames.length,1)
  assert.equal(book.Sheets[book.SheetNames[0]].E3.v,35)
})

test('本月截止今天，历史自然周不截断，前后翻月不因月末跳月', () => {
  assert.deepEqual(displayRange('2026-12-09','month','2026-12-17'),{start:day,end:'2026-12-17'})
  assert.equal(displayRange('2026-12-09','week','2026-12-17').end,'2026-12-13')
  assert.equal(stepPeriod('2026-01-31','month',1),'2026-02-01')
  assert.equal(stepPeriod('2026-03-30','month',-1),'2026-02-01')
})

test('手动导入保留非整点时段，不把后半小时的业绩分给前半小时，CSV 可回读', () => {
  const input = '日期,时段,消耗,GMV,覆盖分钟\n' + day + ',09:30-10:00,10,100,30'
  const read = (csv: string) => readHours(new TextEncoder().encode(csv), '小时明细.csv', a)
  const firstHalf = { store:a, date:day, startMinute:540, endMinute:570, person:'小李' }
  const secondHalf = { ...firstHalf, startMinute:570, endMinute:600, person:'小许' }
  const hours = read(input)
  assert.equal(summarize([firstHalf], hours, range).total.matched, 0)
  assert.equal(summarize([secondHalf], hours, range).total.gmv, 100)
  const pair = read(input + '\n' + day + ',09:00-09:30,2,6,')
  const csv = hoursCsv(pair, range, a)
  const back = readHours(csv, '明细.csv', a)
  assert.equal(summarize([firstHalf], back, range).total.gmv, 6)
  assert.equal(summarize([secondHalf], back, range).total.gmv, 100)
  assert.equal(summarize([firstHalf,secondHalf], back, range).total.matched, 60)
  assert.throws(() => read(input + '\n' + day + ',09:15-09:45,2,6,30'), /重叠/)
  assert.throws(() => read(input.replace('10:00','10:30')), /小时/)
})
