import { createContext, useContext, type PropsWithChildren } from 'react'
import { intervalLabel, rangeFor, type Period } from '../../center/common.ts'
import { useArchiveSession } from '../use-archive-session.ts'
import { parseVideoBatch } from './model.ts'
import { sameVideo } from './runtime.ts'

const api=window.desktopRuntime?.modules.video
function useSession() {
  return useArchiveSession(api,parseVideoBatch,'视频素材','视频素材数据')
}

const Session=createContext<ReturnType<typeof useSession>|null>(null)

export function VideoProvider({children}:PropsWithChildren) {
  return <Session.Provider value={useSession()}>{children}</Session.Provider>
}

export function useVideo() {
  const data=useContext(Session)
  if (!data) throw new Error('未加载视频组。')
  return data
}

export function useVideoReport(date:string,period:Period) {
  const data=useVideo()
  const {job,busy,loading,error}=data
  const range=rangeFor(date,period)
  const batch=data.find(range)
  const selected=range && sameVideo(job,range)
  const failed=selected && (job?.state==='failed' || job?.state==='stopped')
  function result() {
    if (!range) return {status:'empty',message:'请选择已经结束的自然日或周期。'} as const
    if (busy || loading) return {status:'loading',message:'正在读取千川视频素材。'} as const
    if (error) return {status:'error',message:error} as const
    if (failed) return {status:'error',message:'本次采集未完成，请重新采集后再生成报告。'} as const
    if (!batch) return {status:'empty',message:'请先采集 '+intervalLabel(range)+' 的推商品卡视频素材。'} as const
    return {status:'ready',batch} as const
  }
  return {data,range,batch,selected,failed,report:result()}
}
