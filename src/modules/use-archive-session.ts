import { useEffect, useState } from 'react'
import { clean, type Range } from '../center/common.ts'
import { inProgress, type Job as ArchiveJob } from './operations/runtime.ts'

type ArchiveApi<Batch,Request,Job> = {
  list():Promise<{batches:Batch[];unreadable:string[]}>
  status():Promise<Job>
  collect(request:Request):Promise<Job>
  stop(id:string):Promise<Job>
  importBatch?(batch:Batch):Promise<void>
}

function describe(error: unknown, fallback:string) {
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? clean(error.message) : '读取'+fallback+'失败，请重试。'
}

export function useArchiveSession<Batch extends Range & {collectedAt:string}, Request, Job extends ArchiveJob>(
  api:ArchiveApi<Batch,Request,Job>|undefined, parseBatch:(raw:unknown)=>Batch, label:string, fallback:string,
) {
  const [batches, setBatches] = useState<Batch[]>([])
  const [unreadable, setUnreadable] = useState<string[]>([])
  const [job, setJob] = useState<Job>()
  const [loading, setLoading] = useState(!!api)
  const [error, setError] = useState('')
  const [controlError, setControlError] = useState('')
  const [reload, setReload] = useState(0)
  const [starting, setStarting] = useState(false)
  const [importing, setImporting] = useState(false)
  const busy = starting || inProgress(job)

  useEffect(() => {
    if (!api || importing) return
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
          // 定时任务可以在前台空闲时启动。
          if (window.desktopRuntime?.dailyTasks) timer = setTimeout(poll, 4000)
        }
        setError('')
      } catch (e) {
        // 传输异常不代表后台已停止，保留原任务标识和停止按钮。
        if (active) {
          setError(describe(e,fallback))
          timer = setTimeout(poll, 1800)
        }
      } finally { if (active) setLoading(false) }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [api, fallback, reload, importing])

  async function control(request?: Request) {
    if (!api || starting) return
    setStarting(true)
    setControlError('')
    try {
      const next = request ? await api.collect(request) : await api.stop(job?.id ?? '')
      setJob(next)
      setError('')
    } catch (e) { setControlError(describe(e,fallback)) }
    finally {
      setStarting(false)
      setReload(n => n + 1)
    }
  }

  async function openFile(file: File) {
    if (api && (!api.importBatch || loading || busy || importing)) return
    setImporting(true)
    setControlError('')
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error(label+'归档超过 2 MB。')
      const batch = parseBatch(JSON.parse((await file.text()).replace(/^\uFEFF/,'')))
      if (batches.some(b => b.start === batch.start && b.end === batch.end && Date.parse(b.collectedAt) > Date.parse(batch.collectedAt))) {
        throw new Error('已导入较新的'+label+'数据。')
      }
      if (api?.importBatch) {
        await api.importBatch(batch)
        // 主进程按本机店铺清单核验和排序，重新读取归档后才允许预览。
        setLoading(true)
        setReload(n => n + 1)
      } else setBatches(items => [batch, ...items.filter(b => b.start !== batch.start || b.end !== batch.end)])
      setError('')
      return batch
    } catch (e) {
      const message=e instanceof SyntaxError ? '请选择有效的'+label+' JSON 归档。' : describe(e,fallback)
      if (api) setControlError(message)
      else setError(message)
    } finally { setImporting(false) }
  }

  return {
    desktop: !!api, batches, job, loading:loading || importing, busy, error: error || controlError, unreadable, control, openFile,
    refresh: () => { setControlError(''); setReload(n => n + 1) },
    find: (range: Range | null) => batches.find(b => b.start === range?.start && b.end === range.end),
  }
}
