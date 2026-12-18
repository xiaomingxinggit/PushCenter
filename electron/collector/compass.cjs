// 参考 DouyinShopDataAggregationPlatform 的罗盘首页查询和三店身份校验，见 README。
// 每家店使用独立的 Chrome 用户资料，只读取同源报表，不保存或改写用户的指标配置。
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { stat } = require('node:fs/promises')
const { ReportError } = require('./network.cjs')

const origin = 'https://compass.jinritemai.com'
const home = '/compass_api/shop/common/homepage/'
const shopIds = Object.create(null)
const labels = new Map()
function configureShops(rows) {
  for (const name of Object.keys(shopIds)) delete shopIds[name]
  labels.clear()
  for (const {name,label,compassId} of rows) {
    shopIds[name]=compassId
    labels.set(name,label)
  }
}
configureShops(require('./shops.example.json').shops)
const overlap = { income_amt:3, pay_amt:3, refund_amt_pay_time:3, refund_amt_rate:4 }
const overview = {
  ...overlap, pay_cnt:5, pay_ucnt:5, per_usr_pay_amt:3, net_income_amt:3, net_pay_cnt:5,
  rfndsuc_amt_pay_time:3, refund_amt_one_hour_pay_time:3, refund_order_cnt_one_hour_pay_time:5,
  refund_order_cnt_pay_time:5, product_click_ucnt:5, product_click_pay_ucnt_ratio:4,
}
const income = {
  ...overlap, ad_costed_amt:3, ad_costed_expense_ratio_without_refund:4, cost_amt:3,
  overall_ad_costed_expense_ratio_without_refund:4, settlement_amt_pay_time:3,
  real_commission:3, shop_serv_amt:3,
}

function checkedShop(shop) {
  if (!Object.hasOwn(shopIds, shop?.account_name) || shopIds[shop.account_name] !== String(shop.account_id)) {
    throw new ReportError('罗盘店铺名称与编号不符，请检查专用窗口的登录店铺。')
  }
  return shop.account_name
}

function queries({ start, end }) {
  const day = date => date.replaceAll('-', '/') + ' 00:00:00'
  const base = {begin_date:day(start), end_date:day(end), date_type:'999', activity_id:'', operate_type:'0'}
  return [
    home + 'core_index_v3?' + new URLSearchParams({...base, index_selected:Object.keys(overview).join(',')}),
    home + 'summary_core_index_v3?' + new URLSearchParams({...base,
      select_ad_expense_ratio:'ad_costed_expense_ratio_without_refund,overall_ad_costed_expense_ratio_without_refund',
      select_ad_cost:'ad_costed_amt', select_settlement_amt:'settlement_amt_pay_time', has_deposit_pay_amt:'true',
    }),
  ]
}

function readCard(body, fields) {
  const card = fields === income ? '罗盘收支统计' : '罗盘经营概览'
  if (body?.st === 100008) {
    throw new ReportError(card + '日期校验失败（100008），请确认该日期已出数后再采集。')
  }
  if (Number.isInteger(body?.httpStatus)) throw new ReportError(card + '读取失败（HTTP ' + body.httpStatus + '）。')
  if (Number.isInteger(body?.st) && body.st !== 0) {
    throw new ReportError(card + '查询失败（状态码 ' + body.st + '），请检查日期、登录及读取权限。')
  }
  const rows = body?.data?.module_data?.homepage_core_index?.compass_general_multi_index_card_value?.data
  if (body?.st !== 0 || !Array.isArray(rows) || rows.length !== 1) throw new ReportError('罗盘首页查询失败，请检查日期和店铺权限。')
  const output = {current:{},previous:{}}
  for (const [key, expected] of Object.entries(fields)) {
    const cell = rows[0]?.[key]?.index_value
    if (!cell?.value) throw new ReportError('罗盘首页缺少字段 ' + key)
    const read = field => {
      if (field?.value == null) return null
      if (field.unit !== expected || !Number.isFinite(field.value) ||
        (expected === 5 && (!Number.isSafeInteger(field.value) || field.value < 0))) {
        throw new ReportError('罗盘指标单位或数值异常 ' + key)
      }
      return expected === 3 ? field.value / 100 : field.value
    }
    output.current[key] = read(cell.value)
    output.previous[key] = read(cell.last_value)
  }
  return output
}

function checkPeriod(body, range, shop) {
  // 部分版本只返回卡片。存在时间或店铺回显时逐一核对，缺少回显时依赖请求 URL 和采集前后的账号身份。
  if (!body || !range) return
  for (const [key, date] of [['begin_date', range.start], ['end_date', range.end]]) {
    if (body[key] != null && String(body[key]).slice(0,10).replaceAll('/', '-') !== date) {
      throw new ReportError('罗盘回显日期与查询不符，未保存。')
    }
  }
  if (shop && body.shop_id != null && String(body.shop_id) !== shopIds[shop]) throw new ReportError('罗盘回显店铺不符。')
}

function combine(overviewBody, incomeBody, range, shop) {
  for (const response of [overviewBody, incomeBody]) {
    checkPeriod(response?.data, range, shop)
    checkPeriod(response?.data?.module_data?.homepage_core_index, range, shop)
  }
  const a = readCard(overviewBody, overview)
  const b = readCard(incomeBody, income)
  for (const key of Object.keys(overlap)) {
    if (a.current[key] !== b.current[key]) throw new ReportError('同店经营和收支数据暂不一致，请稍后重新采集。')
    if (a.previous[key] !== null && b.previous[key] !== null && a.previous[key] !== b.previous[key]) {
      throw new ReportError('同店上期经营和收支数据不一致，请重新采集。')
    }
    if (b.previous[key] === null) b.previous[key] = a.previous[key]
  }
  return {current:{...a.current,...b.current}, previous:{...a.previous,...b.previous}}
}

async function isDirectory(path) {
  try { return (await stat(path)).isDirectory() }
  catch (error) {
    if (error.code === 'ENOENT') return false
    throw new ReportError('无法访问 Chrome 的店铺资料目录。')
  }
}

// 使用各自的 Chrome 登录窗口。只允许固定店铺目录，不读取或复制 Cookie。
async function dedicatedProfile(local, name, exists = isDirectory) {
  if (!Object.hasOwn(shopIds, name)) throw new ReportError('未配置此店铺。')
  const own = join(local, 'PushCenter', 'live-chrome', name)
  const previous = join(local, 'w-assistant', 'live-chrome', name)
  return await exists(own) || !await exists(previous) ? own : previous
}

async function collectShops(signal, read, completed, protectedShop=()=>false) {
  signal.throwIfAborted()
  // 避免一家店先发起查询并报错，提前关闭其他仍在等待人工验证的窗口。
  const shops = Object.keys(shopIds)
  const stops = shops.map(()=>new AbortController())
  const checked = new Set()
  let preflightError
  const gate = Promise.withResolvers()
  signal.addEventListener('abort', gate.resolve, { once:true })
  async function ready(shop,running) {
    running.throwIfAborted()
    checked.add(shop)
    if (checked.size === shops.length) gate.resolve()
    await gate.promise
    running.throwIfAborted()
    if (preflightError) throw preflightError
  }
  let count = 0
  const results = await Promise.allSettled(shops.map(async (shop, index) => {
    const running=AbortSignal.any([signal,stops[index].signal])
    try {
      const data = await read(shop, running, index, () => ready(shop,running))
      running.throwIfAborted()
      completed(shop, ++count)
      return data
    } catch (error) {
      // 预检失败时释放普通窗口，正在人工验证的店仍等用户处理完。
      if (checked.size < shops.length && !preflightError && !signal.aborted) {
        preflightError = error
        shops.forEach((name,i)=>{ if (!protectedShop(name)) stops[i].abort(error) })
        gate.resolve()
      }
      throw error
    }
  }))
  signal.removeEventListener('abort', gate.resolve)
  signal.throwIfAborted()
  if (preflightError) throw preflightError
  const failed = results.find(result=>result.status==='rejected')
  if (failed) throw failed.reason
  return results.map(r => r.value)
}

// 站点可能在查询已经开始后才弹出验证。等待用户完成，避免把验证耗时当成接口错误。
async function readWithVerification({ query, guard, confirm, signal, interval=500 }) {
  for (let attempt=0; attempt<2; attempt++) {
    signal.throwIfAborted()
    const deadline = Date.now() + 35000
    const pending = Promise.resolve().then(query).then(value=>({value}),error=>({error}))
    let outcome, verified=false
    do {
      outcome = await Promise.race([pending,delay(interval,undefined,{signal})])
      if (await guard()) {
        verified=true
        // 验证后页面可能会自行恢复原请求，优先沿用已经取得的结果。
        if (!outcome) outcome=await Promise.race([pending,delay(2000,undefined,{signal})])
        break
      }
    } while (!outcome && Date.now()<deadline)
    // 请求可能先被网页中止，随后验证框才挂载。成功路径无需额外等待。
    if (!verified && (!outcome || 'error' in outcome)) {
      for (let i=0; i<2 && !verified; i++) {
        await delay(interval,undefined,{signal})
        verified=await guard()
      }
    }
    signal.throwIfAborted()
    if (outcome && 'value' in outcome) return outcome.value
    if (!verified || attempt>0) {
      throw outcome?.error ?? new ReportError('罗盘首页读取超时，请检查网络后重试。')
    }
    // 只在人工验证后且原只读请求中断时重试一次，再次校验店铺身份。
    await confirm()
  }
}

// 只管理这个采集器自己启动的三家店窗口。需要人工操作的窗口由用户关闭。
function shopWindows(launch) {
  const windows = new Map()
  async function open(shop,index) {
    let item = windows.get(shop)
    if (item && !item.page.isClosed()) return item
    const context = item?.context ?? await launch(shop,index)
    try {
      const blank = !item && context.pages().find(page=>page.url()==='about:blank')
      const page = blank || await context.newPage()
      const session = { context, page, shop, keep:item?.keep ?? false }
      // 验证常在请求发出后才出现，先标记保留，避免网络报错的清理逻辑关闭窗口。
      page.on('framenavigated', frame=>{
        if (frame.url().split('?')[0].includes('/captcha')) session.keep=true
      })
      context.once('close',()=>{
        if (windows.get(shop)===session) windows.delete(shop)
      })
      windows.set(shop,session)
      return session
    } catch (error) {
      if (!item) await context.close().catch(()=>{})
      throw error
    }
  }
  async function release(session) {
    if (!session || session.keep || windows.get(session.shop)!==session) return
    windows.delete(session.shop)
    await session.context.close().catch(()=>{})
  }
  return {open,release,kept:shop=>windows.get(shop)?.keep===true}
}

async function readShop(session, shop, range, signal, status, ready) {
  const {page}=session
  const header = page.locator('#compass-shop-header .ecom-dropdown-trigger')
  const verification = page.locator('#captcha_container:visible, iframe[src*="captcha"]:visible')
  const identityPath = '/ecomauth/loginv1/get_account_info'
  const isHome = () => {
    const url = new URL(page.url())
    return url.origin === origin && url.pathname === '/shop'
  }
  async function guard() {
    signal.throwIfAborted()
    if (page.isClosed()) throw new ReportError('专用窗口已关闭。')
    if (await verification.count()) {
      session.keep=true
      status('等待人工验证，请在 Chrome 完成滑块，窗口会保留')
      let clear=0
      while (clear<2) {
        await delay(500,null,{signal})
        if (page.isClosed()) throw new ReportError('验证窗口已手动关闭。')
        clear=await verification.count() ? 0 : clear+1
      }
      status('已完成验证，正在核对店铺')
      return true
    }
    return false
  }
  async function identify(first) {
    let account
    function received(response) {
      const url = new URL(response.url())
      if (url.origin === origin && url.pathname === identityPath && response.request().method() === 'GET') {
        account = response.json().then(body => body?.st === 0 ? body.data : null).catch(() => null)
      }
    }
    page.on('response', received)
    try {
      const navigation = { waitUntil:'domcontentloaded', timeout:35000 }
      if (first) await page.goto(origin + '/shop', navigation)
      else await page.reload(navigation)
      let attempts = 0
      for (;;) {
        await guard()
        if (!isHome()) {
          if (!first) throw new ReportError('罗盘已离开首页，请重新采集。')
          status('请在 Chrome 登录该店并进入罗盘首页')
          await delay(600, null, { signal })
          continue
        }
        const user = await account
        if (user && checkedShop(user) !== shop) {
          throw new ReportError('专用窗口登录了其他店铺，请核对后重试。')
        }
        if (user && await header.getByText(shop, { exact:true }).isVisible()) return
        if (++attempts > 100) throw new ReportError('未能同时确认店铺编号及页头店名。')
        await delay(250, null, { signal })
      }
    } finally { page.off('response', received) }
  }
  // 复用已保留的窗口时，不能刷新掉用户正在处理的验证。
  await guard()
  await identify(true)
  // 店名可能比首页的登录状态和报表组件更早就绪。
  await guard()
  await page.waitForLoadState('load', {timeout:25000}).catch(async error=>{
    if (!await guard()) throw error
  })
  await guard()
  status('等待三店完成登录和验证')
  await ready()
  await guard()
  const query = () => page.evaluate(async ({ paths, origin }) => {
    if (location.origin !== origin || location.pathname !== '/shop') return null
    return Promise.all(paths.map(async path => {
      if (new URL(path, location.href).origin !== origin) return null
      const response = await fetch(path, { method:'GET', credentials:'same-origin', redirect:'error',
        cache:'no-store', signal:AbortSignal.timeout(25000) })
      const expected = new URL(path, location.href)
      const actual = new URL(response.url)
      if (!response.ok) return {httpStatus:response.status}
      if (actual.origin !== origin || actual.pathname !== expected.pathname ||
        [...expected.searchParams].some(([k,v]) => actual.searchParams.get(k) !== v)) return null
      return response.json()
    }))
  }, {paths:queries(range), origin})
  const data = await readWithVerification({
    query:()=>{ status('读取经营概览和收支统计'); return query() },
    guard, signal, confirm:()=>identify(false),
  })
  if (!isHome() || !data) throw new ReportError('罗盘已离开首页，请重新采集。')
  const values = combine(data[0], data[1], range, shop)
  // 再次用页面自身的身份响应核对同一店铺。不要使用抖店基础账号替代罗盘当前店铺。
  await identify(false)
  return { shop, ...values }
}

function createCompass(local = process.env.LOCALAPPDATA) {
  const windows=shopWindows(async (shop,index)=>{
    const { chromium }=require('playwright-core')
    const profile=await dedicatedProfile(local,shop)
    return chromium.launchPersistentContext(profile, {
      channel:'chrome', headless:false, viewport:null, chromiumSandbox:true, timeout:30000,
      args:['--window-size=1360,900', '--window-position=' + (index * 45) + ',' + (index * 40)],
    })
  })
  return async function collect(range, signal, progress) {
    const retained=new Set()
    const messages = new Map()
    let done = 0
    const display = () => progress(Array.from(messages, ([name, message]) => labels.get(name) + ' ' + message).join('，'), done, [...retained])
    const shops = await collectShops(signal, async (shop, running, index, ready) => {
      let session
      const status = message => {
        if (messages.get(shop) === message || running.aborted) return
        if (session?.keep) retained.add(shop)
        messages.set(shop, message)
        display()
      }
      const close = () => windows.release(session)
      try {
        status('打开专用 Chrome')
        running.throwIfAborted()
        session=await windows.open(shop,index)
        running.addEventListener('abort', close, { once:true })
        running.throwIfAborted()
        status('核对店铺')
        return await readShop(session, shop, range, running, status, ready)
      } catch (error) {
        running.throwIfAborted()
        const reason = error instanceof ReportError ? error.message :
          session ? '首页读取中断，请检查网络和登录状态。' : '请确认已安装 Chrome 且该店的专用窗口未被占用。'
        throw new ReportError('店铺 ' + shop + ' ' + reason)
      } finally {
        running.removeEventListener('abort', close)
        if (session?.keep) {
          retained.add(shop)
          display()
        }
        await close()
      }
    }, (shop, count) => {
      done = count
      messages.set(shop, '已核对')
      display()
    }, windows.kept)
    return { start:range.start, end:range.end, collectedAt:new Date().toISOString(), shops }
  }
}

module.exports = {configureShops,createCompass,checkedShop,shopIds,queries,readCard,combine,checkPeriod,dedicatedProfile,collectShops,readWithVerification,shopWindows}
