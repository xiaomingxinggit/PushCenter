// Run with npm run test:ui after a web build. All input files are synthetic.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import ExcelJS from 'exceljs'
import { checkLocalWeb } from './web-flow.mjs'
import trade from './trade-fixture.cjs'
import { mkdir, readFile } from 'node:fs/promises'

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1160, height: 808 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.goto(server.resolvedUrls.local[0])
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  async function link(name) {
    const nav = page.getByRole('navigation', { name:'主导航' })
    await nav.getByRole('link', {name, exact:true}).click()
    await nav.locator('a[aria-current="page"]').filter({hasText:name}).waitFor()
  }
  const preview = page.frameLocator('iframe[title="推送预览"]')
  await page.getByRole('heading', { name:'推送中心' }).waitFor()
  assert.ok(await button('导出 HTML').isDisabled())
  assert.equal(await page.getByLabel('推送模板').inputValue(), 'host-performance/daily')
  assert.equal(await page.locator('.brand img').evaluate(img => img.complete && img.naturalWidth === 750), true)
  await link('主播业绩')
  await click('数据来源')
  const store = '示例鞋类旗舰店'
  const book = new ExcelJS.Workbook()
  const today = new Date(Date.now() + 28800000).toISOString().slice(0, 10)
  book.addWorksheet('排班').addRows([[null, today], ['直播号', store], ['时间安排', '主播', '中控'],
    ['', '小林 9:00-10:00', '小吴 9:00-10:00'], ['', '兼职-小林 10:00-11:00']])
  book.addWorksheet('其他月份').addRows([[null, '2009-01-10'], ['直播号', store], ['时间安排', '主播', '中控'],
    ['', '小吴 9:00-10:00']])
  const file = (name, buffer) => ({ name, buffer, mimeType: 'application/octet-stream' })
  await page.getByLabel('导入排班表', { exact: true }).setInputFiles(file('排班.xlsx', await book.xlsx.writeBuffer()))
  await page.getByText('排班.xlsx', { exact: true }).waitFor()
  await page.getByLabel('排班工作表', { exact: true }).selectOption({label:'排班'})
  const data = ['日期,时段,消耗,GMV', today + ',09:00,20,80', today + ',10:00,10,70', today + ',11:00,999,9999']
  await page.getByLabel('导入' + store, { exact: true }).setInputFiles(file('小时明细.csv', Buffer.from(data.join('\n'))))
  await page.getByText('小时明细.csv', { exact: true }).waitFor()
  const otherStore = '示例官方旗舰店'
  await page.getByLabel('导入' + otherStore, {exact:true}).setInputFiles(
    file('无排班.csv', Buffer.from('日期,时段,消耗,GMV\n' + today + ',22:00,999,9999')))
  await page.getByText('无排班.csv', { exact: true }).waitFor()
  await page.getByText('分店导出', { exact: true }).click()
  await page.getByLabel('导出的店铺').selectOption(store)
  const [csv] = await Promise.all([page.waitForEvent('download'), click('小时明细 CSV')])
  assert.match(csv.suggestedFilename(), /\.csv$/)
  assert.match(await readFile(await csv.path(), 'utf8'), /10:00:00,10,70/)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await button('数据来源').evaluate(node => document.activeElement === node), true)
  for (const name of ['日','周','月']) {
    await click(name)
    assert.equal(await page.locator('.headline strong').innerText(), '5.00')
  }
  assert.equal(await page.locator('.summary div').nth(2).locator('small').innerText(), '1 / 3 家店匹配排班')
  await click('查看小林的班次')
  assert.equal(await page.getByRole('dialog').locator('tbody tr').count(), 2)
  await page.keyboard.press('Escape')
  await click('直播间')
  await page.getByText('小吴', { exact: true }).waitFor()
  await click('兼职计费')
  await page.getByText('前缀', { exact: true }).waitFor()
  await click('主播业绩')
  const [download] = await Promise.all([page.waitForEvent('download'), click('导出报表')])
  const exported = new ExcelJS.Workbook()
  await exported.xlsx.load(await readFile(await download.path()))
  assert.equal(exported.getWorksheet('按月').getCell('I2').value, 5)
  assert.equal(exported.getWorksheet('按月').getCell('A1').fill.fgColor.argb, 'FF012FA7')
  await mkdir('dist/check', { recursive: true })
  await link('推送中心')
  const input = page.getByLabel('日报日期', { exact:true })
  assert.equal(await input.inputValue(), new Date(Date.parse(today)-86400000).toISOString().slice(0,10))
  await click('后一天')
  assert.equal(await input.inputValue(), today)
  await preview.locator('.pc-ratio b').waitFor()
  assert.equal(await preview.locator('.pc-ratio b').innerText(), '5.00')
  assert.equal(await preview.locator('.pc-column').count(), 2)
  assert.equal(await preview.locator('.pc-people tbody tr').count(), 1)
  assert.equal(await preview.locator('.pc-person small').count(), 2)
  assert.equal(await preview.locator('img').evaluate(img => img.src.startsWith('data:image/jpeg;base64,') && img.naturalWidth === 750), true)
  assert.equal(await page.locator('iframe').getAttribute('sandbox'), '')
  const [html] = await Promise.all([page.waitForEvent('download'), click('导出 HTML')])
  assert.equal(html.suggestedFilename(), '主播业绩日报_' + today + '.html')
  const draft = await readFile(await html.path(), 'utf8')
  assert.equal(await page.locator('iframe').getAttribute('srcdoc'), draft)
  assert.match(draft, /#012fa7/)
  assert.match(draft, /150\.00/)
  assert.doesNotMatch(draft, /9,999\.00|999\.00|<script|\u00b7|undefined|NaN|Infinity/)
  // 用模拟剪贴板检查文本，不覆盖本机剪贴板。
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async value => { window.copied = value } }, configurable: true,
  }))
  await click('复制文本')
  await page.getByText('已复制推送文本。', { exact:true }).waitFor()
  const copy = await page.evaluate(() => window.copied)
  assert.match(copy, /整体 ROI 5\.00，成交 150\.00 元，消耗 30\.00 元/)
  assert.doesNotMatch(copy, /9,999\.00|999\.00|<script|\u00b7/)
  await click('手机')
  assert.equal(await page.locator('iframe').evaluate(node => node.clientWidth), 440)
  await click('电脑')
  assert.ok(await page.locator('iframe').evaluate(node => node.clientWidth) > 570)
  for (const [width,height] of [[1160,808],[360,740],[820,620],[320,640]]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({ colorScheme: width === 820 ? 'dark' : 'light' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))))
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    assert.equal(await preview.locator('body').evaluate(body => body.scrollWidth <= body.clientWidth), true)
    await page.screenshot({path:'dist/check/center-' + width + '.png', fullPage:true})
  }
  await click('昨天')
  assert.ok(await button('导出 HTML').isDisabled())
  assert.equal(await page.locator('iframe').count(), 0)
  await input.fill(today)
  await preview.locator('.pc-people').waitFor()
  await link('主播业绩')
  assert.equal(await page.locator('.headline strong').innerText(), '5.00')
  assert.equal(await button('月').getAttribute('aria-pressed'), 'true')
  await link('推送中心')
  assert.equal(await input.inputValue(), today)
  await link('主播业绩')
  for (const [width,height] of [[1160,808],[360,440],[820,620]]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({ colorScheme: width === 820 ? 'dark' : 'light' })
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({path:'dist/check/web-' + width + '.png', fullPage:true})
  }
  await click('上一期')
  await page.getByText('此时段没有排班', {exact:true}).waitFor()
  await click('今天')
  await link('推送中心')
  await click('前一天')
  await page.clock.setFixedTime(new Date(today + 'T16:01:00Z'))
  await click('昨天')
  assert.equal(await input.inputValue(), today)
  await link('运营汇总')
  await page.getByLabel('运营日期', {exact:true}).fill(today)
  const row = (factor) => ({
    ...Object.fromEntries(trade.indicators.map(m=>[m.key,0])),
    income_amt:1000*factor,pay_amt:900,pay_cnt:50*factor,pay_ucnt:30,per_usr_pay_amt:30,net_income_amt:950*factor,net_pay_cnt:41,
    refund_amt_pay_time:200,rfndsuc_amt_pay_time:90,refund_amt_rate:.1,refund_amt_one_hour_pay_time:50,
    refund_order_cnt_one_hour_pay_time:9,refund_order_cnt_pay_time:12,product_click_ucnt:600,product_click_pay_ucnt_ratio:.05,
    ad_cost:160,ad_costed_amt:80,ad_expense_ratio_without_refund:.2,
    overall_ad_expense_ratio_without_refund:.3,settlement_amt_pay_time:800,gpm:123.45*factor,
  })
  const batch = {source:'trade_shop_trade_overview',start:today,end:today,collectedAt:today+'T16:00:00Z',shops:[store,otherStore,'示例女鞋旗舰店'].map((shop,i) =>
    ({shop,indicators:trade.indicators,current:row(i+1),previous:row(1)}))}
  const importOps = async value => page.getByLabel('导入运营归档').setInputFiles(file('三店.json',Buffer.from(JSON.stringify(value))))
  await importOps({...batch,source:undefined})
  await page.getByText(/仅支持.*成交概览/).waitFor()
  assert.equal(await page.locator('.ops-shop').count(),0)
  await importOps(batch)
  await page.locator('.ops-shop').first().waitFor()
  assert.equal(await page.locator('.ops-shop').count(),3)
  await page.getByText('查看成交概览全部指标',{exact:false}).click()
  assert.equal(await page.locator('.ops-overview tbody tr').count(),58)
  assert.deepEqual(await page.locator('.ops-overview tr').filter({hasText:'千次曝光用户支付金额'}).locator('td').allTextContents(),['246.90','123.45','370.35'])
  await page.getByText('查看成交概览全部指标',{exact:false}).click()
  await page.getByText('查看 20 项字段来源').click()
  assert.equal(await page.locator('.ops-fields li').count(),20)
  assert.match(await page.locator('.ops-fields li').nth(5).innerText(),/净成交金额[\s\S]*直接读取/)
  assert.match(await page.locator('.ops-shop').first().innerText(),/净成交金额\s+1,900\.00/)
  await click('预览日报')
  assert.equal(await page.getByLabel('推送模板').inputValue(),'operations/day')
  const ops = preview.locator('.op-store')
  await ops.first().waitFor()
  assert.equal(await ops.count(),3)
  assert.equal(await preview.locator('.op-table').count(),3)
  assert.deepEqual(await preview.locator('.op-table').first().locator('thead th').allTextContents(),
    ['成交概览','官方旗舰店','鞋类旗舰店','女鞋旗舰店'])
  assert.deepEqual(await preview.locator('[data-metric="orders"] td').allTextContents(),['100','50','150'])
  const verifyNet = async () => {
    assert.equal(await preview.locator('[data-metric="gsv"] th').textContent(),'净成交金额')
    assert.deepEqual(await preview.locator('[data-metric="ad"] td').allTextContents(),['160.00','160.00','160.00'])
    assert.match(await preview.locator('.op-page footer').innerText(),/店铺绑定/)
    assert.deepEqual(await preview.locator('[data-metric="gsv"] td').allTextContents(),['1,900.00','950.00','2,850.00'])
    assert.deepEqual(await preview.locator('[data-metric="afterRoi"] td').allTextContents(),['11.88','5.94','17.81'])
  }
  await verifyNet()
  assert.equal(await preview.locator('.op-rate td small').count(),9)
  assert.equal(await preview.locator('.pc-people').isVisible(),false)
  await preview.getByText('主播业绩',{exact:true}).first().click()
  await preview.locator('.pc-people').waitFor()
  assert.equal(await ops.first().isVisible(),false)
  await page.emulateMedia({media:'print'})
  assert.equal(await preview.locator('article:visible').count(),2)
  await page.emulateMedia({media:'screen'})
  await preview.getByText('运营汇总',{exact:true}).first().click()
  await ops.first().waitFor()
  const [combined]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
  const both=await readFile(await combined.path(),'utf8')
  assert.equal(combined.suggestedFilename(),'日报.html')
  assert.equal(await page.locator('iframe').getAttribute('srcdoc'),both)
  assert.match(both,/小林/)
  assert.match(both,/女鞋旗舰店/)
  assert.doesNotMatch(both,/6,000\.00|9,999\.00|<script|\u00b7|undefined|NaN|Infinity/)
  await click('复制文本')
  await page.getByText('已复制推送文本。', { exact:true }).waitFor()
  assert.match(await page.evaluate(()=>window.copied),/女鞋旗舰店[\s\S]*小林/)
  assert.match(await page.evaluate(()=>window.copied),/净成交金额 1,900\.00[\s\S]*退后 ROI 11\.88/)
  await page.evaluate(()=>{window.desktopRuntime={platform:'win32',modules:{},prepareDingTalk:async req=>{
    window.testDispatch={name:req.name,contact:req.contact,format:req.format,images:req.images,html:new TextDecoder().decode(req.bytes)}
  }}})
  await click('前一天')
  assert.ok(await button('导出 HTML').isDisabled())
  await click('昨天')
  await click('钉钉推送')
  await page.getByLabel('钉钉昵称').fill('测试昵称')
  await page.getByLabel('真实姓名').fill('测试姓名')
  await page.getByLabel('职务').fill('测试岗位')
  await click('定位并复制附件')
  await page.getByText(/已核对联系人/).waitFor()
  const delivered=await page.evaluate(()=>window.testDispatch)
  assert.equal(delivered.html,both)
  assert.equal(delivered.name,'日报.html')
  assert.deepEqual(delivered.contact,{nickname:'测试昵称',realName:'测试姓名',role:'测试岗位'})
  assert.equal(delivered.format,'html')
  assert.deepEqual(delivered.images.map(i=>i.kind),['studio','shop'])
  for(const [i,kind,filename,template] of [[0,'studio','直播间-日报.png','host-performance/daily'],[1,'shop','抖店-日报.png','operations/shop-day']]){
    await click('钉钉推送')
    await page.getByLabel('钉钉昵称').fill('测试昵称')
    await page.getByLabel('真实姓名').fill('测试姓名')
    await page.getByLabel('职务').fill('测试岗位')
    await page.getByRole('radio',{name:'图片'}).check()
    await page.getByLabel(filename).check()
    await click('定位并复制附件')
    const next=await page.evaluate(()=>window.testDispatch)
    assert.equal(next.format,kind)
    assert.deepEqual(next.images,delivered.images)
    await page.getByLabel('推送模板').selectOption(template)
    const doc=await page.locator('iframe').getAttribute('srcdoc')
    assert.equal(doc,delivered.images[i].html)
    if (kind==='shop') await verifyNet()
    assert.doesNotMatch(doc,/id="show-ops"|id="show-hosts"/)
    await click('钉钉推送')
    assert.equal(await page.getByRole('radio').count(),2)
    await page.getByRole('radio',{name:'图片'}).check()
    await page.getByLabel(filename).check()
    await click('取消')
    await page.getByLabel('推送模板').selectOption('operations/day')
    await click('钉钉推送')
    await page.getByLabel('钉钉昵称').fill('测试昵称')
    await page.getByLabel('真实姓名').fill('测试姓名')
    await page.getByLabel('职务').fill('测试岗位')
    await click('取消')
  }
  await page.evaluate(()=>{delete window.desktopRuntime})
  for(const [period,name] of [['week','周报'],['month','月报']]){
    await link('运营汇总')
    await click(name)
    const start=new Date(today)
    if(period==='month') start.setUTCDate(1)
    else start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7)
    await importOps({...batch,start:start.toISOString().slice(0,10)})
    await click('预览'+name)
    await ops.first().waitFor()
    await verifyNet()
    const [item]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
    assert.equal(item.suggestedFilename(),name+'.html')
    const content=await readFile(await item.path(),'utf8')
    assert.match(content,/小林/)
    assert.doesNotMatch(content,/9,999\.00|<script|\u00b7|undefined|NaN|Infinity/)
  }
  await page.getByLabel('推送模板').selectOption('host-performance/daily')
  await page.clock.setFixedTime(new Date(today + 'T12:00:00Z'))
  await link('主播业绩')
  // 桌面端启动时发现暂停任务。恢复后模拟归档读取失败，检查界面不再卡住。
  await page.addInitScript(({bytes,day,shop}) => {
    let resumed = false
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async value => { window.copied = value } }, configurable: true,
    })
    const job = { id:'a', state:'paused', completed:1, message:'采集已暂停', warning:'', waiting:false,
      start:'2026-12-01',end:'2026-12-17',shop:'' }
    window.desktopRuntime = { saveExport: async (_name, bytes) => {
      window.savedHtml = new TextDecoder().decode(bytes)
      return true
    }, modules: { hostPerformance: {
      onProgress: () => () => {},
      savedSchedule: async () => ({bytes:new Uint8Array(bytes), downloadedAt:new Date().toISOString()}),
      connection: async () => ({ profile:'Default', hasToken:true }),
      loadHours: async () => {
        if (resumed) throw new Error('读取本机数据失败')
        return { hours:[9,10].map(hour => ({hour,store:shop,date:day,gmv:40,cost:10})), collectedAt:'' }
      },
      collectionStatus: async () => resumed ? { ...job, state:'completed', completed:3, message:'已完成' } : job,
      resume: async () => { resumed = true; return { ...job, state:'running' } },
    } } }
  }, {bytes:[...await book.xlsx.writeBuffer()],day:today,shop:store})
  await page.reload()
  await button('继续采集').waitFor()
  await click('数据来源')
  assert.ok(await page.getByLabel('导入' + store, {exact:true}).isDisabled())
  await page.keyboard.press('Escape')
  await click('继续采集')
  await page.getByText('读取本机数据失败', { exact:true }).waitFor()
  assert.ok(await button('一键更新').isEnabled())
  await link('推送中心')
  await input.fill(today)
  assert.match(await preview.locator('body').innerText(), /归档读取失败/)
  await click('导出 HTML')
  await page.getByText('已导出 HTML 文件。', {exact:true}).waitFor()
  assert.match(await page.evaluate(() => window.savedHtml), /归档读取失败/)
  await click('复制文本')
  assert.match(await page.evaluate(() => window.copied), /归档读取失败/)
  await link('主播业绩')
  await page.evaluate(bytes => {
    window.desktopRuntime.modules.hostPerformance.syncSchedule = async () => ({ bytes: new Uint8Array(bytes), sameContent: true,
      downloadedAt: new Date().toISOString() })
    window.desktopRuntime.modules.hostPerformance.collect = async range => ({
      id:'2', state:'stopped', completed:1, start:range.start, end:range.end, message:'采集已停止',
    })
  }, [...await book.xlsx.writeBuffer()])
  await click('一键更新')
  await page.getByText('排班内容未变', {exact:true}).waitFor()
  await link('推送中心')
  assert.match(await preview.locator('body').innerText(), /采集已停止/)
  await link('主播业绩')
  await page.emulateMedia({ colorScheme:'light', reducedMotion:'reduce' })
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))))
  const contrast = await page.locator('.host-workspace .segmented button[aria-pressed=false]').first().evaluate(element => {
    function luminance(rgb) {
      const values = rgb.match(/\d+/g).map(n => n / 255).map(n => n < .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
      return .2126 * values[0] + .7152 * values[1] + .0722 * values[2]
    }
    const fg = luminance(getComputedStyle(element).color)
    const bg = luminance(getComputedStyle(element.parentNode).backgroundColor)
    return (bg + .05) / (fg + .05)
  })
  assert.ok(contrast >= 4.5, String(contrast))
  assert.deepEqual(errors, [])
  console.log('Web UI smoke passed')
  await checkLocalWeb(browser, book, batch)
} finally {
  await browser?.close()
  await server.close()
}
