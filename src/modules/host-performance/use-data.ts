import { useEffect, useMemo, useRef, useState } from 'react'
import { clean, type Hour, type Range, type Store } from './roi.ts'
import { maxFileSize, readHours, readRoster, scheduleName, type Slot } from './workbooks.ts'
import { readColors, buildReport, roomWorkbook, hoursCsv } from './reports.ts'
import { saveFile } from '../../center/save.ts'
import type { Collection, CollectionRange, Connection, ConnectionPatch, HourResult, ScheduleResult } from './runtime.ts'

const api = window.desktopRuntime?.modules.hostPerformance
type SourceKey = 'roster' | 'archive' | 'collection' | Store
type LocalFile = { name: string; rows: Hour[] }
type Roster = { name: string; slots: Slot[]; at: string; manual: boolean; sameContent?: boolean }
const empty: Roster = { name: '', slots: [], at: '', manual: false }

function describe(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  return /[\u4e00-\u9fff]/.test(message) ? clean(message) : '操作未完成，请检查文件或本地连接。'
}

export function useData() {
  const [archive, setArchive] = useState<HourResult>({ hours: [], collectedAt: '' })
  const [source, setRoster] = useState(empty)
  const [sheet, setSheet] = useState('')
  const sheets = useMemo(() => [...new Set(source.slots.map(s => s.sheet))], [source])
  const roster = useMemo(() => sheet ? { ...source, slots: source.slots.filter(s => s.sheet === sheet) } : source, [source, sheet])
  const [files, setFiles] = useState<Partial<Record<Store, LocalFile>>>({})
  const [colors, setColors] = useState(new Map<string, string>())
  const [colorWarning, setColorWarning] = useState('')
  const [state, setState] = useState<Collection>()
  const [connection, setConnection] = useState<Connection>()
  const [busy, setBusy] = useState(api ? '正在读取本机数据' : '')
  const [syncing, setSyncing] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [failedSources, setFailedSources] = useState<Partial<Record<SourceKey, boolean>>>({})
  const locked = useRef(false)
  const running = state?.state === 'running' || state?.state === 'stopping'
  const pending = running || state?.state === 'paused'
  const hours = useMemo(() => [
    ...archive.hours.filter(h => !files[h.store]), ...Object.values(files).flatMap(f => f?.rows ?? []),
  ], [archive, files])

  // 界面提示可以收起，但旧数据的标记必须保留，直到对应的来源成功刷新。
  async function replaceSource<T>(key: SourceKey, load: () => Promise<T>) {
    try {
      const result = await load()
      setFailedSources(current => current[key] ? { ...current, [key]: false } : current)
      return result
    } catch (e) {
      setFailedSources(current => ({ ...current, [key]: true }))
      throw e
    }
  }

  async function loadRoster(source: Pick<ScheduleResult, 'bytes' | 'downloadedAt' | 'sameContent'>, filename?: string) {
    const slots = readRoster(source.bytes)
    try {
      setColors(await readColors(source.bytes, slots))
      setColorWarning('')
    } catch {
      setColors(new Map())
      setColorWarning('未读到字体颜色，兼职仅按姓名前缀识别。')
    }
    setSheet('')
    setRoster({ slots, name: filename ? clean(filename) : scheduleName, at: source.downloadedAt, manual: !!filename,
      sameContent: source.sameContent })
  }

  useEffect(() => {
    if (!api) return
    let active = true
    const off = api.onProgress(status => { if (active) setBusy(clean(status)) })
    async function open() {
      if (!api) return
      const results = await Promise.allSettled([
        api.savedSchedule().then(saved => active && saved ? loadRoster(saved) : undefined),
        api.loadHours().then(data => { if (active) setArchive(data) }),
        api.connection?.().then(data => { if (active) setConnection(data) }),
        api.collectionStatus().then(data => { if (active) setState(data) }),
      ])
      if (!active) return
      setError(results.flatMap(result => result.status === 'rejected' ? [describe(result.reason)] : []).join(' '))
      setBusy('')
    }
    void open()
    return () => { active = false; off() }
  }, [])

  useEffect(() => {
    if (!api || !state || (!running && !window.desktopRuntime?.dailyTasks)) return
    let active = true
    let timer: number
    async function check() {
      if (!api || !state) return
      try {
        const next = await api.collectionStatus()
        if (!active) return
        if (!running && (locked.current || (next.id===state.id && next.state===state.state))) {
          timer=window.setTimeout(check,4000)
          return
        }
        // 后台的排班同步可能在两次轮询之间已完成。不要覆盖用户手动导入的文件。
        if (!next.syncing && !roster.manual && (state.syncing || state.id!==next.id)) {
          try {
            await replaceSource('roster', async () => {
              const saved = await api.savedSchedule()
              if (saved && active) await loadRoster(saved)
            })
          } catch (e) { if (active) setError(describe(e)) }
        }
        if (next.completed !== state?.completed || !['running', 'stopping'].includes(next.state)) {
          try {
            const data = await api.loadHours()
            if (active) {
              setArchive(data)
              setFailedSources(current => current.archive ? { ...current, archive: false } : current)
            }
          } catch (e) {
            if (active) {
              setFailedSources(current => ({ ...current, archive: true }))
              setError(describe(e))
            }
          }
        }
        if (active) setState(next)
      } catch (e) { if (active) setError(describe(e)) }
      if (active) timer = window.setTimeout(check, 1200)
    }
    timer = window.setTimeout(check, running ? 400 : 4000)
    return () => { active = false; clearTimeout(timer) }
  }, [running, state?.id, state?.completed, state?.state, state?.syncing, roster.manual])

  async function run(label: string, action: () => Promise<void>) {
    if (locked.current) return false
    locked.current = true
    setBusy(label)
    setError('')
    setMessage('')
    try { await action(); return true }
    catch (e) { setError(describe(e)); return false }
    finally { locked.current = false; setBusy('') }
  }

  function update(range?: CollectionRange, schedule = true) {
    return run(schedule ? '正在打开钉钉' : '正在开始采集', async () => {
      if (!api) return
      const coordinated = schedule && range && api.syncAndCollect
      if (schedule) {
        setSyncing(true)
        await replaceSource('roster', async () => {
          const saved = coordinated && range ? await coordinated(range) : await api.syncSchedule()
          setBusy('正在核对排班和字体颜色')
          await loadRoster(saved)
          setMessage(saved.sameContent ? '已刷新钉钉文档，排班内容与上次一致。' : '已刷新并保存最新排班表。')
        }).finally(() => setSyncing(false))
      }
      if (range) {
        const next = await replaceSource('collection', () => coordinated ? api.collectionStatus() : api.collect(range))
        setState(next)
        if (coordinated && !['running', 'stopping'].includes(next.state)) {
          setArchive(await replaceSource('archive', () => api.loadHours()))
        }
        setMessage('')
      }
    })
  }

  function control(action: 'resume' | 'stop') {
    return run('正在更新任务', async () => {
      if (api && state) setState(await api[action](state.id))
    })
  }

  function openFile(file: File, store?: Store) {
    return run('正在检查表格', () => replaceSource(store ?? 'roster', async () => {
      if (file.size > maxFileSize) throw new Error('文件超过 24 MB。')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (store) {
        const rows = readHours(bytes, file.name, store)
        setFiles(items => ({ ...items, [store]: { name: clean(file.name), rows } }))
      } else await loadRoster({ bytes, downloadedAt: new Date(file.lastModified).toISOString() }, file.name)
    }))
  }

  function resetFile(store?: Store) {
    return run('正在恢复本机数据', () => replaceSource(store ?? 'roster', async () => {
      if (store) {
        setFiles(items => {
          const rest = { ...items }
          delete rest[store]
          return rest
        })
      } else {
        const saved = await api?.savedSchedule()
        if (saved) await loadRoster(saved)
        else { setRoster(empty); setSheet(''); setColors(new Map()); setColorWarning('') }
      }
    }))
  }

  function settings(patch?: ConnectionPatch) {
    return run('正在保存连接', async () => {
      if (!api?.configure || !api.importConnection) return
      setConnection(patch ? await api.configure(patch) : await api.importConnection())
      setMessage('Chrome 连接设置已更新。')
    })
  }

  function exportFile(range: Range, store?: Store, mode: 'all' | 'room' | 'csv' = 'all') {
    return run('正在准备导出', async () => {
      if (!store && mode === 'csv') throw new Error('请选择导出店铺。')
      const bytes = mode === 'csv' && store ? hoursCsv(hours, range, store)
        : mode === 'room' ? await roomWorkbook(roster.slots, hours, range, store)
          : await buildReport(roster.slots, hours, range, colors, store)
      const label = { all: '主播ROI', room: '直播间业绩汇总', csv: '千川小时明细' }[mode]
      const name = [label, store, range.start, range.end].filter(Boolean).join('_') + (mode === 'csv' ? '.csv' : '.xlsx')
      const saved = await saveFile(bytes, name)
      if (api) setMessage(saved ? '已保存报表。' : '已取消保存。')
    })
  }

  const folder = () => run('正在打开文件夹', async () => { await api?.openFolder() })
  return { api, archive, files, hours, failedSources, state, roster, sheet, sheets, setSheet, colors, colorWarning, connection, pending, running, busy, error,
    syncing: syncing || !!state?.syncing, message, update, control, resetFile, openFile, settings, folder, exportFile, dismiss: () => { setError(''); setMessage('') } }
}
export type Data = ReturnType<typeof useData>
