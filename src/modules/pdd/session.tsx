import { createContext, useContext, type PropsWithChildren } from 'react'
import { addDays, intervalLabel, rangeFor, type Period } from '../../center/common.ts'
import { useArchiveSession } from '../use-archive-session.ts'
import { parsePddBatch, type PddBatch } from './model.ts'
import { samePdd, type PddRequest, type PddJob } from './runtime.ts'

function useSession() {
  return useArchiveSession<PddBatch,PddRequest,PddJob>(window.desktopRuntime?.modules.pdd,parsePddBatch,'拼多多','拼多多经营数据')
}

const Session=createContext<ReturnType<typeof useSession>|null>(null)

export function PddProvider({children}:PropsWithChildren) {
  return <Session.Provider value={useSession()}>{children}</Session.Provider>
}

export function usePdd() {
  const data=useContext(Session)
  if (!data) throw new Error('未加载拼多多工作区。')
  return data
}

export function usePddReport(date:string,period:Period) {
  const data=usePdd()
  const {job,busy,loading,error}=data
  const range=rangeFor(date,period)
  const batch=data.find(range)
  let previous:PddBatch|undefined
  if (period==='day' && batch) {
    const day=addDays(batch.start,-1)
    previous=data.find({start:day,end:day})
  }
  const selected=range && samePdd(job,range)
  const failed=selected && (job?.state==='failed' || job?.state==='stopped')
  function result() {
    if (!range) return {status:'empty',message:'请选择已经结束的自然日或周期。'} as const
    if (busy || loading) return {status:'loading',message:'正在读取拼多多经营数据。'} as const
    if (error) return {status:'error',message:error} as const
    if (failed) return {status:'error',message:'本次采集未完成，请重新采集或导入对应周期的拼多多归档。'} as const
    if (!batch) return {status:'empty',message:'请在拼多多工作区'+(data.desktop?'采集或':'')+'导入 '+intervalLabel(range)+' 的交易与售后数据。'} as const
    return {status:'ready',batch} as const
  }
  return {data,range,batch,previous,selected,failed,report:result()}
}
