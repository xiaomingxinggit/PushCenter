const test = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { enterFromDoudian } = require('../electron/collector/entry.cjs')
const { openShops, readIdentity } = require('../electron/collector/shop.cjs')

test('直播采集可核对千川头像内折叠的身份，拒绝缺少编号、错号和重复头像', { skip: process.platform !== 'win32' }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const home = 'https://qianchuan.jinritemai.com/home'
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html;charset=utf-8',
    body: `<header class="qc-navigator-account"><button data-auto-id="popover-hover-slot">
      <span class="account-info-container">头像<span class="account-info-box" hidden>
        <span class="shop-name">甲店</span><span class="shop-name gray">ID：42</span>
      </span></span></button></header>` }))
  await page.goto(home + '?aavid=42')
  assert.deepEqual(await readIdentity(page, true), { name: '甲店', account: '42' })
  const shops = await openShops(page, 'performance', AbortSignal.timeout(4000), () => {}, '甲店')
  const identity = await shops.select('甲店')
  assert.equal(identity.account, '42')
  await identity.verify()
  await shops.restore()
  await page.evaluate(() => { document.body.append(document.querySelector('header').cloneNode(true)) })
  assert.equal(await readIdentity(page, true), null)
  for (const suffix of ['', '?aavid=13', '?aavid=42&aavid=42']) {
    await page.goto(home + suffix)
    assert.equal(await readIdentity(page, true), null)
  }
  await page.goto(home + '?aavid=42')
  await page.locator('.shop-name.gray').evaluate(el => el.remove())
  assert.equal(await readIdentity(page, true), null)
})

test('抖店顶栏先显示后初始化，等首页和菜单就绪再点一次', { skip: process.platform !== 'win32' }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  let body
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/pending.png') return // 无关资源一直未返回
    if (url.pathname === '/slow.png') {
      await new Promise(resolve => setTimeout(resolve, 1600))
      return route.fulfill({ status: 204 })
    }
    return route.fulfill({ contentType: 'text/html;charset=utf-8',
      body: url.host === 'fxg.jinritemai.com' ? body : '<main>模拟千川</main>' })
  })
  const page = await context.newPage()
  for (const image of ['slow.png', '', 'pending.png']) {
    body = `<header><button>巨量千川</button></header>
      <div style="margin-top:180px">巨量千川</div>${image ? '<img src="/' + image + '">' : ''}
      <script>
        let ready = ${image === 'pending.png'}
        window.clicks = 0
        onload = () => setTimeout(() => { ready = true }, 650)
        document.addEventListener('click', () => {
          window.clicks++
          window.open('https://qianchuan.jinritemai.com/' + (ready ? 'home' : 'early'))
        })
      </script>`
    const popup = await enterFromDoudian(page, AbortSignal.timeout(9000), () => {}, { embedded: true })
    assert.equal(popup.url(), 'https://qianchuan.jinritemai.com/home')
    assert.equal(await page.evaluate(() => window.clicks), 1)
    await popup.close()
  }
})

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
