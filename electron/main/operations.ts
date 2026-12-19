import { join } from 'node:path'
import { createRequire } from 'node:module'
import type { LocalStore } from './local-store.ts'
import { OperationJobs } from './operations-jobs.ts'
import type { Activity, CollectorConfig, RegisterAction } from './local-service.ts'

export function registerOperations(handle: RegisterAction, config: CollectorConfig, db: LocalStore, activity: Activity) {
  const archive = db.operations
  const collect = config.adapters?.shop ??
    createRequire(import.meta.url)(join(config.appDir, 'electron/collector/compass.cjs')).createCompass(config.local,config.browser)
  const jobs = new OperationJobs(archive, collect)
  handle('list', () => archive.summary(), '运营归档读取失败，请检查本机文件。')
  handle('status', async () => {
    const sync = activity.sync
    return sync?.paired ? { state:'preparing', id:sync.id, range:sync.range, message:sync.message, completed:0 } : jobs.view()
  })
  handle('collect', async input => {
    activity.requireShops()
    if (activity.sync) throw new Error('钉钉正在同步排班，请稍后启动抖店采集。')
    return jobs.start(input)
  })
  handle('stop', async (id) => jobs.stop(id))
  return jobs
}
