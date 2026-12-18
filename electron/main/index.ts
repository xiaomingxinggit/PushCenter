import { app, BrowserWindow, dialog, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveExport } from './save.ts'
import { handlersFor } from './ipc.ts'
import { savePictures } from './delivery.ts'
import { renderPicture } from './picture.ts'
import { createLocalService } from './local-service.ts'
import { shopLabels } from '../../src/center/shops.ts'

const preload = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
const renderer = fileURLToPath(new URL('../../dist/desktop/index.html', import.meta.url))

const windows = new Set<BrowserWindow>()

async function registerHandlers() {
  const scheduleDir = join(app.getPath('desktop'), 'pushcenter')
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
  const service = await createLocalService({
    appDir: app.getAppPath(), appData: app.getPath('appData'), temp: app.getPath('temp'),
    native, scheduleDir, capture: renderPicture,
    openFolder: async dir => {
      if (await shell.openPath(dir)) throw new Error('无法打开排班文件夹。')
    },
  })
  for (const [key, action] of service.actions) {
    const [scope, method] = key.split(':')
    handlersFor(windows, scope)(method, async (window, input) => {
      try {
        return await action(input, status => {
          if (!window.isDestroyed()) window.webContents.send('roi:progress', status)
        })
      } finally {
        if (key === 'roi:sync' && !window.isDestroyed()) window.show()
      }
    })
  }
  app.once('before-quit', () => { void service.close() })
}

async function createWindow() {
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
  window.once('closed', () => windows.delete(window))
  window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const devServer = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
  if (devServer) {
    await window.loadURL(devServer)
  } else {
    await window.loadFile(renderer)
  }
}

function openWindow() {
  void createWindow().catch((error: unknown) => {
    console.error('Unable to load the app window.', error)
    app.quit()
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => {
  const win = [...windows][0]
  if (win?.isMinimized()) win.restore()
  win?.show()
})

void app.whenReady().then(async () => {
  await registerHandlers()
  openWindow()
  app.on('activate', () => {
    if (windows.size === 0) openWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
