import { BrowserWindow } from 'electron'
import { pictureSize, type PictureLayout } from '../../src/center/attachments.ts'

// 对独立报告本身做高清整页截图。只加载内嵌资源，截图窗口没有预加载脚本、网络或 Node 权限。
export async function renderPicture(html: string, layout?: PictureLayout): Promise<Buffer> {
  const {width,scale,maxHeight}=pictureSize(layout,html)
  const win = new BrowserWindow({
    show: false, width, height: 400, useContentSize: true, backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false,
      offscreen: true, backgroundThrottling: false, partition: 'report-images',
    },
  })
  const contents = win.webContents
  const remote = contents.debugger
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('长图生成超时，请重新导出。')), 12000)
    })
    return await Promise.race([capture(), timeout])
  } finally {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }

  async function capture() {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', e => e.preventDefault())
    contents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
      (_, callback) => callback({ cancel: true }))
    // 先等页面加载完成，确保 Electron 已创建可以设置设备尺寸的渲染目标。
    await win.loadURL('data:text/html;charset=UTF-8;base64,' + Buffer.from(html).toString('base64'))
    remote.attach('1.3')
    await remote.sendCommand('Emulation.setDeviceMetricsOverride', {
      width, height: 400, deviceScaleFactor: scale, mobile: false,
    })
    await remote.sendCommand('Emulation.setScrollbarsHidden', { hidden: true })
    const { cssContentSize } = await remote.sendCommand('Page.getLayoutMetrics')
    const height = Math.ceil(cssContentSize.height)
    if (cssContentSize.width > width || !Number.isFinite(height) || height < 400 || height > maxHeight) {
      throw new Error('报告尺寸超出长图范围，请检查预览或导出 HTML。')
    }
    const { data } = await remote.sendCommand('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, fromSurface: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    })
    const png = Buffer.from(data, 'base64')
    if (png.length < 1000 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(16) !== width * scale
      || png.readUInt32BE(20) !== height * scale) throw new Error('图片生成不完整，请重新导出。')
    return png
  }
}
