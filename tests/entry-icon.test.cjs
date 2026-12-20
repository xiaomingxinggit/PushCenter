const test = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { enterFromDoudian } = require('../electron/collector/entry.cjs')

test('窄屏抖店从唯一的千川图标进入，标题和可见文字重合时只点击一次', { skip: process.platform !== 'win32' }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 500, height: 700 } })
  let header
  // 所有店铺页面由本地内存响应。页面下方的同名文字不是顶部入口。
  await context.route('**/*', route => route.fulfill({
    contentType: 'text/html;charset=utf-8',
    body: new URL(route.request().url()).host === 'fxg.jinritemai.com'
      ? `<header>${header}</header><div style="margin-top:180px">巨量千川</div>`
      : '<main>模拟千川</main>',
  }))
  const page = await context.newPage()
  const enter = () => enterFromDoudian(page, AbortSignal.timeout(5000), () => {}, { embedded: true })
  const button = (label, body = '★') =>
    `<button ${label} onclick="window.open('https://qianchuan.jinritemai.com/home')">${body}</button>`
  for (const entry of [button('aria-label="巨量千川"'), button('title="巨量千川"'),
    button('title="巨量千川"', '<span>巨量千川</span>'), button('aria-label="巨量千川"', '巨量千川')]) {
    header = entry + button('title="巨量千川帮助"')
    const popup = await enter()
    assert.equal(popup.url(), 'https://qianchuan.jinritemai.com/home')
    await popup.close()
  }
  header = button('aria-label="巨量千川"') + button('title="巨量千川"')
  await assert.rejects(enter(), /多个巨量千川入口/)
  header = button('title="巨量千川帮助"')
  await assert.rejects(enter(), /无法确认抖店顶部/)
})
