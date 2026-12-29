import { randomUUID } from 'node:crypto'
import { inProgress } from '../../src/modules/operations/runtime.ts'
import type { OperationJobs } from './operations-jobs.ts'
import type { VideoJobs } from './video-jobs.ts'
import type { Activity, CollectorConfig, RegisterAction } from './local-service.ts'
import type { LocalStore } from './local-store.ts'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { collectionRange, PerformanceCollection, type Driver } from './collection.ts'
import type { Connection, ConnectionPatch } from '../../src/modules/host-performance/runtime.ts'
import type { Range } from '../../src/modules/host-performance/roi.ts'
import { manualRangeError } from '../../src/center/manual.ts'
import { desktopSchedule } from './fresh.ts'
import { downloadRoster } from './dingtalk.ts'

const rosterError = '无法读取排班表，请检查排班文件夹和访问权限。'
export type Collector = Driver & {
  settings(): Promise<Connection>
  configure(patch: ConnectionPatch): Promise<Connection>
  importConnection(root: string): Promise<Connection>
}

export async function registerHostPerformance(handle: RegisterAction, config: CollectorConfig, db: LocalStore,
  activity: Activity, operations: OperationJobs, videos:VideoJobs) {
  const { native, appData, appDir } = config
  const storage = join(appData, 'PushCenter')
  const collector = config.adapters?.host ? undefined : createRequire(import.meta.url)(join(appDir, 'electron/collector/index.cjs'))
  const driver: Driver | Collector = config.adapters?.host ?? (config.browser
    ? collector.createEmbeddedDriver(config.browser) : collector.createDriver(storage))
  const download = config.adapters?.download ?? downloadRoster
  const archive = db.performance
  const collection = new PerformanceCollection(archive, driver)
  await collection.restore()
  const collecting = () => videos.busy || ['running', 'stopping'].includes(collection.view().state)
  handle('saved', () => desktopSchedule(config.scheduleDir), rosterError)
  handle('hours', () => archive.summary())
  handle('status', async () => {
    const task = activity.sync
    return task?.range ? {
      ...collection.view(), id:task.id, ...task.range, state:'running', syncing:true, completed:0, shop:'', message:task.message,
    } : collection.view()
  })
  if ('settings' in driver) {
    handle('connection', () => driver.settings())
    handle('configure', async (patch) => {
      if (activity.sync || collecting()) throw new Error('请在采集结束后更新连接。')
      return driver.configure(patch as ConnectionPatch)
    })
    handle('import-connection', async () => {
      if (activity.sync || collecting()) throw new Error('请在采集结束后导入连接。')
      return driver.importConnection(appData)
    })
  }
  handle('resume', async (id) => {
    activity.requireShops()
    if (videos.busy) throw new Error('视频组正在采集千川素材，请稍后继续。')
    if (activity.sync) throw new Error('排班同步中，请稍后继续。')
    const state=collection.resume(String(id))
    config.onAutomation?.('live')
    return state
  })
  handle('stop', async (id) => collection.stop(String(id)))
  handle('folder', async () => {
    const dir=config.scheduleDir
    await mkdir(dir, { recursive: true })
    await config.openFolder(dir)
  }, rosterError)
  handle('collect', async (arg) => {
    activity.requireShops()
    if (videos.busy) throw new Error('视频组正在采集千川素材，请稍后重试。')
    if (activity.sync) throw new Error('排班同步中，请稍后重试。')
    const boundary=(arg as {boundary?:string})?.boundary==='calendar'?'calendar':'shift'
    if (boundary==='calendar') {
      const error=manualRangeError(arg as Range, undefined, true)
      if (error) throw new Error(error)
    }
    const state=collection.start(arg as Range,boundary,false)
    config.onAutomation?.('live')
    return state
  })
  handle('progress', async () => activity.sync?.message ?? '')
  async function sync(input:unknown, notify?:(message:string)=>void, scheduled?:AbortSignal) {
    if (activity.sync || collecting() || activity.locating || (!scheduled && inProgress(operations.view()))) {
      throw new Error('请等待当前采集或钉钉操作完成。')
    }
    const options = input as { range: Range } | null
    const range = options?.range
    if (options != null) {
      activity.requireShops()
      if (Object.hasOwn(options,'operations')) throw new Error('请分别启动主播业绩和抖店运营采集。')
      if (!range || collection.view().state === 'paused') throw new Error('请检查采集区间或继续未完成的任务。')
      collectionRange(range)
    }
    // 完全退出要等原生助手交还钉钉和排班文件，避免重启后同时操作。
    let finish!:()=>void
    const finished=new Promise<void>(resolve=>{finish=resolve})
    const task = { id:randomUUID(), message:'正在打开钉钉', range, finished }
    activity.sync = task
    try {
      // 一键更新和定时日报从排班开始跟随，转入千川后沿用本次跟随状态。
      config.onAutomation?.(range?'live':'roster')
      const saved = await download(native, config.scheduleDir, message => {
        task.message = message
        notify?.(message)
      })
      // 后续任务由服务端启动，即使发起请求的网页已经关闭，也不会漏掉采集。
      if (activity.closing) throw new Error('本机服务正在退出。')
      scheduled?.throwIfAborted()
      if (range) collection.start(range,scheduled?'calendar':'shift')
      return saved
    } finally {
      activity.sync = undefined
      finish()
    }
  }
  handle('sync', (input,notify) => sync(input,notify), rosterError)
  const syncDaily = (date:string, signal:AbortSignal) => sync({range:{start:date,end:date}},undefined,signal)
  return {collection,syncDaily}
}
