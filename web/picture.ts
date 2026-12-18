import { chromium } from 'playwright-core'

// 专用无头窗口不接触商家的 Chrome 用户资料。只渲染已通过模板检查的内嵌 HTML。
export async function renderWebPicture(html: string): Promise<Buffer> {
  const width = 440, scale = 3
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
    if (size.width !== width || size.height < 400 || size.height > 5200) {
      throw new Error('报告尺寸超出长图范围，请检查预览或导出 HTML。')
    }
    const data = await page.screenshot({ fullPage: true, type: 'png', scale: 'device', animations: 'disabled' })
    if (data.readUInt32BE(16) !== width * scale || data.readUInt32BE(20) !== size.height * scale) {
      throw new Error('图片生成不完整，请重新导出。')
    }
    return data
  } finally { await browser.close() }
}
