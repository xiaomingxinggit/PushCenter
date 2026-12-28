import { chromium } from 'playwright-core'
import { pictureSize, type PictureLayout } from '../src/center/attachments.ts'

// 专用无头窗口不接触商家的 Chrome 用户资料。只渲染已通过模板检查的内嵌 HTML。
export async function renderWebPicture(html: string, layout?: PictureLayout): Promise<Buffer> {
  const {width,scale,maxHeight}=pictureSize(layout,html)
  const browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: 15000 })
  try {
    const page = await browser.newPage({
      viewport: { width, height: 400 }, deviceScaleFactor: scale,
      javaScriptEnabled: false, offline: true, serviceWorkers: 'block',
    })
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => route.abort())
    await page.setContent(html, { waitUntil: 'load' })
    const size = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
    }))
    if (size.width !== width || size.height < 400 || size.height > maxHeight) {
      throw new Error('报告尺寸超出长图范围，请检查预览或导出 HTML。')
    }
    const capture = () => page.screenshot({ fullPage: true, type: 'png', scale: 'device', animations: 'disabled' })
    const data = await capture().catch(async error => {
      // Chrome 偶尔无法首次捕获视口外的内容。调整到报告实际高度后只重试截图，不重复导出或发送。
      if (!(error instanceof Error) || !error.message.includes('(Page.captureScreenshot): Unable to capture screenshot')) throw error
      await page.setViewportSize(size)
      return capture()
    })
    if (data.readUInt32BE(16) !== width * scale || data.readUInt32BE(20) !== size.height * scale) {
      throw new Error('图片生成不完整，请重新导出。')
    }
    return data
  } finally { await browser.close() }
}
