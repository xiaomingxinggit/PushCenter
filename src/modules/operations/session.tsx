import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react'
import { clean, type Period, type Range } from '../../center/common.ts'
import { useArchiveSession } from '../use-archive-session.ts'
import { dailyTrade, douyinReport, parseBatch } from './model.ts'
import type { DouyinGoal } from './goals.ts'
import type { MonthLayout } from './DouyinMessage.tsx'

const api = window.desktopRuntime?.modules.operations
function useSession() {
  const data=useArchiveSession(api,parseBatch,'三店','运营数据')
  const [monthLayout,setMonthLayout]=useState<MonthLayout>('split')
  const [goals,setGoals]=useState<DouyinGoal[]>([])
  const [goalsLoading,setGoalsLoading]=useState(!!api?.listGoals)
  const [goalError,setGoalError]=useState('')
  const [refreshGoals,reload]=useState(0)
  useEffect(()=>{
    if(!api?.listGoals)return
    let active=true
    api.listGoals().then(items=>{
      if(active){setGoals(items);setGoalError('')}
    }).catch(e=>{
      if(active)setGoalError('月目标读取失败，请重新读取。'+(e instanceof Error?clean(e.message):''))
    }).finally(()=>{if(active)setGoalsLoading(false)})
    return ()=>{active=false}
  },[refreshGoals])
  async function saveGoal(input:DouyinGoal){
    const saved=api?await api.saveGoal(input):input
    setGoals(previous=>[saved,...previous.filter(goal=>goal.month!==saved.month)])
  }
  return {
    ...data,goals,goalsLoading,goalError,saveGoal,monthLayout,setMonthLayout,
    refresh:()=>{
      data.refresh()
      if(api?.listGoals){setGoalsLoading(true);reload(n=>n+1)}
    },
    douyin: (range:Range,period:Period)=>{
      const {missing}=dailyTrade(data.batches,range)
      const goal=goals.find(item=>item.month===range.end.slice(0,7))
      return {missing,goal,report:missing.length?null:douyinReport(data.batches,range,period)}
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
