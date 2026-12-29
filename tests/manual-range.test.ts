import assert from 'node:assert/strict'
import test from 'node:test'
import { manualRangeError } from '../src/center/manual.ts'

test('手动采集含首尾两日，允许跨月、闰日和完整的 31 天', () => {
  const check = (start:string, end:string) => manualRangeError({start,end}, '2024-03-02')
  assert.equal(check('2024-02-29', '2024-02-29'), '')
  assert.equal(check('2024-01-31', '2024-03-01'), '')
  assert.match(check('2024-01-30', '2024-03-01'), /31 天/)
  assert.match(check('2024-03-01', '2024-02-29'), /结束日期/)
  assert.match(check('2024-02-29', ''), /选择结束日期/)
  for (const day of ['', '2023-02-29', '1999-12-31', '2024-03-02', '2024-03-03']) {
    assert.ok(check(day, day))
  }
})

test('主播可采今天，其他来源只采已结束的自然日', () => {
  const today = '2026-12-01'
  const range = {start:'2026-11-30',end:today}
  assert.match(manualRangeError(range, today), /昨天/)
  assert.equal(manualRangeError(range, today, true), '')
  assert.match(manualRangeError({...range,end:'2026-12-02'}, today, true), /今天/)
})
