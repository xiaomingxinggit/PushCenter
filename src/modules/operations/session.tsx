import { createContext, useContext, type PropsWithChildren } from 'react'
import type { Range } from '../../center/common.ts'
import { useArchiveSession } from '../use-archive-session.ts'
import { dailyTrade, douyinReport, parseBatch } from './model.ts'

const api = window.desktopRuntime?.modules.operations
function useSession() {
  const data=useArchiveSession(api,parseBatch,'三店','运营数据')
  return {
    ...data,
    douyin: (range:Range)=>{
      const {missing,days}=dailyTrade(data.batches,range)
      return {missing,report:missing.length?null:douyinReport(days,range)}
    },
  }
}

const Session = createContext<ReturnType<typeof useSession> | null>(null)
export function OperationsProvider({ children }: PropsWithChildren) {
  return <Session.Provider value={useSession()}>{children}</Session.Provider>
}

export function useOperations() {
  const session = useContext(Session)
  if (!session) throw new Error('未加载运营汇总。')
  return session
}
