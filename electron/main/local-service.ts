import { join } from 'node:path'
import { lockCollector } from './service-lock.ts'
import { calendarDays, periodRange, validDay, type Period, type Range } from '../../src/center/common.ts'
import type { Picture } from '../../src/center/attachments.ts'
import type { AutomationKind } from '../../src/center/preferences.ts'
import { LocalStore } from './local-store.ts'
import { DeliveryBlocked, parseStudioGroup, prepareAttachment, renderPreviewPicture, reportGroupKey, savePictures, sendPictures, sendStudioGroup, sharePreviewCapture, studioGroupKey, type Capture } from './delivery.ts'
import type { BatchResult, Contact, StudioGroup } from '../../src/runtime.ts'
import { inProgress } from '../../src/modules/operations/runtime.ts'
import type { OperationJobs } from './operations-jobs.ts'
import { DeliveryUncertain, locateContact, recognizeScreenshot, reportGroup, studioGroup, StudioGroupBlocked, type downloadRoster } from './dingtalk.ts'
import { openDingTalkBatch } from './dingtalk-batch.ts'
import { DingTalkRun } from './dingtalk-run.ts'
import { registerHostPerformance, type Collector } from './host-performance.ts'
import { registerOperations } from './operations.ts'
import { VideoJobs, type VideoDriver } from './video-jobs.ts'
import { PddJobs, readPddSettings, type PddDriver } from './pdd.ts'
import { pddCollector } from './pdd-collector.ts'
import { DailyTask } from './daily-task.ts'
import { prepareDaily } from './daily-prepare.ts'
import { installProfile, loadProfile, type Profile } from './profile.ts'
import { openScheduleLocation } from './schedule-location.ts'
import type { ShopBrowser } from './browser/shops.ts'
import type { renderDaily } from '../../src/modules/daily-preview.ts'

type CollectorBrowser=Pick<ShopBrowser,'open'> & Partial<Pick<ShopBrowser,'videoEntry'>>
export type LocalConfig = {
  onAutomation?: (kind:AutomationKind, task?:AbortSignal)=>void
  createBrowser?: (shops:Profile['shops'],pddShops:string[])=>CollectorBrowser
  adapters?: {
    now?: () => number
    download: typeof downloadRoster
    contact?: typeof locateContact
    group?: typeof reportGroup
    recognize?: typeof recognizeScreenshot
    host?: Collector
    shop?: ConstructorParameters<typeof OperationJobs>[1]
    video?: VideoDriver
    pdd?: PddDriver
    pddShops?:string[]
  }
  desktopDir?:string
  appDir: string
  appData: string
  local?: string
  scheduleDir: string
  legacyScheduleDir?: string
  native: string
  temp: string
  openFolder: (path: string) => Promise<void>
  renderDaily?: typeof renderDaily
  capture: Capture
}
export type CollectorConfig = LocalConfig & { browser?:CollectorBrowser }
export type Activity = {
  requireShops: () => void
  locating: boolean
  closing: boolean
  sync?: { id: string; message: string; range?: Range; finished:Promise<void> }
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
    db=await LocalStore.open(directory,profile?.shops)
  } catch (error) { unlock(); throw error }
  const activity: Activity = { locating:false, closing:false, requireShops:()=>{
    if (!profile && !(config.adapters?.host && config.adapters.shop)) throw new Error(config.createBrowser ?
      '请先在内置浏览器中导入三店配置。' : '请先按 README 配置三店 profile.local.json 并重启服务。')
  } }
  const actions = new Map<string, Action>()
  let updating=false
  let changingSchedule:Promise<void>|undefined
  const register = (scope: string): RegisterAction => (name, action, fallback) => {
    actions.set(scope + ':' + name, async (arg, notify) => {
      if (activity.closing) throw new Error('本机服务正在退出。')
      if (updating) throw new Error('正在准备更新，请稍后重试。')
      if (changingSchedule && scope==='roi' && ['sync','resume','collect','folder'].includes(name)) {
        throw new Error('正在更改排班目录，请稍后重试。')
      }
      try { return await action(arg, notify) }
      catch (error) {
        if (fallback && !(error instanceof Error && /[\u4e00-\u9fff]/.test(error.message))) throw new Error(fallback)
        throw error
      }
    })
  }

  try {
    if (profile) db.seedProfile(profile)
    // 界面跟随是旁路通知。窗口关闭或回调失败不能打断任务，尤其不能影响发送防重。
    // 一次采集的每个自然日共用同一个信号，用户切回工作区后不再重复抢焦点。
    const followed = new WeakSet<AbortSignal>()
    async function onAutomation(kind:AutomationKind, task?:AbortSignal) {
      if (task && followed.has(task)) return
      if (task) followed.add(task)
      try { await config.onAutomation?.(kind) } catch { /* 保持任务执行 */ }
    }
    const schedule=await openScheduleLocation(join(config.local ?? config.appData,'PushCenter'),
      config.scheduleDir,config.legacyScheduleDir)
    const settings=await readPddSettings(directory,config.desktopDir)
    const pddShops=config.adapters?.pddShops ?? settings.shops
    const collectors={...config,onAutomation,browser:config.createBrowser?.(profile?.shops ?? [],pddShops),
      get scheduleDir(){return schedule.value.directory}}
    const operations = registerOperations(register('operations'), collectors, db, activity)
    const videos=new VideoJobs(db.video,collectors)
    const driver=pddCollector(collectors,settings)
    const pdd=new PddJobs(db.pddArchive(pddShops),config.adapters?.pdd ?? driver.collect,driver.open)
    const overview=register('pdd')
    overview('list',async()=>pdd.archive.list(),'拼多多归档读取失败。')
    overview('status',async()=>pdd.view())
    overview('collect',async input=>pdd.start(input))
    if (!collectors.browser) overview('open',async shop=>pdd.open(shop))
    overview('stop',async id=>pdd.stop(id))
    overview('import',async input=>pdd.importBatch(input),'导入拼多多归档失败。')
    const reportOriginal=(range:Range,period:Period,kind:'video'|'pdd')=>{
      if (kind==='pdd') {
        const batch=pdd.usable(range)
        if (!batch || !config.renderDaily) return
        return config.renderDaily({kind,date:range.end,period,...pdd.archive.reportData(batch,period)}).images[0]?.html
      }
      const batch=videos.usable(range)
      if (!batch || !config.renderDaily) return
      return config.renderDaily({kind:'video',date:range.end,period,batch,targets:db.video.targets}).images[0]?.html
    }
    const {collection:host,syncDaily} = await registerHostPerformance(register('roi'), collectors, db, activity, operations, videos)
    const usingHost=()=>!!activity.sync || ['running','stopping'].includes(host.view().state)
    const video=register('video')
    video('list',async()=>db.video.list(),'视频素材归档读取失败。')
    video('status',async()=>videos.view())
    video('collect',async input=>{
      activity.requireShops()
      if (usingHost()) throw new Error('主播业绩正在使用千川，请等待采集完成。')
      return videos.start(input)
    })
    video('stop',async id=>videos.stop(id))
    const center = register('center')
    // 抖音原稿通过核验后统一使用 desktop。先读取当前倍率，再查复制和导出的图片缓存。
    const withPictureScale=(capture:Capture):Capture=>(html,layout)=>
      layout==='desktop' ? capture(html,layout,db.getDouyinPictureScale()) : capture(html,layout)
    const reportCapture=withPictureScale(config.capture)
    const previewCapture=withPictureScale(sharePreviewCapture(config.capture))
    const exportPictures=(directory:string,request:unknown)=>
      savePictures(directory,schedule.value.directory,request,previewCapture,reportOriginal)
    center('preview-picture',async request=>{
      if (activity.locating) throw new Error('钉钉正在使用剪贴板，请稍后再复制。')
      const image=await renderPreviewPicture(request,previewCapture,reportOriginal)
      if (activity.locating) throw new Error('钉钉正在使用剪贴板，请稍后再复制。')
      return image.data
    },'生成报表图片失败，请重试。')
    center('contacts', async () => db.contacts())
    center('save-contact', async input => db.saveContact(input))
    center('recipient-tasks',async input=>db.recipientTasks(input),'无法核对定时任务，请稍后重试。')
    center('delete-recipient',async input=>{
      if (activity.locating) throw new Error('钉钉正在处理其他任务，请稍后再删除收件人。')
      return db.deleteRecipient(input)
    },'删除收件人失败，请稍后重试。')
    center('recognize-screenshot',async bytes=>{
      if (!(bytes instanceof Uint8Array)) throw new Error('请选择 PNG 截图。')
      return (config.adapters?.recognize ?? recognizeScreenshot)(config.native,bytes)
    })
    const root = join(config.temp, 'PushCenter', 'reports')
    const locate = config.adapters?.contact ?? locateContact
    let latest:DingTalkRun|undefined
    center('dingtalk-status',async()=>latest?.view()??null)
    center('stop-dingtalk',async id=>latest?.stop(id)??false)
    let dispatch: Promise<unknown> | undefined
    function withDingTalk<T>(run: (start:()=>void) => Promise<T>) {
      if (activity.locating || activity.sync) throw new Error('钉钉正在处理其他任务，请稍后重试。')
      activity.locating = true
      // 首次实际调用前才通知，跳过无效输入和重复提交。
      let started=false
      const task = run(()=>{
        if (started) return
        started=true
        void onAutomation('dingtalk')
      }).finally(() => { activity.locating = false; dispatch = undefined })
      dispatch = task
      return task
    }
    center('prepare-dingtalk', async request => withDingTalk(start =>
      prepareAttachment(root, request, (id,name,person) => {
        start()
        return locate(config.native, id, name, person, 'contact')
      }, reportCapture,reportOriginal)))
    const deliverGroup=config.adapters?.group ?? reportGroup
    const deliverStudio=config.adapters?.group ?? studioGroup
    center('groups',async()=>db.groups())
    center('save-group',async raw=>withDingTalk(async start=>{
      const group=parseStudioGroup(raw)
      start()
      await deliverGroup(config.native,group)
      return db.saveGroup(group)
    }))
    async function submitGroup(key:string,deliver:()=>Promise<void>) {
      if (activity.closing) throw new Error('本机服务正在退出，未发送报告。')
      if (db.dispatchStarted(key)!==null) throw new DeliveryBlocked('该周期的群推送已发起，已拦截重复提交。请先在钉钉核对结果。')
      const started=db.beginDispatch(key)
      try { await deliver() }
      catch (error) {
        if (error instanceof StudioGroupBlocked) db.cancelGroupCheck(key,started)
        throw error
      }
    }
    const send = (request:unknown, capture:LocalConfig['capture'], progress?:(count:number)=>void, beforeSubmit?:()=>void) =>
      withDingTalk(async start => {
        let batch:ReturnType<typeof openDingTalkBatch>|undefined
        let run:DingTalkRun|undefined
        let result:BatchResult|undefined
        const guard=()=>{
          run!.check()
          if (activity.closing) throw new Error('服务退出，剩余图片未发送。')
          beforeSubmit?.()
        }
        async function deliver(id:string,filename:string,target:Contact|StudioGroup) {
          start()
          try {
            if ('nickname' in target) {
              if (config.adapters?.contact) return await locate(config.native,id,filename,target,'send-picture')
            } else if (config.adapters?.group) return await deliverGroup(config.native,target,{id,filename})
            batch??=openDingTalkBatch(config.native,id,filename,stage=>run!.stage(stage),guard)
            await batch.send(target)
          } catch(error) {
            if (error instanceof DeliveryUncertain) run!.uncertain=true
            throw error
          }
        }
        try {
          result=await sendPictures(root,request,{
            contacts:db.contacts(),groups:db.groups(),capture,reportOriginal,
            begin:(id,total)=>{
              db.beginDispatch(id)
              latest=run=new DingTalkRun(id,total,beforeSubmit?'scheduled':'manual')
            },
            progress:count=>{run!.progress(count);progress?.(count)},
            submitGroup:async(id,filename,group,date,kind,period)=>{
              guard()
              run!.next()
              await submitGroup(reportGroupKey(date,group,kind,period),()=>deliver(id,filename,group))
            },
            submit:async(id,filename,person)=>{
              guard()
              run!.next()
              await deliver(id,filename,person)
            },
          })
          return result
        } finally {
          if (batch) {
            run!.stage('restore')
            await batch.close()
          }
          run?.finish(result)
        }
      })
    center('send-dingtalk', async request => send(request,reportCapture))
    center('studio-group',async()=>db.studioGroup())
    center('studio-group-status',async date=>{
      if (typeof date!=='string' || !validDay(date)) throw new Error('请核对主播日报日期。')
      const group=db.studioGroup()
      return group && {group,started:db.dispatchStarted(studioGroupKey(date,group))}
    })
    center('save-studio-group',async raw=>withDingTalk(async start=>{
      const target=parseStudioGroup(raw)
      start()
      await deliverStudio(config.native,target)
      return db.saveStudioGroup(target)
    }))
    center('send-studio-group',async request=>withDingTalk(start=>sendStudioGroup(root,request,db.studioGroup(),config.capture,
      (key,group,file)=>submitGroup(key,()=>{
        start()
        return deliverStudio(config.native,group,file)
      }))))

    // Web 和桌面共用同一份计时和防重记录。只有接入后台渲染的服务才能启动计划。
    let daily:DailyTask | undefined
    if (config.renderDaily) {
      const renderer = {capture:reportCapture, renderDaily:config.renderDaily,reportOriginal}
      const prepare = prepareDaily(renderer,db,{collection:host,syncDaily},operations,videos,pdd,send)
      const busy = (kind:Picture,sending:boolean,date:string,period:Period) => {
        if (updating || (changingSchedule && kind==='studio')) return true
        if (sending) return activity.locating || !!activity.sync
        if (kind==='pdd') return pdd.busy && !pdd.usable(periodRange(date,period))
        if (kind==='video') return (videos.busy || usingHost()) && !videos.usable(periodRange(date,period))
        const occupied=kind==='studio' ?
          activity.locating || videos.busy || usingHost() || host.view().state==='paused' :
          inProgress(operations.view())
        if (!occupied) return false
        // 生成已归档的报告不占用浏览器。验证码等待只阻塞还要补采的任务。
        const range=periodRange(date,period)
        if (kind==='shop') return !db.tradeBatch(range)
        return calendarDays(range).some(day=>kind==='studio' ? !db.studioDay(day) : !db.tradeBatch({start:day,end:day}))
      }
      const task = new DailyTask(db, (date,signal,kind,period)=>{
        if (kind!=='pdd') activity.requireShops()
        return prepare(date,signal,kind,period)
      },config.adapters?.now,busy)
      center('daily-tasks', async () => task.view())
      center('delete-daily-task', async settings => task.remove(settings))
      center('save-daily-task', async settings => {
        const taskInput=settings as {enabled?:boolean;kind?:Picture}
        if (taskInput?.enabled && taskInput.kind!=='pdd') activity.requireShops()
        if (taskInput?.enabled && taskInput.kind==='pdd' && !pdd.archive.shops.length) throw new Error('请先配置要使用的拼多多店铺。')
        return task.save(settings)
      })
      if (!config.adapters?.now) task.start()
      daily=task
    }

    // 只有主进程可传入由系统对话框选定的目录。网页接口不能指定本机路径。
    async function changeScheduleDir(target:string|null, confirmExisting:()=>Promise<boolean>) {
      if (activity.closing || updating || changingSchedule || usingHost() || host.view().state==='paused' || daily?.busyForUpdate) {
        throw new Error('请在排班同步、主播采集或定时任务结束后更改目录。')
      }
      changingSchedule=schedule.change(target,confirmExisting)
      try { await changingSchedule; return schedule.value }
      finally { changingSchedule=undefined }
    }

    async function close() {
      if (activity.closing) return
      activity.closing = true
      const dailyFinished = daily?.close()
      const job = operations.view()
      if (job.state === 'running') operations.stop(job.id)
      const materials=videos.view()
      if (materials.state==='running') videos.stop(materials.id)
      const overviewJob=pdd.view()
      if (overviewJob.state==='running') pdd.stop(overviewJob.id)
      host.interrupt()
      await Promise.allSettled([activity.sync?.finished, operations.settled(), videos.finished, pdd.finished, host.finished, dispatch, dailyFinished, changingSchedule])
      db.close()
      unlock()
    }
    // 最后确认和助手握手之间不允许新采集或提交，失败后恢复服务。
    function reserveUpdate() {
      if (activity.closing || updating || changingSchedule || activity.locating || activity.sync || daily?.busyForUpdate ||
          inProgress(operations.view()) || videos.busy || pdd.busy || usingHost()) {
        throw new Error('正在处理排班、采集或推送，请在任务结束后重试更新。')
      }
      updating=true
      return ()=>{updating=false}
    }
    return { actions, close, daily, reserveUpdate, exportPictures, changeScheduleDir, get scheduleLocation(){return schedule.value} }
  } catch (error) {
    db.close()
    unlock()
    throw error
  }
}
