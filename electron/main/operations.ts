import { join } from 'node:path'
import { createRequire } from 'node:module'
import type { LocalStore } from './local-store.ts'
import { OperationJobs } from './operations-jobs.ts'
import type { Activity, CollectorConfig, RegisterAction } from './local-service.ts'

export function registerOperations(handle: RegisterAction, config: CollectorConfig, db: LocalStore, activity: Activity) {
  const archive = db.operations
  const collect = config.adapters?.shop ??
    createRequire(import.meta.url)(join(config.appDir, 'electron/collector/compass.cjs')).createCompass(config.local,config.browser)
  // 手动和定时任务共用驱动，只有通过区间、并发校验后才会走到这里。
  const jobs = new OperationJobs(archive, (...args)=>{
    config.onAutomation?.('compass',args[1])
    return collect(...args)
  })
  handle('list', () => archive.summary(), '运营归档读取失败，请检查本机文件。')
  handle('list-goals', async () => db.listDouyinGoals(), '抖音月目标读取失败，请检查本机数据库。')
  handle('save-goal', async input => db.saveDouyinGoal(input), '抖音月目标保存失败，请检查本机数据库。')
  handle('get-highlights', async () => db.getDouyinHighlights(), '抖音指标设置读取失败，请检查本机数据库。')
  handle('save-highlights', async input => db.saveDouyinHighlights(input), '抖音指标设置保存失败，请检查本机数据库。')
  handle('get-picture-scale', async () => db.getDouyinPictureScale(), '抖音图片清晰度读取失败，请检查本机数据库。')
  handle('save-picture-scale', async input => db.saveDouyinPictureScale(input), '抖音图片清晰度保存失败，请检查本机数据库。')
  handle('status', async () => jobs.view())
  handle('collect', async input => {
    activity.requireShops()
    if (activity.sync) throw new Error('钉钉正在同步排班，请稍后启动抖店采集。')
    return jobs.start(input)
  })
  handle('stop', async (id) => jobs.stop(id))
  return jobs
}
