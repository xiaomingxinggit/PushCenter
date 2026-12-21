import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray } from 'electron'
import { dirname, join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { saveExport } from './save.ts'
import { handlersFor } from './ipc.ts'
import { savePictures } from './delivery.ts'
import { renderPicture } from './picture.ts'
import { createLocalService } from './local-service.ts'
import { shopLabels } from '../../src/center/shops.ts'
import { runtimePaths } from './profile.ts'
import { renderDaily } from '../../src/modules/daily-preview.ts'
import { ShopBrowser } from './browser/shops.ts'
import { BrowserAssistant } from './browser/assistant.ts'
import { backgroundFlag, registerBrowser } from './browser/controls.ts'
import { UpdateManager } from './updates.ts'
import { detectInstallation, launchUpdate } from './update-install.ts'
import { openPreferences } from './preferences.ts'
import type { AutomationKind } from '../../src/center/preferences.ts'

const paths=runtimePaths()
const updateToken=process.env.PUSHCENTER_UPDATE_ACK
delete process.env.PUSHCENTER_UPDATE_ACK
const userData=join(paths.local,'PushCenter','desktop')
mkdirSync(userData,{recursive:true})
app.setPath('userData',userData)
app.setPath('sessionData',userData)

const preload = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
const renderer = fileURLToPath(new URL('../../dist/desktop/index.html', import.meta.url))

const windows = new Set<BrowserWindow>()
let browser:ShopBrowser
let service:Awaited<ReturnType<typeof createLocalService>>|undefined
let tray:Tray|undefined
let quitting=false, closed=false
let preferences:Awaited<ReturnType<typeof openPreferences>>
let ready=false
let queued:AutomationKind|undefined

function automationStarted(kind:AutomationKind) {
  if (quitting) return
  const win=[...windows][0]
  // 启动即到点的定时任务可能早于界面订阅。
  if (!ready || !win || win.isDestroyed()) {
    if (queued!=='live' && queued!=='compass' && queued!=='video') queued=kind
    return
  }
  const {maximizeOnAutomation,followAutomation}=preferences.value
  const collecting=kind==='live'||kind==='compass'||kind==='video'
  if (maximizeOnAutomation || (collecting && followAutomation)) {
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.showInactive()
    if (maximizeOnAutomation && !win.isMaximized()) win.maximize()
  }
  // 排班单独同步、收件人核验及发送没有网页，保留发起操作的界面和核对对话框。
  if (!collecting) return
  browser.startAutomation(followAutomation)
  if (followAutomation) win.webContents.send('preferences:automation',kind)
}

function restore() {
  const win=[...windows][0]
  if (!win || quitting) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function browserChanged(reveal:boolean,manual=false) {
  if (quitting) return
  const open=reveal && (manual||preferences.value.followAutomation)
  if (manual) restore()
  for (const window of windows) {
    if (window.isDestroyed()) continue
    if (open && !manual && !window.isVisible()) window.showInactive()
    window.webContents.send('browser:change',open,browser.hasWaiting)
  }
}

function registerUpdates(local:NonNullable<typeof service>) {
  const mode=app.isPackaged ? detectInstallation() : undefined
  let announced=''
  const updates=new UpdateManager({mode,current:app.getVersion(),root:join(userData,'updates'),notify:state=>{
    if(quitting)return
    for(const win of windows) if(!win.isDestroyed())win.webContents.send('updates:change',state)
    if(state.phase==='available' && state.version && state.version!==announced) {
      announced=state.version
      tray?.displayBalloon({title:'PushCenter 有新版本 '+state.version,content:'打开软件，点击右上角的更新按钮即可下载。'})
    }
  }})
  const handle=handlersFor(windows,'updates')
  handle('state',async()=>updates.state)
  handle('check',()=>updates.check())
  handle('download',()=>updates.download())
  handle('install',async window=>{
    if(updates.state.phase!=='ready'||quitting) return updates.state
    const {response}=await dialog.showMessageBox(window,{
      type:'question',buttons:['重启并更新','取消'],defaultId:1,cancelId:1,
      message:'更新到 PushCenter '+updates.state.version+'？',
      detail:'将退出并重新打开软件，已保存的配置、店铺登录和历史数据会保留。请先保存当前窗口内的临时内容。',
    })
    if(response!==0||quitting)return updates.state
    return updates.install(async (...args)=>{
      const release=local.reserveUpdate()
      try {await launchUpdate(...args)}
      catch(e) {release();throw e}
      app.quit()
    })
  })
  if(!mode||process.env.PUSHCENTER_TEST_OFFLINE==='1')return
  void updates.prune()
  const check=()=>{if(!quitting && preferences.value.autoCheckUpdates)void updates.check()}
  const startup=setTimeout(check,5000)
  const timer=setInterval(check,60*60*1000)
  app.once('before-quit',()=>{clearTimeout(startup);clearInterval(timer)})
}

async function registerHandlers() {
  preferences=await openPreferences(userData)
  const prefs=handlersFor(windows,'preferences')
  prefs('read',async()=>preferences.value)
  prefs('save',(_window,patch)=>preferences.save(patch))
  prefs('ready',async()=>{
    ready=true
    const pending=queued
    queued=undefined
    if (pending) automationStarted(pending)
  })
  prefs('schedule-folder',async(window,action)=>{
    if (!service) throw new Error('请等待本机服务启动。')
    if (action===undefined) return service.scheduleLocation
    let target:string|null=null
    if (action==='choose') {
      const result=await dialog.showOpenDialog(window,{
        title:'选择排班表下载目录', defaultPath:service.scheduleLocation.directory,
        properties:['openDirectory','createDirectory'],
      })
      if (result.canceled || !result.filePaths[0]) return service.scheduleLocation
      target=result.filePaths[0]
    } else if (action!=='reset') throw new Error('排班目录操作无效。')
    return service.changeScheduleDir(target,async()=>{
      const result=await dialog.showMessageBox(window,{
        type:'question',buttons:['使用已有排班表','取消'],defaultId:1,cancelId:1,
        message:'目标目录已存在排班表，是否使用这份文件？',
        detail:'切换时保留两份文件。下次同步会刷新目标目录中的排班表。',
      })
      return result.response===0
    })
  },'无法更改排班目录，请检查文件、目录权限和可用空间。')
  const center = handlersFor(windows, 'center')
  center('save-export', (window, request) => saveExport(service!.scheduleLocation.directory, request, async (name, extension) => {
    const label = extension === 'html' ? 'HTML 推送内容' : extension === 'xlsx' ? 'Excel 工作簿' : 'CSV 小时明细'
    const result = await dialog.showSaveDialog(window, {
      title: '保存文件', defaultPath: join(app.getPath('downloads'), name),
      filters: [{ name: label, extensions: [extension] }],
    })
    return result.canceled ? undefined : result.filePath
  }))
  center('save-pictures', async (window, request) => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择图片保存目录', defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return []
    return savePictures(result.filePaths[0], service!.scheduleLocation.directory, request, renderPicture,service?.videoOriginal)
  })
  const native = app.isPackaged
    ? join(process.resourcesPath, 'native', 'ReadRoster.exe')
    : join(app.getAppPath(), 'dist', 'native', 'ReadRoster.exe')
  let assistant!:BrowserAssistant
  service = await createLocalService({
    appDir: app.getAppPath(), appData: paths.appData, local:paths.local, temp: app.getPath('temp'),
    native, scheduleDir:paths.scheduleDir,
    legacyScheduleDir:paths.legacyScheduleDir && join(app.getPath('desktop'),'pushcenter'),
    capture: renderPicture, renderDaily, onAutomation:automationStarted,
    createBrowser:shops=>{
      browser=new ShopBrowser(join(paths.local,'PushCenter','shop-sessions'),shops,browserChanged,app.getAppPath())
      assistant=new BrowserAssistant(browser,userData,fetch,{model:()=>preferences.value.assistantModel,actions:()=>service?.actions})
      return browser
    },
    openFolder: async dir => {
      if (await shell.openPath(dir)) throw new Error('无法打开排班文件夹。')
    },
  })
  registerBrowser(windows,browser,join(paths.appData,'PushCenter'),assistant)
  registerUpdates(service)
  for (const [key, action] of service.actions) {
    const [scope, method] = key.split(':')
    handlersFor(windows, scope)(method, (window, input) => action(input, status => {
      if (!window.isDestroyed()) window.webContents.send('roi:progress', status)
    }))
  }
}

async function createWindow(background=false) {
  const window = new BrowserWindow({
    width: 1160,
    height: 808,
    autoHideMenuBar: true,
    minWidth: 360,
    minHeight: 440,
    show: false,
    backgroundColor: '#f4f6fb',
    webPreferences: {
      preload,
      additionalArguments:['--pushcenter-shops='+encodeURIComponent(JSON.stringify(shopLabels()))],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  windows.add(window)
  window.on('close',event=>{
    if (tray && !quitting) {
      event.preventDefault()
      window.hide()
    }
  })
  window.once('closed', () => windows.delete(window))
  window.once('ready-to-show', () => { if (!background || !tray) window.show() })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('did-start-navigation',(_event,_url,sameDocument,main)=>{
    if (main && !sameDocument) {ready=false;browser.place(window,null)}
  })

  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  if (devServer) {
    await window.loadURL(devServer)
  } else {
    await window.loadFile(renderer)
  }
}

function createTray() {
  const icon=nativeImage.createFromPath(join(app.getAppPath(),'src','assets','LOGO.ico'))
  const item=new Tray(icon.resize({width:20,height:20}))
  item.setToolTip('PushCenter 推送中心')
  item.setContextMenu(Menu.buildFromTemplate([
    {label:'打开推送中心',click:restore},
    {label:'内置浏览器',click:()=>browserChanged(true,true)},
    {label:'设置',click:()=>{restore();for (const win of windows) win.webContents.send('preferences:open')}},
    {type:'separator'},
    {label:'完全退出',click:()=>app.quit()},
  ]))
  item.on('click',restore)
  item.on('balloon-click',restore)
  return item
}

// 等计时器、采集、图片提交和会话落盘完成后，再让 Electron 销毁窗口。
app.on('before-quit',event=>{
  if (closed || !service) return
  event.preventDefault()
  if (quitting) return
  quitting=true
  void service.close().finally(()=>browser.close()).catch(()=>{
    console.error('退出时未能完整保存本机状态。')
  }).finally(()=>{
    tray?.destroy()
    closed=true
    app.quit()
  })
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance',restore)
  app.on('activate',restore)
  app.on('window-all-closed',()=>{if (!tray && !quitting) app.quit()})
  void app.whenReady().then(async()=>{
    await registerHandlers()
    if (process.platform==='win32') tray=createTray()
    await createWindow(process.argv.includes(backgroundFlag))
    // 便携包装器存活只表明开始解压。数据库和窗口就绪后，才通知助手可以移除旧包。
    const outer=process.env.PORTABLE_EXECUTABLE_FILE
    if(app.isPackaged && outer && updateToken && /^[a-f0-9]{32}$/.test(updateToken) &&
       process.argv.includes('--updated') && detectInstallation()==='portable') {
      await writeFile(join(dirname(outer),'.PushCenter-'+updateToken+'.ready'),'ready',{flag:'wx'})
        .catch(()=>console.error('未能确认新版启动，已保留旧版备份。'))
    }
  }).catch((error:unknown)=>{
    const reason=error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message :
      '请检查本机数据目录和程序文件。'
    console.error(error)
    dialog.showErrorBox('PushCenter 启动失败',reason)
    app.quit()
  })
}
