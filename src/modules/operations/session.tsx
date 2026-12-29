import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react'
import { clean, type Period, type Range } from '../../center/common.ts'
import { useArchiveSession } from '../use-archive-session.ts'
import { dailyTrade, douyinReport, parseBatch } from './model.ts'
import type { DouyinGoal } from './goals.ts'
import { defaultHighlights, parseHighlights, type DouyinHighlights } from './highlights.ts'
import type { MonthLayout } from './DouyinMessage.tsx'

const api = window.desktopRuntime?.modules.operations
const highlightsKey='pushcenter.douyinHighlights'

function initialHighlights():DouyinHighlights {
  if(api)return defaultHighlights
  try {
    const local=window.localStorage.getItem(highlightsKey)
    return local ? parseHighlights(JSON.parse(local)) : defaultHighlights
  } catch { return defaultHighlights }
}

function useSession() {
  const data=useArchiveSession(api,parseBatch,'三店','运营数据')
  const [monthLayout,setMonthLayout]=useState<MonthLayout>('split')
  const [goals,setGoals]=useState<DouyinGoal[]>([])
  const [goalsLoading,setGoalsLoading]=useState(!!api?.listGoals)
  const [goalError,setGoalError]=useState('')
  const [highlights,setHighlights]=useState(initialHighlights)
  const [highlightsLoading,setHighlightsLoading]=useState(!!api)
  const [highlightsSaving,setHighlightsSaving]=useState(false)
  const [highlightsError,setHighlightsError]=useState('')
  const [refreshSettings,reload]=useState(0)
  useEffect(()=>{
    if(!api?.listGoals)return
    let active=true
    api.listGoals().then(items=>{
      if(active){setGoals(items);setGoalError('')}
    }).catch(e=>{
      if(active)setGoalError('月目标读取失败，请重新读取。'+(e instanceof Error?clean(e.message):''))
    }).finally(()=>{if(active)setGoalsLoading(false)})
    return ()=>{active=false}
  },[refreshSettings])
  useEffect(()=>{
    if(!api)return
    let active=true
    Promise.resolve().then(()=>api.getHighlights()).then(parseHighlights).then(value=>{
      if(active){setHighlights(value);setHighlightsError('')}
    }).catch(e=>{
      if(active)setHighlightsError('抖音指标设置读取失败，请重新读取。'+(e instanceof Error?clean(e.message):''))
    }).finally(()=>{if(active)setHighlightsLoading(false)})
    return ()=>{active=false}
  },[refreshSettings])
  async function saveGoal(input:DouyinGoal){
    const saved=api?await api.saveGoal(input):input
    setGoals(previous=>[saved,...previous.filter(goal=>goal.month!==saved.month)])
  }
  async function saveHighlights(input:DouyinHighlights){
    if(highlightsLoading || highlightsSaving)throw new Error('正在读写抖音指标设置，请稍后重试。')
    const value=parseHighlights(input)
    setHighlightsSaving(true)
    try {
      if(api)setHighlights(parseHighlights(await api.saveHighlights(value)))
      else {
        try { window.localStorage.setItem(highlightsKey,JSON.stringify(value)) }
        catch { throw new Error('无法保存抖音指标设置，请允许浏览器使用本地存储。') }
        setHighlights(value)
      }
      setHighlightsError('')
    } finally { setHighlightsSaving(false) }
  }
  return {
    ...data,goals,goalsLoading,goalError,saveGoal,monthLayout,setMonthLayout,
    highlights,highlightsLoading,highlightsError,saveHighlights,
    douyinSettingsPending:goalsLoading || highlightsLoading || highlightsSaving,
    refresh:()=>{
      data.refresh()
      if(api && !highlightsLoading && !highlightsSaving){
        setGoalsLoading(!!api.listGoals)
        setHighlightsLoading(true)
        reload(n=>n+1)
      }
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
