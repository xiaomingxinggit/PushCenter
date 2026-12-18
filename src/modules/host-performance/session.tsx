import { createContext, useContext, type PropsWithChildren } from 'react'
import { useData, type Data } from './use-data.ts'

const Session = createContext<Data | null>(null)

export function HostProvider({ children }: PropsWithChildren) {
  const data = useData()
  return <Session.Provider value={data}>{children}</Session.Provider>
}

export function useHostData() {
  const data = useContext(Session)
  if (!data) throw new Error('未加载主播业绩模块。')
  return data
}
