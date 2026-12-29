import {calendarDays,intervalLabel,type Period,type Range} from '../../src/center/common.ts'
import {manualRangeError} from '../../src/center/manual.ts'

// 仅带结束日期的手动请求按日拆分。原有周月报仍按各自的数据口径采集。
export function manualRangeFor(input:{date:string;period:Period;endDate?:string}, Invalid:new (message:string)=>Error=Error) {
  if (!Object.hasOwn(input,'endDate')) return
  const {date,period,endDate}=input
  if (period!=='day' || typeof date!=='string' || typeof endDate!=='string') {
    throw new Invalid('请为手动采集选择有效的起止日期，按日采集。')
  }
  const range={start:date,end:endDate}
  const error=manualRangeError(range)
  if (error) throw new Invalid(error)
  return range
}

export function collectionRanges(range:Range,manualRange?:Range) {
  return manualRange ? calendarDays(manualRange).map(date=>({start:date,end:date})) : [range]
}

export function collectionView<T extends {range?:Range;manualRange?:Range;state:string;message:string}>(job:T) {
  const {range,manualRange}=job
  if (!manualRange || !range) return {...job}
  const days=calendarDays(manualRange)
  const message=job.state==='done' ? intervalLabel(manualRange)+' 已采集并归档 '+days.length+' 天。' :
    '手动采集 '+(days.indexOf(range.start)+1)+'/'+days.length+' '+range.start+' '+job.message
  return {...job,message}
}
