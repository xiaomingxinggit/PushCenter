import { join } from 'node:path'
import { lockCollector } from './service-lock.ts'
import { validDay, type Range } from '../../src/center/common.ts'
import { LocalStore } from './local-store.ts'
import { parseStudioGroup, prepareAttachment, sendPictures, sendStudioGroup, studioGroupKey } from './delivery.ts'
import { inProgress } from '../../src/modules/operations/runtime.ts'
import type { OperationJobs } from './operations-jobs.ts'
import { locateContact, studioGroup, StudioGroupBlocked, type downloadRoster } from './dingtalk.ts'
import { registerHostPerformance, type Collector } from './host-performance.ts'
import { registerOperations } from './operations.ts'
import { DailyTask } from './daily-task.ts'
import { prepareDaily } from './daily-prepare.ts'
import { installProfile, loadProfile, type Profile } from './profile.ts'
import type { ShopBrowser } from './browser/shops.ts'
import type { renderDaily } from '../../src/modules/daily-preview.ts'

export type LocalConfig = {
  createBrowser?: (shops:Profile['shops'])=>Pick<ShopBrowser,'open'>
  adapters?: {
    now?: () => number
    download: typeof downloadRoster
    contact?: typeof locateContact
    group?: typeof studioGroup
    host?: Collector
    shop?: ConstructorParameters<typeof OperationJobs>[1]
  }
  appDir: string
  appData: string
  local?: string
  scheduleDir: string
  native: string
  temp: string
  openFolder: (path: string) => Promise<void>
  renderDaily?: typeof renderDaily
  capture: (html: string) => Promise<Buffer>
}
export type CollectorConfig = LocalConfig & { browser?:Pick<ShopBrowser,'open'> }
export type Activity = {
  requireShops: () => void
  locating: boolean
  closing: boolean
  sync?: { id: string; message: string; range?: Range; paired: boolean; finished:Promise<void> }
}

type Action = (arg: unknown, notify?: (message: string) => void) => Promise<unknown>
export type RegisterAction = (name: string, action: Action, fallback?: string) => void

// 两个入口共享同一份操作白名单。只接收业务参数，程序目录、下载目录和原生程序由本机确定。
export async function createLocalService(config: LocalConfig) {
  const directory = join(config.appData, 'PushCenter')
  const profile=await loadProfile(directory)
  const unlock = await lockCollector(directory)
  let db:LocalStore
  try {
    if (profile) installProfile(profile,config.appDir)
    db=await LocalStore.open(directory)
  } catch (error) { unlock(); throw error }
  const activity: Activity = { locating:false, closing:false, requireShops:()=>{
    if (!profile && !(config.adapters?.host && config.adapters.shop)) throw new Error(config.createBrowser ?
      '请先在内置浏览器中导入三店配置。' : '请先按 README 配置三店 profile.local.json 并重启服务。')
  } }
  const actions = new Map<string, Action>()
  const register = (scope: string): RegisterAction => (name, action, fallback) => {
    actions.set(scope + ':' + name, async (arg, notify) => {
      if (activity.closing) throw new Error('本机服务正在退出。')
      try { return await action(arg, notify) }
      catch (error) {
        if (fallback && !(error instanceof Error && /[\u4e00-\u9fff]/.test(error.message))) throw new Error(fallback)
        throw error
      }
    })
  }

  try {
    if (profile) db.seedProfile(profile)
    const collectors={...config,browser:config.createBrowser?.(profile?.shops ?? [])}
    const operations = registerOperations(register('operations'), collectors, db, activity)
    const {collection:host,syncDaily} = await registerHostPerformance(register('roi'), collectors, db, activity, operations)
    const center = register('center')
    center('contacts', async () => db.contacts())
    center('save-contact', async input => db.saveContact(input))
    const root = join(config.temp, 'PushCenter', 'reports')
    const locate = config.adapters?.contact ?? locateContact
    let dispatch: Promise<unknown> | undefined
    function withDingTalk<T>(run: () => Promise<T>) {
      if (activity.locating || activity.sync) throw new Error('钉钉正在处理其他任务，请稍后重试。')
      activity.locating = true
      const task = run().finally(() => { activity.locating = false; dispatch = undefined })
      dispatch = task
      return task
    }
    center('prepare-dingtalk', async request => withDingTalk(() =>
      prepareAttachment(root, request, (id,name,person) => locate(config.native, id, name, person, 'contact'), config.capture)))
    const send = (request:unknown, capture:LocalConfig['capture'], progress?:(count:number)=>void, beforeSubmit?:()=>void) =>
      withDingTalk(async () => sendPictures(root, request, {
        contacts: db.contacts(), begin: id => db.beginDispatch(id), capture, progress,
        submit: async (id, name, person) => {
          if (activity.closing) throw new Error('服务退出，剩余图片未发送。')
          beforeSubmit?.()
          await locate(config.native, id, name, person, 'send-picture')
        },
      }))
    center('send-dingtalk', async request => send(request,config.capture))
    const groupDelivery=config.adapters?.group ?? studioGroup
    center('studio-group',async()=>db.studioGroup())
    center('studio-group-status',async date=>{
      if (typeof date!=='string' || !validDay(date)) throw new Error('请核对主播日报日期。')
      const group=db.studioGroup()
      return group && {group,started:db.dispatchStarted(studioGroupKey(date,group))}
    })
    center('save-studio-group',async raw=>withDingTalk(async()=>{
      const target=parseStudioGroup(raw)
      await groupDelivery(config.native,target)
      return db.saveStudioGroup(target)
    }))
    center('send-studio-group',async request=>withDingTalk(()=>sendStudioGroup(root,request,db.studioGroup(),config.capture,
      async(key,group,file)=>{
        if (activity.closing) throw new Error('本机服务正在退出，未发送主播日报。')
        if (db.dispatchStarted(key)!==null) throw new Error('此日群推送已发起，已拦截重复提交。请先在钉钉核对结果。')
        const started=db.beginDispatch(key)
        try { await groupDelivery(config.native,group,file) }
        catch (error) {
          if (error instanceof StudioGroupBlocked) db.cancelGroupCheck(key,started)
          throw error
        }
      })))

    // Web 和桌面共用同一份计时和防重记录。只有接入后台渲染的服务才能启动计划。
    let daily:DailyTask | undefined
    if (config.renderDaily) {
      const renderer = {capture:config.capture, renderDaily:config.renderDaily}
      const prepare = prepareDaily(renderer,db,{collection:host,syncDaily},operations,send)
      const busy = () => activity.locating || !!activity.sync || inProgress(operations.view()) ||
        ['running','stopping','paused'].includes(host.view().state)
      const task = new DailyTask(db, prepare, config.adapters?.now, busy)
      center('daily-task', async () => task.view())
      center('save-daily-task', async settings => {
        if ((settings as {enabled?:boolean})?.enabled) activity.requireShops()
        return task.save(settings)
      })
      if (!config.adapters?.now) task.start()
      daily=task
    }

    async function close() {
      if (activity.closing) return
      activity.closing = true
      const dailyFinished = daily?.close()
      const job = operations.view()
      if (job.state === 'running') operations.stop(job.id)
      host.interrupt()
      await Promise.allSettled([activity.sync?.finished, operations.settled(), host.finished, dispatch, dailyFinished])
      db.close()
      unlock()
    }
    return { actions, close, daily }
  } catch (error) {
    db.close()
    unlock()
    throw error
  }
}
