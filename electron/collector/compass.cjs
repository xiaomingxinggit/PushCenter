// 参考 DouyinShopDataAggregationPlatform 的成交概览查询和三店身份校验，见 README。
// 每家店使用独立的浏览器会话，只读取同源报表，不保存或改写用户的指标配置。
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { stat } = require('node:fs/promises')
const { ReportError } = require('./network.cjs')
const { activityFor } = require('./activity.cjs')
const { visibleChallenge } = require('./verification.cjs')

const origin = 'https://compass.jinritemai.com'
const { source, page:tradePage, scopes } = require('./trade-schema.json')
const {configPath,tradeQuery,configuredIndicators,readCard,checkPeriod,commissionQuery,readCommission} = require('./trade.cjs')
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
function checkedShop(shop) {
  if (!Object.hasOwn(shopIds, shop?.account_name) || shopIds[shop.account_name] !== String(shop.account_id)) {
    throw new ReportError('罗盘店铺名称与编号不符，请检查专用窗口的登录店铺。')
  }
  return shop.account_name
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
      throw outcome?.error ?? new ReportError('罗盘成交概览读取超时，请检查网络后重试。')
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
  const activity=activityFor(session,signal)
  activity?.(page,'正在打开罗盘成交概览')
  const header = page.locator('#compass-shop-header .ecom-dropdown-trigger')
  const verification = page.locator(visibleChallenge)
  const identityPath = '/ecomauth/loginv1/get_account_info'
  const isTrade = () => {
    const url = new URL(page.url())
    return url.origin === origin && url.pathname === tradePage
  }
  async function guard() {
    signal.throwIfAborted()
    if (page.isClosed()) throw new ReportError('专用窗口已关闭。')
    if (session.isVerifying?.(page) || await verification.count()) {
      if (session.show) session.show(page)
      else session.keep=true
      status(session.show ? '请在内置浏览器中完成滑块验证' : '等待人工验证，请在 Chrome 完成滑块，窗口会保留')
      let clear=0
      while (clear<2) {
        await delay(500,null,{signal})
        if (page.isClosed()) throw new ReportError('验证窗口已手动关闭。')
        clear=session.isVerifying?.(page) || await verification.count() ? 0 : clear+1
      }
      session.resume?.()
      status('已完成验证，正在核对店铺')
      return true
    }
    return false
  }
  async function identify(first) {
    let account
    activity?.(page,first ? '正在核对罗盘店铺' : '正在复核罗盘店铺')
    function isIdentity(address) {
      const url=new URL(address)
      return url.origin===origin && url.pathname===identityPath
    }
    function requested(request) {
      if (request.method()==='GET' && isIdentity(request.url())) activity(page,'正在读取罗盘店铺身份',{http:true})
    }
    function received(response) {
      if (isIdentity(response.url()) && response.request().method() === 'GET') {
        account = response.json().then(body => {
          if (body?.st !== 0) return null
          // 未登录时，罗盘先返回空对象再跳转。等登录后的完整响应，不能拿空对象核对店铺。
          if (first && !Object.keys(body.data ?? {}).length) return null
          return body.data
        }).catch(() => null)
      }
    }
    if (activity) page.on('request',requested)
    page.on('response', received)
    try {
      const navigation = { waitUntil:'domcontentloaded', timeout:35000 }
      if (first) await page.goto(origin + tradePage, navigation)
      else await page.reload(navigation)
      let attempts = 0
      for (;;) {
        await guard()
        if (!isTrade()) {
          if (!first) throw new ReportError('罗盘已离开成交概览，请重新采集。')
          session.show?.(page)
          status(session.show ? '请在内置浏览器登录该店并进入罗盘成交概览' : '请在 Chrome 登录该店并进入罗盘成交概览')
          await delay(600, null, { signal })
          continue
        }
        const user = await account
        if (user && checkedShop(user) !== shop) {
          throw new ReportError('专用窗口登录了其他店铺，请核对后重试。')
        }
        if (user && await header.getByText(shop, { exact:true }).isVisible()) {
          session.resume?.()
          activity?.(page,'已核对罗盘店铺身份',{http:true})
          return
        }
        if (++attempts > 100) throw new ReportError('未能同时确认店铺编号及页头店名。')
        await delay(250, null, { signal })
      }
    } finally {
      page.off('response',received)
      if (activity) page.off('request',requested)
    }
  }
  // 复用已保留的窗口时，不能刷新掉用户正在处理的验证。
  await guard()
  await identify(true)
  // 店名可能比成交概览的登录状态和报表组件更早就绪。
  await guard()
  await page.waitForLoadState('load', {timeout:25000}).catch(async error=>{
    if (!await guard()) throw error
  })
  await guard()
  status('等待三店完成登录和验证')
  activity?.(page,'等待三店完成登录和验证')
  await ready()
  await guard()
  const singleDay=range.start===range.end
  const keys=singleDay ? Object.keys(scopes) : ['all']
  let completed=0
  const http=message=>activity?.(page,message,{http:true,completed,total:2+keys.length,unit:'项'})
  async function request(label,path,parse) {
    const message='读取'+label
    status(message)
    const result=await readWithVerification({
      query:async()=>{
        http(message)
        const data=await page.evaluate(async ({path,origin,tradePage})=>{
          if (location.origin!==origin || location.pathname!==tradePage) return null
          const expected=new URL(path,location.href)
          if (expected.origin!==origin) return null
          const response=await fetch(path,{method:'GET',credentials:'same-origin',redirect:'error',
            cache:'no-store',signal:AbortSignal.timeout(25000)})
          if (!response.ok) return {httpStatus:response.status}
          const actual=new URL(response.url)
          if (actual.origin!==origin || actual.pathname!==expected.pathname ||
              [...expected.searchParams].some(([key,value])=>actual.searchParams.getAll(key).length!==1 ||
                actual.searchParams.get(key)!==value)) return null
          return response.json()
        },{path,origin,tradePage})
        if (!isTrade()) throw new ReportError('罗盘已离开成交概览，请重新采集。')
        return parse(data)
      },
      guard,signal,confirm:()=>identify(false),
    })
    completed++
    http('已核对'+label)
    return result
  }
  const indicators=await request('成交概览指标配置',configPath,configuredIndicators)
  // 全店还包含图文等载体，必须单独读取。同店共用配置，依次请求，验证期间只重试当前组。
  const values={}
  for (const key of keys) {
    const {label}=scopes[key]
    try {
      const {current,previous}=await request(label+' '+indicators.length+' 项指标',
        tradeQuery(range,indicators,key),body=>readCard(body,indicators,range,shopIds[shop],key))
      values[key]={current,previous}
    } catch (error) {
      if (error instanceof ReportError) throw new ReportError(label+' '+error.message)
      throw error
    }
  }
  const estimatedCommission=await request('收支概况 预估达人佣金',commissionQuery(range),
    body=>readCommission(body,range,shopIds[shop],values.all.current.income_amt))
  // 再次用页面自身的身份响应核对同一店铺。不要使用抖店基础账号替代罗盘当前店铺。
  await identify(false)
  const {all,...segments}=values
  return {shop,indicators,...all,estimatedCommission,...(singleDay ? {segments} : {})}
}

function createCompass(local = process.env.LOCALAPPDATA, browser) {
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
      const close = () => browser ? session?.close() : windows.release(session)
      try {
        status(browser ? '打开内置罗盘' : '打开专用 Chrome')
        running.throwIfAborted()
        session=browser ? await browser.open(shop,'compass',running) : await windows.open(shop,index)
        if (!browser) running.addEventListener('abort', close, { once:true })
        running.throwIfAborted()
        status('核对店铺')
        return await readShop(session, shop, range, running, status, ready)
      } catch (error) {
        running.throwIfAborted()
        const reason = error instanceof ReportError ? error.message : browser ? '内置罗盘读取中断，请检查网络和登录状态。' :
          session ? '成交概览读取中断，请检查网络和登录状态。' : '请确认已安装 Chrome 且该店的专用窗口未被占用。'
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
    return { source, start:range.start, end:range.end, collectedAt:new Date().toISOString(), shops }
  }
}

module.exports = {configureShops,createCompass,checkedShop,shopIds,configPath,tradeQuery,configuredIndicators,readCard,checkPeriod,dedicatedProfile,collectShops,readWithVerification,shopWindows}
