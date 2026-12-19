import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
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
import { backgroundFlag, registerBrowser } from './browser/controls.ts'

const paths=runtimePaths()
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

function restore() {
  const win=[...windows][0]
  if (!win || quitting) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function browserChanged(reveal:boolean) {
  if (quitting) return
  if (reveal) restore()
  for (const window of windows) {
    if (!window.isDestroyed()) window.webContents.send('browser:change',reveal)
  }
}

async function registerHandlers() {
  const scheduleDir = process.env.PUSHCENTER_HOME ? paths.scheduleDir : join(app.getPath('desktop'), 'pushcenter')
  const center = handlersFor(windows, 'center')
  center('save-export', (window, request) => saveExport(scheduleDir, request, async (name, extension) => {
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
    return savePictures(result.filePaths[0], scheduleDir, request, renderPicture)
  })
  const native = app.isPackaged
    ? join(process.resourcesPath, 'native', 'ReadRoster.exe')
    : join(app.getAppPath(), 'dist', 'native', 'ReadRoster.exe')
  service = await createLocalService({
    appDir: app.getAppPath(), appData: paths.appData, local:paths.local, temp: app.getPath('temp'),
    native, scheduleDir, capture: renderPicture, renderDaily,
    createBrowser:shops=>browser=new ShopBrowser(join(paths.local,'PushCenter','shop-sessions'),shops,browserChanged),
    openFolder: async dir => {
      if (await shell.openPath(dir)) throw new Error('无法打开排班文件夹。')
    },
  })
  registerBrowser(windows,browser,join(paths.appData,'PushCenter'))
  for (const [key, action] of service.actions) {
    const [scope, method] = key.split(':')
    handlersFor(windows, scope)(method, async (window, input) => {
      try {
        return await action(input, status => {
          if (!window.isDestroyed()) window.webContents.send('roi:progress', status)
        })
      } finally {
        if (key === 'roi:sync' && !window.isDestroyed() && window.isVisible()) window.focus()
      }
    })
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
    if (main && !sameDocument) browser.place(window,null)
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
    {label:'内置浏览器',click:()=>browserChanged(true)},
    {type:'separator'},
    {label:'完全退出',click:()=>app.quit()},
  ]))
  item.on('click',restore)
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
  }).catch((error:unknown)=>{
    const reason=error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message :
      '请检查本机数据目录和程序文件。'
    console.error(error)
    dialog.showErrorBox('PushCenter 启动失败',reason)
    app.quit()
  })
}
