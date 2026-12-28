// Run with npm run test:ui after a web build. All input files are synthetic.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import ExcelJS from 'exceljs'
import { checkLocalWeb } from './web-flow.mjs'
import { checkDingTalkProgress } from './dingtalk-progress.mjs'
import { checkVideoReports } from './video-ui.mjs'
import { checkPddReports } from './pdd-ui.mjs'
import trade from './trade-fixture.cjs'
import { calendarDays, rangeFor } from '../src/center/common.ts'
import { renderDaily } from '../dist/report/daily-preview.js'
import { mkdir, readFile } from 'node:fs/promises'

function textContrast(element) {
  function luminance(rgb) {
    const scale=rgb.startsWith('color(srgb')?1:255
    const values = rgb.match(/[\d.]+/g).map(n => n / scale).map(n => n < .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    return .2126 * values[0] + .7152 * values[1] + .0722 * values[2]
  }
  const style=getComputedStyle(element)
  const fg=luminance(style.color)
  const bg=luminance(style.backgroundColor==='rgba(0, 0, 0, 0)'?getComputedStyle(element.parentNode).backgroundColor:style.backgroundColor)
  return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)
}

async function checkSaleGroups(root) {
  const shops=['官方旗舰店','鞋类旗舰店','女鞋旗舰店']
  const cards=root.locator('.high[data-trend-shop]')
  const channels=root.locator('table.channel[data-channel-shop]')
  const palette=nodes=>nodes.evaluateAll(items=>items.map(item=>[
    item.dataset.trendShop??item.dataset.channelShop??item.dataset.store,getComputedStyle(item).getPropertyValue('--t').trim(),
  ]))
  const colors=await palette(cards)
  assert.deepEqual(colors.map(([name])=>name),shops)
  assert.equal(new Set(colors.map(([,tone])=>tone)).size,3)
  assert.deepEqual(await palette(root.locator('.single tbody[data-store]')),colors,'概览与全店对照的店铺和配色一致')
  assert.deepEqual(await root.locator('.single .metric-estimatedCommission th').allTextContents(),Array(3).fill('预估达人佣金'))
  assert.deepEqual(await root.locator('.single td[data-value="estimatedCommission"]:not(.mtd)').allTextContents(),
    ['0.00','89.09','112.23'])
  assert.deepEqual(await palette(channels),colors,'概览与分渠道的店铺和配色一致')
  assert.deepEqual(await channels.locator('thead th:first-child').allTextContents(),shops)
  assert.deepEqual(await channels.locator('thead th[scope="col"]').evaluateAll(cells=>cells.map(th=>th.firstChild.textContent)),
    Array(3).fill(['全店','自营','合作']).flat())
  assert.deepEqual(await channels.locator('tbody th[scope="rowgroup"]').allTextContents(),
    Array(3).fill(['直播','商品卡','短视频']).flat())
  const segments=[['allLive','live','partnerLive'],['allCard','card','partnerCard'],['allVideo','video','partnerVideo']]
  const expected=segments.flatMap(keys=>['gmv','gsv','ad','roi','netRoi'].flatMap(metric=>keys.map(key=>[key,metric])))
  assert.deepEqual(await channels.evaluateAll(tables=>tables.map(table=>Array.from(table.querySelectorAll('td'),
    cell=>[cell.dataset.segment,cell.dataset.metric]))),Array(3).fill(expected))
  assert.equal(await channels.locator('td .pair small.dod').count(),135)
  for(const th of await channels.locator('thead th:first-child').all()) assert.ok(await th.evaluate(textContrast)>=4.5)
}

const channelValues=(root,segment,metric)=>root.locator(
  'table.channel td[data-segment="'+segment+'"][data-metric="'+metric+'"] .pair > span').allTextContents()

async function checkMonthlyColumns(browser,daily) {
  const date='2026-05-31'
  const batches=calendarDays({start:'2026-04-01',end:date}).map(day=>({...daily,start:day,end:day,
    shops:daily.shops.map(store=>({...store,estimatedCommission:day.startsWith('2026-05')?60:31,
      current:{...store.current,income_amt:950123.45}}))}))
  const {images}=renderDaily({kind:'douyin',period:'month',date,batches})
  const page=await browser.newPage({offline:true,javaScriptEnabled:false,viewport:{width:1970,height:6200}})
  try {
    await page.setContent(images[0].html)
    const report=page.locator('#douyin-page')
    assert.equal(await report.getAttribute('data-layout'),'split')
    assert.deepEqual(await report.evaluate(el=>[el.offsetWidth,el.scrollWidth<=el.clientWidth+1,el.scrollHeight<=6200]),
      [1970,true,true])
    const dates=calendarDays({start:'2026-05-01',end:date})
    const weeks=[0,3,10,17,24].map((start,i,offsets)=>['month',...dates.slice(start,offsets[i+1]),'part'])
    weeks.at(-1).push('total')
    const columns=await report.locator('table.matrix').evaluateAll(tables=>tables.map(table=>
      Array.from(table.querySelectorAll('tbody tr'),row=>Array.from(row.querySelectorAll('td'),td=>td.dataset.column))))
    assert.deepEqual(columns,weeks.map(week=>Array(18).fill(week)),'每段三店六项逐日展开，最后一段增加整月汇总')
    const commission=report.locator('.matrix .metric-estimatedCommission')
    assert.deepEqual(await commission.locator('td[data-column="total"] span').allTextContents(),Array(3).fill('1,860.00'))
    assert.deepEqual(await commission.locator('td[data-column="total"] small').allTextContents(),Array(3).fill('↑100.00%'))
    assert.deepEqual(await commission.locator('td[data-column="2026-05-31"]').allTextContents(),Array(3).fill('60.00'))
    assert.equal(await commission.locator('td.value small').count(),0)
    assert.deepEqual(await report.locator('td[data-column="total"][data-value="gmv"] span').allTextContents(),
      Array(3).fill('29,453,826.95'))
  } finally {await page.close()}
}

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, ignoreDefaultArgs:['--hide-scrollbars'] })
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
  // 复现从日报切到主播业绩再返回。同一份预览不能重载或丢掉阅读位置。
  await page.setViewportSize({width:1600,height:660})
  await click('手机')
  const reading = await preview.locator('body').evaluate(() => {
    window.scrollTo(0, 80)
    return [performance.timeOrigin, window.scrollY]
  })
  assert.ok(reading[1] > 0)
  const frameBox=()=>page.locator('iframe[title="推送预览"]').boundingBox()
  const before=await frameBox()
  await link('主播业绩')
  assert.equal(await page.locator('.headline strong').innerText(), '5.00')
  assert.equal(await button('月').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('region',{name:'推送预览'}).count(),0)
  assert.deepEqual(await frameBox(),before,'隐藏的预览保留原视口，避免切回时重新绘制空白帧')
  assert.equal(await page.locator('iframe[title="推送预览"]').evaluate(frame=>!!frame.closest('[inert]')),true)
  await link('推送中心')
  assert.equal(await input.inputValue(), today)
  assert.deepEqual(await preview.locator('body').evaluate(() => [performance.timeOrigin, window.scrollY]), reading,
    '返回推送中心后原预览应立即可读')
  assert.equal(await button('手机').getAttribute('aria-pressed'),'true')
  await click('电脑')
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
  await page.setViewportSize({width:1600,height:980})
  await page.getByText('查看成交概览全部指标',{exact:false}).click()
  assert.equal(await page.locator('.ops-overview tbody tr').count(),58)
  assert.deepEqual(await page.locator('.ops-overview tr').filter({hasText:'千次曝光用户支付金额'}).locator('td').allTextContents(),['246.90','123.45','370.35'])
  const navPositions = () => page.locator('.brand, .topbar nav a').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().x))
  const longPositions = await navPositions()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight>innerHeight))
  await link('推送中心')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight))
  assert.deepEqual(await navPositions(),longPositions,'长短页面切换时导航不应随滚动条左右闪动')
  await link('运营汇总')
  await page.setViewportSize({width:820,height:620})
  await page.getByText('查看成交概览全部指标',{exact:false}).click()
  await page.getByText('查看 20 项字段来源').click()
  assert.equal(await page.locator('.ops-fields li').count(),20)
  assert.match(await page.locator('.ops-fields li').nth(5).innerText(),/净成交金额[\s\S]*直接读取/)
  assert.match(await page.locator('.ops-shop').first().innerText(),/净成交金额\s+1,900\.00/)
  // 切换工作区沿用同一天的三店数据，历史全店归档不会被当作九组明细。
  await link('抖音每日数据')
  assert.equal(await page.getByLabel('抖音数据日期').inputValue(),today)
  await page.getByText(/缺少完整的载体明细/).waitFor()
  const daily={...batch,shops:batch.shops.map((r,i)=>{
    const segments=trade.segments(r.current)
    segments.video.current.ad_cost=i===0?null:i===1?0:15.5
    return {...r,segments,estimatedCommission:[89.09,0,112.23][i]}
  })}
  const importDaily=value=>page.getByLabel('导入三店归档').setInputFiles(file('每日.json',Buffer.from(JSON.stringify(value))))
  await importDaily(daily)
  await checkMonthlyColumns(browser,daily)
  const summary=page.locator('.douyin-summary')
  await summary.locator('table.channel').first().waitFor()
  await checkSaleGroups(summary)
  await click('原始大小')
  assert.ok(await summary.evaluate(el=>el.scrollWidth>el.clientWidth))
  await click('适合宽度')
  assert.ok(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await channelValues(summary,'video','ad'),['0.00','—','15.50'])
  assert.deepEqual(await channelValues(summary,'video','roi'),['—','—','6.58'])
  await page.getByText('查看十组原始指标').click()
  const table=page.getByRole('table',{name:'分组对比'})
  await table.waitFor()
  assert.equal(await table.locator('tbody tr').count(),10)
  const scopeValues=name=>table.locator('tr').filter({hasText:name}).locator('td').allTextContents()
  assert.deepEqual(await scopeValues('自营短视频'),['0.00','—','15.50'])
  assert.deepEqual(await scopeValues('全店不限'),['160.00','160.00','160.00'])
  for(const [key,value] of [['全店直播','17.00'],['全店商品卡','19.00'],['全店短视频','18.00']])
    assert.deepEqual(await scopeValues(key),Array(3).fill(value))
  const metric=page.getByLabel('对比指标')
  assert.equal(await metric.locator('option').count(),58)
  await metric.selectOption('income_amt')
  assert.deepEqual(await scopeValues('合作直播'),['104.00','104.00','104.00'])
  assert.deepEqual(await scopeValues('合作短视频'),['105.00','105.00','105.00'])
  assert.deepEqual(await scopeValues('合作商品卡'),['106.00','106.00','106.00'])
  await click('合作商品卡')
  await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))))
  assert.ok(await button('合作商品卡').evaluate(textContrast)>=4.5,
    '鼠标悬停在已选择的分组上仍应保持高对比度')
  const detail=page.locator('.daily-indicators')
  assert.equal(await detail.locator('tbody tr').count(),58)
  assert.equal(await detail.locator('caption').count(),4)
  await click('上期')
  assert.deepEqual(await scopeValues('全店直播'),['57.00','57.00','57.00'])
  assert.deepEqual(await scopeValues('合作商品卡'),['56.00','56.00','56.00'])
  const income=detail.getByRole('rowheader',{name:'成交金额',exact:true}).locator('..')
  assert.deepEqual(await income.locator('td').allTextContents(),['56.00','56.00','56.00'])
  await click('本期')
  await button('自营直播').press('Enter')
  assert.equal(await button('自营直播').getAttribute('aria-pressed'),'true')
  assert.deepEqual(await income.locator('td').allTextContents(),['101.00','101.00','101.00'])
  await metric.selectOption('ad_cost')
  for (const [width,height] of [[1440,960],[1160,808],[820,620],[440,800],[320,600]]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme:width===820?'dark':'light'})
    await checkSaleGroups(summary)
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.ok(await page.locator('.daily-comparison,.daily-indicators').evaluateAll(sections=>
      sections.every(section=>Array.from(section.querySelectorAll('.ops-table-wrap')).every(el=>el.scrollWidth<=el.clientWidth+1))),
      '窄屏完整显示三店数据 '+width)
    await page.evaluate(()=>window.scrollTo(0,0))
    await page.screenshot({path:'dist/check/douyin-'+width+'.png'})
  }
  await page.setViewportSize({width:1160,height:808})
  await page.getByText('查看十组原始指标').click()
  await click('预览日报')
  const douyinPage=preview.locator('#douyin-page')
  await douyinPage.waitFor()
  await checkSaleGroups(douyinPage)
  assert.equal(await page.getByLabel('推送模板').inputValue(),'douyin-daily/douyin-day')
  for (const [segment,roi] of [['partnerLive','7.43'],['partnerVideo','7.00'],['partnerCard','6.63']])
    assert.deepEqual(await channelValues(douyinPage,segment,'roi'),Array(3).fill(roi))
  assert.deepEqual(await channelValues(douyinPage,'live','roi'),['9.18','9.18','9.18'])
  assert.deepEqual(await channelValues(douyinPage,'live','netRoi'),['172.73','86.36','259.09'])
  assert.deepEqual(await channelValues(douyinPage,'allLive','ad'),['17.00','17.00','17.00'])
  assert.deepEqual(await douyinPage.locator('.channel .dod').allTextContents(),Array(135).fill('—'))
  assert.equal(await button('手机').count()+await button('电脑').count(),0)
  assert.equal(await button('适合宽度').getAttribute('aria-pressed'),'true')
  const canvas=page.locator('.center-canvas')
  const fits=()=>canvas.evaluate(el=>el.scrollWidth<=el.clientWidth+1)
  assert.ok(await fits())
  await click('原始大小')
  assert.equal(await button('原始大小').getAttribute('aria-pressed'),'true')
  assert.equal(await fits(),false)
  assert.equal((await frameBox()).width,1870)
  const layout=selector=>douyinPage.locator(selector).evaluateAll(nodes=>nodes.map(el=>{
    const {x,y}=el.getBoundingClientRect()
    return [Math.round(x),Math.round(y)]
  }))
  const cards=await layout('.high')
  for(const row of [cards,await layout('table.single'),await layout('table.channel')]){
    assert.equal(new Set(row.map(([,y])=>y)).size,1,'宽图三店横排')
    assert.equal(new Set(row.map(([x])=>x)).size,3)
    assert.deepEqual(row.map(([x])=>x),cards.map(([x])=>x),'三店概览、全店对照和分渠道列对齐')
  }
  assert.equal(await douyinPage.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
  const [douyinFile]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
  assert.equal(douyinFile.suggestedFilename(),'抖音数据日报_'+today+'.html')
  const douyinHtml=await readFile(await douyinFile.path(),'utf8')
  assert.doesNotMatch(douyinHtml,/全店不限|合作不限|载体不限|退款率|\u00b7|NaN|Infinity|undefined/)
  assert.match(douyinHtml,/全店直播[\s\S]+全店商品卡[\s\S]+全店短视频/)
  assert.match(douyinHtml,/合作直播[\s\S]+合作商品卡[\s\S]+合作短视频/)
  await click('适合宽度')
  assert.ok(await fits())
  assert.equal(await page.locator('iframe[title="推送预览"]').getAttribute('srcdoc'),douyinHtml)
  // 切换同一视口下的所有模板和周期，不能移动左栏或改变右侧预览外框。
  const templateSelect=page.getByLabel('推送模板')
  const geometry=()=>page.locator('.center-home, .center-options, .center-preview').evaluateAll(nodes=>
    nodes.map(node=>{const {x,width}=node.getBoundingClientRect();return [x,width]}))
  const keys=await templateSelect.locator('option').evaluateAll(options=>options.map(o=>o.value))
  for (const width of [1968,1160,820,440]) {
    await page.setViewportSize({width,height:820})
    await templateSelect.selectOption('host-performance/daily')
    const normal=await geometry()
    for (const key of keys) {
      await templateSelect.selectOption(key)
      assert.deepEqual(await geometry(),normal,'推送模板外框位移 '+key+' '+width)
    }
    await templateSelect.selectOption('douyin-daily/douyin-day')
    await douyinPage.waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await page.setViewportSize({width:1160,height:808})
  await link('运营汇总')
  assert.equal(await page.getByLabel('运营日期',{exact:true}).inputValue(),today)
  await click('预览日报')
  assert.equal(await page.getByLabel('推送模板').inputValue(),'operations/shop-day')
  assert.equal(await button('电脑').getAttribute('aria-pressed'),'true')
  assert.equal(await button('手机').count(),1)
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
  assert.equal(await page.locator('#message-template option').count(),15)
  assert.equal(await page.locator('[data-scope=bundle]').count(),0)
  assert.equal(await preview.locator('.edition-tabs').count(),0)
  await page.emulateMedia({media:'print'})
  assert.equal(await preview.locator('article:visible').count(),1)
  await page.emulateMedia({media:'screen'})
  const [shopFile]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
  const shopHtml=await readFile(await shopFile.path(),'utf8')
  assert.equal(shopFile.suggestedFilename(),'抖店运营日报_'+today+'.html')
  assert.equal(await page.locator('iframe').getAttribute('srcdoc'),shopHtml)
  assert.match(shopHtml,/女鞋旗舰店/)
  assert.doesNotMatch(shopHtml,/小林|6,000\.00|9,999\.00|<script|\u00b7|undefined|NaN|Infinity/)
  await click('复制文本')
  await page.getByText('已复制推送文本。', { exact:true }).waitFor()
  assert.match(await page.evaluate(()=>window.copied),/女鞋旗舰店/)
  assert.doesNotMatch(await page.evaluate(()=>window.copied),/小林/)
  assert.match(await page.evaluate(()=>window.copied),/净成交金额 1,900\.00[\s\S]*退后 ROI 11\.88/)
  await page.evaluate(()=>{window.desktopRuntime={platform:'win32',modules:{},prepareDingTalk:async req=>{
    window.testDispatch={name:req.name,contact:req.contact,format:req.format,images:req.images,html:new TextDecoder().decode(req.bytes)}
  }}})
  await click('前一天')
  assert.ok(await button('导出 HTML').isDisabled())
  await click('昨天')
  const copyAttachment=async(filename)=>{
    await click('钉钉推送')
    if(filename) await page.getByRole('radio',{name:filename}).check()
    await click('填写联系人')
    await page.getByLabel('钉钉昵称').fill('测试昵称')
    await page.getByLabel('真实姓名').fill('测试姓名')
    await page.getByLabel('职务').fill('测试岗位')
    await click('使用联系人')
    await click('定位并复制附件')
    await page.getByText(/已复制。请在该单聊/).waitFor()
    await click('结束复制')
    return page.evaluate(()=>window.testDispatch)
  }
  const delivered=await copyAttachment()
  assert.equal(delivered.html,shopHtml)
  assert.equal(delivered.name,'抖店运营日报_'+today+'.html')
  assert.deepEqual(delivered.contact,{nickname:'测试昵称',realName:'测试姓名',role:'测试岗位'})
  assert.equal(delivered.format,'html')
  assert.deepEqual(delivered.images.map(i=>i.kind),['shop'])
  for(const [kind,filename,template] of [['studio','直播间-日报.png','host-performance/daily'],['shop','抖店-日报.png','operations/shop-day']]){
    await page.getByLabel('推送模板').selectOption(template)
    await button('钉钉推送').waitFor()
    const doc=await page.locator('iframe').getAttribute('srcdoc')
    const next=await copyAttachment(filename)
    assert.equal(next.format,kind)
    assert.deepEqual(next.images,[{kind,html:doc}])
    if(kind==='shop') await verifyNet()
    assert.doesNotMatch(doc,/id="show-ops"|id="show-hosts"/)
    await click('钉钉推送')
    assert.equal(await page.getByRole('radio').count(),2)
    await click('取消')
  }
  await page.evaluate(()=>{delete window.desktopRuntime})
  for(const [period,name] of [['week','周报'],['month','月报']]){
    await link('运营汇总')
    await click(name)
    const range=rangeFor(today,period,new Date(Date.parse(today)+86400000).toISOString().slice(0,10))
    await importOps({...batch,...range})
    await click('预览'+name)
    await ops.first().waitFor()
    await verifyNet()
    const [item]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
    assert.equal(item.suggestedFilename(),'抖店运营'+name+'_'+range.start+'.html')
    const content=await readFile(await item.path(),'utf8')
    assert.doesNotMatch(content,/小林/)
    assert.doesNotMatch(content,/9,999\.00|<script|\u00b7|undefined|NaN|Infinity/)
  }
  await checkVideoReports(page,link,click)
  await checkPddReports(page)
  await page.getByLabel('推送模板').selectOption('host-performance/daily')
  await input.fill(today)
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
  const contrast = await page.locator('.host-workspace .segmented button[aria-pressed=false]').first().evaluate(textContrast)
  assert.ok(contrast >= 4.5, String(contrast))
  assert.deepEqual(errors, [])
  await checkDingTalkProgress(browser,server.resolvedUrls.local[0])
  console.log('Web UI smoke passed')
  await checkLocalWeb(browser, book, daily)
} finally {
  await browser?.close()
  await server.close()
}
