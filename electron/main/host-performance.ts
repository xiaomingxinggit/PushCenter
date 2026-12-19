import { randomUUID } from 'node:crypto'
import { rangeFor } from '../../src/center/common.ts'
import { inProgress, type Request } from '../../src/modules/operations/runtime.ts'
import type { OperationJobs } from './operations-jobs.ts'
import type { Activity, CollectorConfig, RegisterAction } from './local-service.ts'
import type { LocalStore } from './local-store.ts'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { collectionRange, PerformanceCollection, type Driver } from './collection.ts'
import type { Connection, ConnectionPatch } from '../../src/modules/host-performance/runtime.ts'
import type { Range } from '../../src/modules/host-performance/roi.ts'
import { desktopSchedule } from './fresh.ts'
import { downloadRoster } from './dingtalk.ts'

const rosterError = '无法读取排班表，请检查桌面文件和权限。'
export type Collector = Driver & {
  settings(): Promise<Connection>
  configure(patch: ConnectionPatch): Promise<Connection>
  importConnection(root: string): Promise<Connection>
}

export async function registerHostPerformance(handle: RegisterAction, config: CollectorConfig, db: LocalStore,
  activity: Activity, operations: OperationJobs) {
  const { scheduleDir: dir, native, appData, appDir } = config
  const storage = join(appData, 'PushCenter')
  const collector = config.adapters?.host ? undefined : createRequire(import.meta.url)(join(appDir, 'electron/collector/index.cjs'))
  const driver: Driver | Collector = config.adapters?.host ?? (config.browser
    ? collector.createEmbeddedDriver(config.browser) : collector.createDriver(storage))
  const download = config.adapters?.download ?? downloadRoster
  const archive = db.performance
  const collection = new PerformanceCollection(archive, driver)
  await collection.restore()
  const collecting = () => ['running', 'stopping'].includes(collection.view().state)
  handle('saved', () => desktopSchedule(dir), rosterError)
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
    if (activity.sync) throw new Error('排班同步中，请稍后继续。')
    return collection.resume(String(id))
  })
  handle('stop', async (id) => collection.stop(String(id)))
  handle('folder', async () => {
    await mkdir(dir, { recursive: true })
    await config.openFolder(dir)
  }, rosterError)
  handle('collect', async (arg) => {
    activity.requireShops()
    if (activity.sync) throw new Error('排班同步中，请稍后重试。')
    return collection.start(arg as Range)
  })
  handle('progress', async () => activity.sync?.message ?? '')
  async function sync(input:unknown, notify?:(message:string)=>void, scheduled?:AbortSignal) {
    if (activity.sync || collecting() || activity.locating || inProgress(operations.view())) {
      throw new Error('请等待当前采集或钉钉操作完成。')
    }
    const options = input as { range: Range; operations?: Request } | null
    const range = options?.range
    const shops = options?.operations
    if (options != null) {
      activity.requireShops()
      if (!range || collection.view().state === 'paused') throw new Error('请检查采集区间或继续未完成的任务。')
      collectionRange(range)
      if (shops) {
        const match = rangeFor(shops.date, shops.period)
        if (!match || match.start !== range.start || match.end !== range.end) throw new Error('两份报告的采集日期必须一致。')
      }
    }
    // 完全退出要等原生助手交还钉钉和排班文件，避免重启后同时操作。
    let finish!:()=>void
    const finished=new Promise<void>(resolve=>{finish=resolve})
    const task = { id:randomUUID(), message:'正在打开钉钉', range, paired:!!shops, finished }
    activity.sync = task
    try {
      const saved = await download(native, dir, message => {
        task.message = message
        notify?.(message)
      })
      // 后续任务由服务端启动，即使发起请求的网页已经关闭，也不会漏掉采集。
      if (activity.closing) throw new Error('本机服务正在退出。')
      scheduled?.throwIfAborted()
      if (range) collection.start(range,scheduled?'calendar':'shift')
      if (shops) operations.start(shops)
      return saved
    } finally {
      activity.sync = undefined
      finish()
    }
  }
  handle('sync', (input,notify) => sync(input,notify), rosterError)
  const syncDaily = (date:string, signal:AbortSignal) => sync({range:{start:date,end:date},operations:{date,period:'day'}},undefined,signal)
  return {collection,syncDaily}
}
