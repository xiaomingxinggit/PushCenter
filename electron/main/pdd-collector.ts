import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {Page,Request} from 'playwright-core'
import {addDays,type Range} from '../../src/center/common.ts'
import {pddSource,type PddShop} from '../../src/modules/pdd/model.ts'
import {pddHome} from './browser/navigation.ts'
import type {CollectorConfig} from './local-service.ts'
import {PddError,type PddDriver,type readPddSettings} from './pdd.ts'
import {
  afterSaleDaysMatch, afterSaleListQuery, afterSaleQuery, buildPddAfterSaleMetrics, buildPddFontMap,
  buildPddTradeMetrics, decodePddValue, parsePddFont, parsePddFontInfo, pddApi, tradeDaysMatch, tradeQuery,
} from './pdd-api.ts'
import {buildPddGoods,buildPddPromotionMetrics,goodsQuery,pddGoodsPageSize} from './pdd-insights.ts'

const origin=new URL(pddHome).origin
const tradePath='/sycm/stores_data/operation'
const tradeUrl=new URL(tradePath+'?dateFlag=0',pddHome).href
// 参考 PDD-MMS-MCP 的节奏约束：读取型接口也串行、请求间留间隔，失败即停，不做并发重试。
const REQUEST_GAP=800
const READY_DEADLINE=180_000
type Settings=Awaited<ReturnType<typeof readPddSettings>>
type Progress=Parameters<PddDriver>[2]
type WindowSession=Pick<Awaited<ReturnType<NonNullable<CollectorConfig['browser']>['open']>>,'page'|'close'|'activity'|'show'|'resume'|'isVerifying'>

async function external(directory:string,shop:string,signal:AbortSignal):Promise<WindowSession> {
  const {chromium}=await import('playwright-core')
  signal.throwIfAborted()
  const profile=join(directory,'PushCenter','pdd-chrome',createHash('sha256').update(shop).digest('hex'))
  const context=await chromium.launchPersistentContext(profile,{channel:'chrome',headless:false,viewport:null,chromiumSandbox:true})
  const close=()=>context.close().catch(()=>{})
  signal.addEventListener('abort',close,{once:true})
  context.once('close',()=>signal.removeEventListener('abort',close))
  if (signal.aborted) {await close();signal.throwIfAborted()}
  const page=context.pages()[0]??await context.newPage()
  return {page,close,show:()=>{},resume:()=>{},activity:()=>{},isVerifying:()=>false}
}

// 只在官方登录页的单一空表单内填入选中店铺的资料。登录提交及验证码由本人完成。
async function prefill(page:Page,shop:string,settings:Settings) {
  const url=new URL(page.url())
  if (!shop || url.origin!==origin || !/^\/login(?:\/|$)/.test(url.pathname)) return false
  const user=page.locator('input[autocomplete="username"]:visible,input[placeholder*="账号"]:visible,input[placeholder*="手机号"]:visible')
  const password=page.locator('input[type="password"]:visible')
  if (await user.count()!==1 || await password.count()!==1 || await user.inputValue() || await password.inputValue()) return false
  const credentials=await settings.credentials().catch(()=>[])
  const account=credentials.find(item=>item.shop===shop)
  if (!account || page.url()!==url.href) return false
  const fields=await Promise.all([user.elementHandle({timeout:1000}),password.elementHandle({timeout:1000})])
  try {
    return await page.evaluate(({fields,href,username,password})=>{
      const [name,pass]=fields
      if (!(name instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement)) return false
      const form=pass.form
      const ready=(el:HTMLInputElement)=>el.isConnected && !!el.getClientRects().length &&
        !el.disabled && !el.readOnly && el.type!=='hidden' && getComputedStyle(el).visibility==='visible'
      const sameForm=()=>location.href===href && !!form && form===name.form && form===pass.form &&
        new URL(form.action).origin===location.origin && pass.type==='password' && ready(name) && ready(pass)
      if (!sameForm() || name.value || pass.value) return false
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
      for (const [input,value] of [[name,username],[pass,password]] as const) {
        if (!sameForm() || input.value || (input===pass && name.value!==username)) return false
        set.call(input,value)
        input.dispatchEvent(new Event('input',{bubbles:true}))
        input.dispatchEvent(new Event('change',{bubbles:true}))
      }
      return true
    },{fields,href:url.href,username:account.username,password:account.password})
  } finally {await Promise.all(fields.map(field=>field.dispose()))}
}

function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve,reject)=>{
    const abort=()=>reject(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
    promise.then(value=>{signal.removeEventListener('abort',abort);resolve(value)},
      error=>{signal.removeEventListener('abort',abort);reject(error)})
  })
}

async function mallName(page:Page):Promise<string> {
  return page.evaluate(()=>{
    try {
      const info=JSON.parse(localStorage.getItem('new_userinfo')||'null')
      return typeof info?.mall?.mall_name==='string'?info.mall.mall_name:''
    } catch {return ''}
  }).catch(()=> '')
}

async function waitForTrade(page:Page,shop:string,settings:Settings,signal:AbortSignal,report:(message:string)=>void,session:WindowSession) {
  const deadline=Date.now()+READY_DEADLINE
  let login=false,shown=false,filled=false,mismatch=0
  report('正在打开交易数据')
  while (Date.now()<deadline) {
    signal.throwIfAborted()
    if (page.isClosed()) throw new PddError('拼多多任务页已关闭。')
    const current=new URL(page.url())
    const verifying=session.isVerifying() || await page.locator('input[type=password]:visible').count()>0 ||
      /^\/(?:login|verify|captcha)(?:\/|$)/.test(current.pathname) || current.hostname==='passport.pinduoduo.com'
    if (verifying) {
      if (!filled && !session.isVerifying()) filled=await prefill(page,shop,settings).catch(()=>false)
      if (!shown) {session.show(page);shown=true}
      login=true
      report('请在拼多多窗口完成登录或验证')
    } else if (login) {
      session.resume();login=false;shown=false;filled=false
      await page.goto(tradeUrl,{waitUntil:'domcontentloaded',timeout:45000}).catch(()=>undefined)
      continue
    } else if (current.origin!==origin || current.pathname!==tradePath) {
      throw new PddError('交易数据未进入指定页面，请检查登录和数据权限。')
    } else {
      const denied=await page.evaluate(()=>/^(?:暂无权限|无权限访问|没有权限|暂无访问权限|您没有权限)/m.test(document.body.innerText)).catch(()=>false)
      if (denied) throw new PddError('交易数据没有访问权限，请核对店铺授权。')
      const ready=await page.evaluate(()=>!!(window as unknown as {__mms?:{fetch?:{post?:unknown}}}).__mms?.fetch?.post).catch(()=>false)
      if (!ready) {report('正在打开交易数据');await delay(700,undefined,{signal});continue}
      const currentShop=await mallName(page)
      if (currentShop===shop) return
      if (currentShop) {
        mismatch++
        if (mismatch>=6) throw new PddError('当前登录店铺与已选拼多多店铺不符，请核对登录账号。')
      } else mismatch=0
      report('正在核对当前店铺')
    }
    await delay(700,undefined,{signal})
  }
  throw new PddError('交易数据未能核验，请在拼多多窗口完成登录或验证。')
}

type ApiReply={ok:true;data:unknown}|{ok:false;error:string}

type ApiOptions={rule?:string;headers?:Record<string,string>}
async function callApi(page:Page,path:string,body:unknown,options:ApiOptions,signal:AbortSignal):Promise<unknown> {
  await delay(REQUEST_GAP,undefined,{signal})
  const reply=await abortable(page.evaluate(async ({path,body,options}):Promise<ApiReply>=>{
    const api=(window as unknown as {__mms?:{fetch?:{post?:unknown}}}).__mms?.fetch
    if (!api || typeof api.post!=='function') return {ok:false,error:'拼多多后台请求通道未就绪。'}
    const describe=(error:unknown)=>{
      try {
        if (typeof error==='string') return error
        if (error && typeof error==='object') {
          const item=error as {errorMsg?:unknown;message?:unknown}
          if (typeof item.errorMsg==='string' && item.errorMsg) return item.errorMsg
          if (typeof item.message==='string' && item.message) return item.message
          return JSON.stringify(error).slice(0,200)
        }
      } catch {}
      return '拼多多接口读取失败。'
    }
    try {
      const headers:Record<string,string>={...(options.rule?{webspiderrule:options.rule}:{}),...(options.headers??{})}
      const init=Object.keys(headers).length?{headers}:undefined
      const result=await (api.post as (path:string,body:unknown,init?:unknown)=>Promise<unknown>)(path,body,init)
      return {ok:true,data:result}
    } catch (error) {return {ok:false,error:describe(error)}}
  },{path,body,options}),signal)
  signal.throwIfAborted()
  if (!reply.ok) throw new PddError(reply.error||'拼多多接口读取失败，请稍后重试。')
  return reply.data
}

function delayed(name:string,value:unknown) {
  if (value && typeof value==='object' && (value as {delayData?:unknown}).delayData===1) {
    throw new PddError(name+'数据延迟，请稍后重新采集。')
  }
  return value
}

// 字体接口是公共接口，从主进程直连即可；规则仍由 phantom 接口一次性发放，并与 ttf 同批使用。
async function readFont(signal:AbortSignal):Promise<{map:Record<string,string>;rule:string}> {
  const deadline=()=>AbortSignal.any([signal,AbortSignal.timeout(20000)])
  try {
    const response=await fetch(pddApi.font,{method:'POST',headers:{'Content-type':'application/json; charset=utf-8'},
      body:JSON.stringify({scene:'cp_b_data_center'}),signal:deadline()})
    if (!response.ok) throw new Error('font status '+response.status)
    const info=parsePddFontInfo(await response.json())
    const font=await fetch(info.url,{signal:deadline()})
    if (!font.ok) throw new Error('ttf status '+font.status)
    const map=buildPddFontMap(parsePddFont(await font.arrayBuffer()))
    if (!map) throw new Error('font map')
    return {map,rule:info.rule}
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw new PddError('拼多多数据字体加载失败，请稍后重试。')
  }
}

// 清理看板上的通知抽屉、提示和引导。验证码/登录/业务确认不在清理范围；
// 现有隔离 preload 会先把每次出现写入 overlay_samples，再决定是否自动操作。
async function dismissPopups(page:Page,signal:AbortSignal) {
  await delay(700,undefined,{signal})
  for (let round=0;round<4;round++) {
    signal.throwIfAborted()
    const changed=await abortable(page.evaluate(()=>{
      const visible=(node:HTMLElement)=>{
        if (!node.isConnected || !node.checkVisibility()) return false
        const box=node.getBoundingClientRect()
        return box.width>0 && box.height>0 && box.right>0 && box.bottom>0 && box.left<innerWidth && box.top<innerHeight
      }
      const blocked=/验证码|滑块|拼图|登录|密码|请输入验证|同意协议|隐私政策|实名认证/
      let count=0
      const boxes=[...document.querySelectorAll<HTMLElement>(
        'section[class*="NewMsgBox" i],[id*="msgbox" i],[class*="NewMsgBox" i]')].filter(visible)
      for (const box of boxes) {
        if (blocked.test(box.innerText)) continue
        const close=[...box.querySelectorAll<HTMLElement>('i[class*="close" i],[class*="close" i],button[aria-label*="关闭"],button[title*="关闭"]')].find(visible)
        if (close) {close.click();count++}
      }
      const dialog='[role=dialog],[aria-modal=true],[class*="modal" i],[class*="dialog" i],[class*="drawer" i],[class*="popup" i],[class*="popover" i],[class*="guide" i],[class*="tour" i]'
      for (const box of [...document.querySelectorAll<HTMLElement>(dialog)].filter(visible)) {
        if (blocked.test(box.innerText)) continue
        const actions=[...box.querySelectorAll<HTMLElement>('button,[role=button],a,i,span,div')].filter(visible)
        const close=actions.find(node=>{
          const title=(node.innerText||'').trim()
          const aria=(node.getAttribute('aria-label')||'').trim()
          return /^(?:关闭(?:弹窗)?|关闭按钮|我?知道了|跳过(?:引导)?|以后再说|稍后再说|下次再说|不再提示|忽略|close|dismiss|skip|got it)$/i.test(title)||
            /^(?:关闭|close)/i.test(aria)
        })
        if (close) {close.click();count++}
      }
      return count
    }),signal)
    if (!changed) break
    await delay(350,undefined,{signal})
  }
}

async function readShop(session:WindowSession,shop:string,range:Range,settings:Settings,signal:AbortSignal,report:(message:string)=>void) {
  const {page}=session
  const response=await page.goto(tradeUrl,{waitUntil:'domcontentloaded',timeout:45000})
  if (response && !response.ok()) throw new PddError('交易数据加载失败，请检查店铺权限和网络。')
  await waitForTrade(page,shop,settings,signal,report,session)
  await dismissPopups(page,signal).catch(()=>undefined)
  report('正在读取交易数据')
  const font=await readFont(signal)
  const info=delayed('交易',decodePddValue(await callApi(page,pddApi.tradeInfo,tradeQuery(range),{rule:font.rule},signal),font.map))
  return {info,rule:font.rule}
}

const goodsUrl=new URL('/sycm/goods_effect?msfrom=mms_sidenav',pddHome).href
const promotionUrl='https://yingxiao.pinduoduo.com/mains/promotionOverview?msfrom=mms_sidenav'

type AntiToken={anti:string;rule:string}
function captureAnti(page:Page,match:(url:string)=>boolean) {
  let cleanup=()=>{}
  const promise=new Promise<AntiToken>((resolve,reject)=>{
    const timer=setTimeout(()=>{cleanup();reject(new PddError('拼多多页面请求尚未就绪，请稍后重试。'))},45000)
    let settled=false
    const accept=(h:Record<string,string>)=>{
      const anti=h['anti-content']
      if (settled || !anti) return
      settled=true
      cleanup()
      resolve({anti,rule:h['webspiderrule']??''})
    }
    const onRequest=(request:Request)=>{
      if (settled || !match(request.url())) return
      const h=request.headers()
      if (h['anti-content']) accept(h)
      else void request.allHeaders().then(headers=>accept(headers)).catch(()=>undefined)
    }
    cleanup=()=>{clearTimeout(timer);page.off('request',onRequest)}
    page.on('request',onRequest)
  })
  return {promise,cancel:()=>cleanup()}
}

async function fontMapFromUrl(url:string,signal:AbortSignal) {
  try {
    const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])})
    if (!response.ok) throw new Error('ttf status '+response.status)
    const map=buildPddFontMap(parsePddFont(await response.arrayBuffer()))
    if (!map) throw new Error('font map')
    return map
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw new PddError('拼多多商品数据字体加载失败，请稍后重试。')
  }
}

async function pageWebspiderFontUrl(page:Page):Promise<string> {
  return page.evaluate(()=>{
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          if (rule.type===5 && /spider-font/.test(rule.cssText)) {
            const match=rule.cssText.match(/url\(["']?([^"')]+)["']?\)/)
            if (match) return match[1]
          }
        }
      } catch {}
    }
    const names=performance.getEntriesByType('resource').map(entry=>entry.name).filter(name=>/webspider.*\.ttf/i.test(name))
    return names[names.length-1]??''
  }).catch(()=> '')
}

async function waitEval(page:Page,fn:(arg:any)=>any,arg:unknown,timeout:number,signal:AbortSignal) {
  const deadline=Date.now()+timeout
  while (Date.now()<deadline) {
    signal.throwIfAborted()
    if (await page.evaluate(fn,arg).catch(()=>false)) return true
    await delay(300,undefined,{signal})
  }
  return false
}

async function readPddGoods(page:Page,range:Range,signal:AbortSignal,report:(message:string)=>void) {
  report('正在打开商品数据')
  const capture=captureAnti(page,url=>url.includes('/sydney/api/goodsDataShow/queryGoodsDetailVOListV2ForMMS'))
  // 页面可能先于等待请求的步骤关闭。提前处理拒绝，后续 await 原 Promise 仍会抛出错误。
  void capture.promise.catch(()=>{})
  try {
    const response=await page.goto(goodsUrl,{waitUntil:'domcontentloaded',timeout:45000})
    if (response && !response.ok()) throw new PddError('商品数据加载失败，请检查店铺权限和网络。')
    const token=await abortable(capture.promise,signal)
    signal.throwIfAborted()
    if (!token.rule) throw new PddError('商品数据字体规则未就绪，请稍后重试。')
    let fontUrl=''
    for (let i=0;i<120;i++) {
      signal.throwIfAborted()
      fontUrl=await pageWebspiderFontUrl(page)
      if (fontUrl) break
      await delay(250,undefined,{signal})
    }
    if (!fontUrl) throw new PddError('商品数据字体未就绪，请稍后重试。')
    const fontMap=await fontMapFromUrl(fontUrl,signal)
    const byId=new Map<string,unknown>()
    let total:number|undefined
    const sortPasses:[number,number][]=[[8,1],[0,1],[1,1],[5,1],[13,1],[14,1],[2,1],[6,1],[7,1],[3,1],[4,1],[9,1],[10,1],[11,1],[12,1],[8,1]]
    for (let pass=0;pass<sortPasses.length;pass++) {
      const [sortCol,sortType]=sortPasses[pass]
      let passRows=0
      for (let pageNum=1;pageNum<=100;pageNum++) {
        const result=delayed('商品',await callApi(page,'/sydney/api/goodsDataShow/queryGoodsDetailVOListV2ForMMS',
          goodsQuery(range,pageNum,token.anti,sortCol,sortType),{rule:token.rule,headers:{'Anti-Content':token.anti}},signal)) as
          {goodsDetailList?:unknown;totalNum?:unknown}
        if (!result || !Array.isArray(result.goodsDetailList) || !Number.isSafeInteger(result.totalNum)) {
          throw new PddError('拼多多商品明细返回不完整，请稍后重试。')
        }
        if (total===undefined) total=result.totalNum as number
        else if (total!==result.totalNum) throw new PddError('拼多多商品数量在分页中发生变化，请稍后重新采集。')
        if ((total as number)>5000) throw new PddError('拼多多商品数量超过本模块采集上限。')
        const pageRows=decodePddValue(result.goodsDetailList,fontMap) as Array<{goodsId?:unknown}>
        passRows+=pageRows.length
        for (const item of pageRows) {
          const id=String(item?.goodsId??'')
          if (!/^[0-9]{1,32}$/.test(id)) throw new PddError('拼多多商品编号无效。')
          if (!byId.has(id)) byId.set(id,item)
        }
        if (passRows>=(total as number)) break
        if (!result.goodsDetailList.length || pageNum===100) throw new PddError('拼多多商品明细分页不完整，请稍后重新采集。')
      }
      if (byId.size===(total as number)) break
    }
    if (byId.size!==(total as number)) throw new PddError('拼多多商品明细分页不稳定，未能读取全部商品，请稍后重新采集。')
    const amountRaw=(row:any)=>Number(String(row?.payOrdrAmt??'').replace(/,/g,''))
    const sorted=Array.from(byId.values()).sort((a:any,b:any)=>amountRaw(b)-amountRaw(a)||String(a.goodsId).localeCompare(String(b.goodsId)))
    const goods=buildPddGoods(total??0,sorted)
    if (goods.rows.length!==goods.total) throw new PddError('拼多多商品明细去重后数量不符，请稍后重新采集。')
    const amount=(row:{metrics:{label:string;value:string}[]})=>Number((row.metrics.find(item=>item.label==='成交金额')?.value??'').replace(/,/g,''))
    for (let i=1;i<goods.rows.length;i++) {
      if (amount(goods.rows[i-1])<amount(goods.rows[i])) throw new PddError('拼多多商品明细未按成交金额倒序，请稍后重新采集。')
    }
    return goods
  } finally {capture.cancel()}
}

async function pickPromotionDate(page:Page,field:'开始日期'|'结束日期',date:string,signal:AbortSignal) {
  const input=page.locator('input[placeholder="'+field+'"]').first()
  let box=null
  for (let i=0;i<50;i++) {
    signal.throwIfAborted()
    box=await input.boundingBox().catch(()=>null)
    if (box) break
    await delay(250,undefined,{signal})
  }
  if (!box) throw new PddError('推广概览日期选择框未出现，请稍后重试。')
  await input.evaluate(el=>{const node=el as HTMLElement;node.click();node.focus()}).catch(()=>undefined)
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
  let opened=false
  for (let i=0;i<30;i++) {
    signal.throwIfAborted()
    opened=await page.evaluate(()=>document.querySelectorAll('td[title]').length>0).catch(()=>false)
    if (opened) break
    await delay(200,undefined,{signal})
  }
  if (!opened) throw new PddError('推广概览日期选择器未能打开，请稍后重试。')
  let found=false
  for (let i=0;i<80;i++) {
    signal.throwIfAborted()
    found=await page.evaluate(d=>Array.from(document.querySelectorAll('td[title]')).some(el=>el.getAttribute('title')===d),date).catch(()=>false)
    if (found) break
    await page.evaluate(()=>{const buttons=Array.from(document.querySelectorAll('button.anq-picker-header-prev-btn')) as HTMLElement[];buttons.find(button=>button.offsetParent!==null)?.click()}).catch(()=>undefined)
    await delay(250,undefined,{signal})
  }
  if (!found) throw new PddError('未找到推广概览的目标日期，请稍后重试。')
  const clicked=await page.evaluate(d=>{const el=Array.from(document.querySelectorAll('td[title]')).find(item=>item.getAttribute('title')===d) as HTMLElement|undefined;if (!el) return false;el.click();return true},date)
  if (!clicked) throw new PddError('未能选择推广概览日期，请稍后重试。')
}

async function readPddPromotion(page:Page,range:Range,mallId:string,signal:AbortSignal,report:(message:string)=>void) {
  report('正在打开推广概览')
  const response=await page.goto(promotionUrl,{waitUntil:'domcontentloaded',timeout:45000})
  if (response && !response.ok()) throw new PddError('推广概览加载失败，请检查店铺权限和网络。')
  const current=new URL(page.url())
  if (current.hostname!=='yingxiao.pinduoduo.com' || current.pathname!=='/mains/promotionOverview') {
    throw new PddError('推广概览未进入指定页面，请检查登录和店铺权限。')
  }
  const ready=await waitEval(page,()=>!!document.querySelector('input[placeholder="开始日期"]')&&document.body.innerText.includes('花费(元)'),null,45000,signal)
  if (!ready) throw new PddError('推广概览未能加载，请稍后重试。')
  const account=await page.evaluate(()=>{try {const info=JSON.parse(localStorage.getItem('pms_userinfo')||'null');return {id:String(info?.mall_id??'')}}catch {return {id:''}}})
  if (!account.id) throw new PddError('未找到推广账号信息，请核对登录店铺。')
  if (mallId && account.id!==mallId) throw new PddError('推广账号与当前拼多多店铺不符，请核对登录账号。')
  await delay(600,undefined,{signal})
  report('正在设置推广概览查询时间')
  const finalResponse=page.waitForResponse(resp=>{
    if (!resp.url().includes('/poseidon/api/report/queryRangeReport')) return false
    try {
      const body=JSON.parse(resp.request().postData()||'{}')
      return body.startDate===range.start && body.endDate===range.end && Array.isArray(body.blockTypes) && body.blockTypes.includes(1)
    } catch {return false}
  },{timeout:60000})
  // 选择日期时若中止或关闭页面，响应等待也会被拒绝。
  void finalResponse.catch(()=>{})
  await pickPromotionDate(page,'开始日期',range.start,signal)
  const firstReady=await waitEval(page,date=>{const input=document.querySelector('input[placeholder="开始日期"]') as HTMLInputElement|null;return !!input && input.value.replaceAll('/','-')===date && document.body.innerText.includes('花费(元)')},range.start,30000,signal)
  if (!firstReady) throw new PddError('推广概览开始日期未生效，请稍后重试。')
  await pickPromotionDate(page,'结束日期',range.end,signal)
  const result=await abortable(finalResponse,signal).catch(error=>{
    if (signal.aborted) throw error
    throw new PddError('推广概览查询超时，请稍后重试。')
  })
  let json:any
  try {json=await result.json()} catch {throw new PddError('推广概览返回的数据无法读取，请稍后重试。')}
  const sum=json?.result?.sumReport
  if (!sum) {
    const message=typeof json?.errorMsg==='string'?json.errorMsg:'推广概览接口未返回汇总数据'
    throw new PddError('推广概览读取失败：'+message+'。')
  }
  const details=Array.isArray(json?.result?.dailyReportList)?json.result.dailyReportList:[]
  const detailDates=details.map((item:any)=>String(item?.date??'').slice(0,10)).filter(Boolean).sort()
  const expected: string[]=[]
  for (let day=range.start;day<=range.end;day=addDays(day,1)) expected.push(day)
  if (detailDates.length!==expected.length || detailDates.some((day:string,index:number)=>day!==expected[index])) {
    throw new PddError('推广概览日期与所选周期不符，请重新采集。')
  }
  return {metrics:buildPddPromotionMetrics(sum)}
}

export function pddCollector(config:CollectorConfig,settings:Settings) {
  const directory=config.local??config.appData
  const collect:PddDriver=async(range,signal,progress)=>{
    config.onAutomation?.('pdd',signal)
    const shops:PddShop[]=[]
    for (const shop of settings.shops) {
      signal.throwIfAborted()
      const session=config.browser ? await config.browser.open(shop,'pdd',signal) : await external(directory,shop,signal)
      const report=(message:string)=>{
        progress(shop+' '+message,shops.length)
        session.activity(session.page,{message,completed:shops.length,total:settings.shops.length,unit:'店'})
      }
      try {
        const {info:tradeInfo,rule}=await readShop(session,shop,range,settings,signal,report)
        const trade=buildPddTradeMetrics(tradeInfo)
        const tradeList=delayed('交易',await callApi(session.page,pddApi.tradeList,tradeQuery(range),{rule},signal))
        if (!tradeDaysMatch((tradeList as {dayList?:unknown}).dayList,range)) {
          throw new PddError('交易数据日期与所选周期不符，请核对后重新采集。')
        }
        report('正在读取售后考核指标')
        const afterSaleDetail=delayed('售后',await callApi(session.page,pddApi.afterSaleInfo,afterSaleQuery(range),{},signal))
        if ((afterSaleDetail as {statDate?:unknown}).statDate!==range.end) {
          throw new PddError('售后考核指标日期与所选周期不符，请核对后重新采集。')
        }
        const afterSaleList=await callApi(session.page,pddApi.afterSaleList,afterSaleListQuery(range),{},signal)
        if (!afterSaleDaysMatch(afterSaleList,range)) {
          throw new PddError('售后趋势日期与所选周期不符，请核对后重新采集。')
        }
        const afterSale=buildPddAfterSaleMetrics(afterSaleDetail)
        const goods=await readPddGoods(session.page,range,signal,report)
        const mallId=await session.page.evaluate(()=>{try{return String(JSON.parse(localStorage.getItem('new_userinfo')||'null')?.mall_id??'')}catch{return ''}})
        if (!mallId) throw new PddError('未核实当前拼多多店铺编号，请核对登录账号。')
        report('正在读取推广概览')
        const promotion=await readPddPromotion(session.page,range,mallId,signal,report)
        shops.push({shop,trade,afterSale,goods,promotion})
        report('已完成拼多多交易、售后、商品和推广数据读取')
      } finally {await session.close()}
    }
    return {...range,source:pddSource,collectedAt:new Date().toISOString(),shops}
  }
  async function open(shop:string,signal:AbortSignal,progress:Progress) {
    const session=await external(directory,shop,signal)
    const {page}=session
    try {
      await page.goto(pddHome,{waitUntil:'domcontentloaded',timeout:30000})
      progress('请在拼多多窗口核对登录，关闭窗口后即可采集。',0)
      if (!page.isClosed()) await page.waitForEvent('close',{timeout:0})
    } finally {await session.close()}
  }
  return {collect,open}
}
