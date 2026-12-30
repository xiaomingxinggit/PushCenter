import { chromium } from 'playwright-core'
import { pictureSize, type DouyinPictureScale, type PictureLayout } from '../src/center/attachments.ts'
import { capturePicture } from '../electron/main/picture-tiles.ts'

// 专用无头窗口不接触商家的 Chrome 用户资料。只渲染已通过模板检查的内嵌 HTML。
export async function renderWebPicture(html: string, layout?: PictureLayout, pictureScale?: DouyinPictureScale): Promise<Buffer> {
  const {width,scale,maxHeight}=pictureSize(layout,html,pictureScale)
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
    return await capturePicture(width,size.height,scale,async clip=>{
      const capture = () => page.screenshot({ fullPage: true, clip, type: 'png', scale: 'device', animations: 'disabled' })
      return capture().catch(async error => {
        // Chrome 偶尔无法首次捕获视口外的内容。只重试当前区域，不重复导出或发送。
        if (!(error instanceof Error) || !error.message.includes('(Page.captureScreenshot): Unable to capture screenshot')) throw error
        await page.setViewportSize({width,height:clip.height})
        return capture()
      })
    })
  } finally { await browser.close() }
}
