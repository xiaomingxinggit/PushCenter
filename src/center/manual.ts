import { todayShanghai, validDay, type Range } from './common.ts'

export function manualRangeError({ start, end }: Range, today = todayShanghai(), includeToday = false) {
  if (start && end === '') return '请选择结束日期。'
  if (typeof start !== 'string' || typeof end !== 'string' || !validDay(start) || !validDay(end)) return '请选择有效的采集日期。'
  if (start < '2000-01-01') return '最早可选 2000-01-01。'
  if (start > end) return '结束日期不能早于开始日期。'
  if (includeToday ? end > today : end >= today) return includeToday ? '最晚可选北京时间今天。' : '最晚可选北京时间昨天。'
  if (Date.parse(end) - Date.parse(start) > 30 * 86400000) return '一次最多采集 31 天，请缩短日期范围。'
  return ''
}
