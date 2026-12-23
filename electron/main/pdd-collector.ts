import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {Page} from 'playwright-core'
import type {Range} from '../../src/center/common.ts'
import {pddSource,type PddShop} from '../../src/modules/pdd/model.ts'
import {pddHome} from './browser/navigation.ts'
import type {CollectorConfig} from './local-service.ts'
import {PddError,type PddDriver,type readPddSettings} from './pdd.ts'
import {
  afterSaleDaysMatch, afterSaleListQuery, afterSaleQuery, buildPddAfterSaleMetrics, buildPddFontMap,
  buildPddTradeMetrics, decodePddValue, parsePddFont, parsePddFontInfo, pddApi, tradeDaysMatch, tradeQuery,
} from './pdd-api.ts'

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

async function callApi(page:Page,path:string,body:unknown,rule:string|undefined,signal:AbortSignal):Promise<unknown> {
  await delay(REQUEST_GAP,undefined,{signal})
  const reply=await abortable(page.evaluate(async ({path,body,rule}):Promise<ApiReply>=>{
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
      const result=await (api.post as (path:string,body:unknown,init?:unknown)=>Promise<unknown>)(path,body,
        rule?{headers:{webspiderrule:rule}}:undefined)
      return {ok:true,data:result}
    } catch (error) {return {ok:false,error:describe(error)}}
  },{path,body,rule:rule??null}),signal)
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
    console.error('[pdd] font error:', error)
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
  const info=delayed('交易',decodePddValue(await callApi(page,pddApi.tradeInfo,tradeQuery(range),font.rule,signal),font.map))
  return {info,rule:font.rule}
}

export function pddCollector(config:CollectorConfig,settings:Settings) {
  const directory=config.local??config.appData
  const collect:PddDriver=async(range,signal,progress)=>{
    config.onAutomation?.('pdd')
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
        const tradeList=delayed('交易',await callApi(session.page,pddApi.tradeList,tradeQuery(range),rule,signal))
        if (!tradeDaysMatch((tradeList as {dayList?:unknown}).dayList,range)) {
          throw new PddError('交易数据日期与所选周期不符，请核对后重新采集。')
        }
        report('正在读取售后考核指标')
        const afterSaleDetail=delayed('售后',await callApi(session.page,pddApi.afterSaleInfo,afterSaleQuery(range),undefined,signal))
        if ((afterSaleDetail as {statDate?:unknown}).statDate!==range.end) {
          throw new PddError('售后考核指标日期与所选周期不符，请核对后重新采集。')
        }
        const afterSaleList=await callApi(session.page,pddApi.afterSaleList,afterSaleListQuery(range),undefined,signal)
        if (!afterSaleDaysMatch(afterSaleList,range)) {
          throw new PddError('售后趋势日期与所选周期不符，请核对后重新采集。')
        }
        const afterSale=buildPddAfterSaleMetrics(afterSaleDetail)
        shops.push({shop,trade,afterSale})
        report('已完成交易和售后数据读取')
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
