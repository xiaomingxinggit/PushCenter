import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react'
import { clean, type Range } from '../../center/common.ts'
import { parseBatch, type Batch } from './model.ts'
import { inProgress, type Job, type Request } from './runtime.ts'

const api = window.desktopRuntime?.modules.operations
function describe(error: unknown) {
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? clean(error.message) : '读取运营数据失败，请重试。'
}

function useSession() {
  const [batches, setBatches] = useState<Batch[]>([])
  const [unreadable, setUnreadable] = useState<string[]>([])
  const [job, setJob] = useState<Job>()
  const [loading, setLoading] = useState(!!api)
  const [error, setError] = useState('')
  const [controlError, setControlError] = useState('')
  const [reload, setReload] = useState(0)
  const [starting, setStarting] = useState(false)
  const busy = starting || inProgress(job)

  useEffect(() => {
    if (!api) return
    let active = true
    let loaded: string | undefined
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const next = await api!.status()
        if (!active) return
        if (inProgress(next)) {
          loaded = undefined
          setJob(next)
          timer = setTimeout(poll, 550)
        } else {
          const key = JSON.stringify([next.id, next.state, next.message])
          if (loaded !== key) {
            const list = await api!.list()
            if (!active) return
            setBatches(list.batches)
            setUnreadable(list.unreadable)
            setJob(next)
            loaded = key
          }
          // Web 端的定时任务也可在页面打开后从后台启动。
          if (window.desktopRuntime?.localWeb) timer = setTimeout(poll, 4000)
        }
        setError('')
      } catch (e) {
        // 传输异常不代表后台已停止，保留原任务标识和停止按钮。
        if (active) {
          setError(describe(e))
          timer = setTimeout(poll, 1800)
        }
      } finally { if (active) setLoading(false) }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [reload])

  async function control(request?: Request) {
    if (!api || starting) return
    setStarting(true)
    setControlError('')
    try {
      const next = request ? await api.collect(request) : await api.stop(job?.id ?? '')
      setJob(next)
      setError('')
    } catch (e) { setControlError(describe(e)) }
    finally {
      setStarting(false)
      setReload(n => n + 1)
    }
  }

  async function openFile(file: File) {
    if (api) return
    setLoading(true)
    try {
      if (file.size > 256 * 1024) throw new Error('运营归档超过 256 KB。')
      const batch = parseBatch(JSON.parse(await file.text()))
      if (batches.some(b => b.start === batch.start && b.end === batch.end && Date.parse(b.collectedAt) > Date.parse(batch.collectedAt))) {
        throw new Error('已导入较新的三店数据。')
      }
      setBatches(items => [batch, ...items.filter(b => b.start !== batch.start || b.end !== batch.end)])
      setError('')
    } catch (e) { setError(describe(e)) }
    finally { setLoading(false) }
  }

  return {
    desktop: !!api, job, loading, busy, error: error || controlError, unreadable, control, openFile,
    refresh: () => { setControlError(''); setReload(n => n + 1) },
    find: (range: Range | null) => batches.find(b => b.start === range?.start && b.end === range.end),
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
