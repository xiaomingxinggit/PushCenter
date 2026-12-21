import { addDays, periodRange, periods, validDay, type Period } from './common.ts'
import type { Contact, StudioGroup } from '../runtime.ts'
import type { Picture } from './attachments.ts'

export type DailySettings = {
  id:string; name:string; kind:Picture; period?:Period; enabled:boolean; time:string
  contacts:Contact[]; groups:StudioGroup[]; revision:number
}
export type DailySlot = { day:string; reportDate:string; prepareAt:number; sendAt:number }
export type DailyRun = {
  day:string; reportDate:string; phase:'waiting'|'preparing'|'ready'|'sending'|'submitted'|'failed'|'uncertain'|'missed'|'cancelled'|'stopped'
  submitted:number; total:number; message:string; updatedAt:number; period?:Period
}
export type DailyStatus = { settings:DailySettings; next:DailySlot|null; last:DailyRun|null }

export const validTime = (time:unknown):time is string => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
export const windowMs = 10 * 60_000
export const earliestTime='10:00'
export function dailySlot(day:string, time:string, period:Period='day'): DailySlot {
  if (!validDay(day) || !validTime(time) || !periods.includes(period)) throw new Error('请检查定时任务的日期和发送时间。')
  // 周一、月初只发送刚结束的完整周期。其他日期计算下一次边界，不能提前触发。
  const current=periodRange(day,period)
  if (current.start!==day) day=addDays(current.end,1)
  const sendAt = Date.parse(day + 'T' + (time<earliestTime ? earliestTime : time) + ':00+08:00')
  const prepareAt = Math.max(Date.parse(day + 'T00:00:00+08:00'), sendAt - 5 * 60_000)
  return { day, reportDate:addDays(day,-1), prepareAt, sendAt }
}

export function beijingClock(time:number) {
  return new Date(time+8*3600_000).toISOString().slice(11,16)
}
