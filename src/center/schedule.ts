import { addDays, validDay } from './common.ts'
import type { Contact } from '../runtime.ts'

export type DailySettings = { enabled:boolean; time:string; contacts:Contact[]; revision:number }
export type DailySlot = { day:string; reportDate:string; prepareAt:number; sendAt:number }
export type DailyRun = {
  day:string; reportDate:string; phase:'waiting'|'preparing'|'ready'|'sending'|'submitted'|'failed'|'uncertain'|'missed'|'cancelled'
  submitted:number; total:number; message:string; updatedAt:number
}
export type DailyStatus = { settings:DailySettings; next:DailySlot|null; last:DailyRun|null }

export const validTime = (time:unknown):time is string => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
export const windowMs = 10 * 60_000
export function dailySlot(day:string, time:string): DailySlot {
  if (!validDay(day) || !validTime(time)) throw new Error('请检查定时任务的日期和发送时间。')
  const sendAt = Date.parse(day + 'T' + time + ':00+08:00')
  const prepareAt = Math.max(Date.parse(day + 'T00:00:00+08:00'), sendAt - 5 * 60_000)
  return { day, reportDate:addDays(day,-1), prepareAt, sendAt }
}

export function beijingClock(time:number) {
  return new Date(time+8*3600_000).toISOString().slice(11,16)
}
