import { BaseWindow, session, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions, type Session } from 'electron'
import { join } from 'node:path'
import { once } from 'node:events'
import { chromium, type Browser, type Page } from 'playwright-core'
import type { BrowserCommand, BrowserState, ShopSite, TaskSource, ViewBounds } from '../../../src/center/browser.ts'
import type { Profile } from '../profile.ts'
import { PageTransport } from './transport.ts'
import trade from '../../collector/trade-schema.json' with { type:'json' }

const entries = {
  shop:'https://fxg.jinritemai.com/ffa/mshop/homepage/index',
  compass:'https://compass.jinritemai.com'+trade.page,
}
const background = {x:0,y:0,width:1360,height:900}
type Group = {shop:string; source:TaskSource|'manual'; site?:ShopSite; transport?:PageTransport}
type Tab = {view:WebContentsView; group:Group; waiting:boolean; error:string}

async function closeTab({view}:Tab) {
  if (view.webContents.isDestroyed()) return
  const closed=once(view.webContents,'destroyed')
  view.webContents.close()
  await closed
}

function allowed(href:string) {
  if (href==='about:blank') return true
  const url = URL.parse(href)
  return !!url && url.protocol==='https:' && !url.username && !url.password && !url.port &&
    ['jinritemai.com','douyin.com','oceanengine.com'].some(domain=>url.hostname===domain || url.hostname.endsWith('.'+domain))
}

export class ShopBrowser {
  private directory:string
  private shops:Profile['shops']
  private notify:(reveal:boolean)=>void
  private sessions = new Map<string,Session>()
  private tabs = new Map<number,Tab>()
  private active?:number
  private panel?:{window:BrowserWindow; bounds:ViewBounds}
  private visible?:WebContentsView
  private backstage?:BaseWindow
  private closed=false

  constructor(directory:string,shops:Profile['shops'],notify:(reveal:boolean)=>void) {
    this.directory=directory
    this.shops=shops
    this.notify=notify
  }

  session(name:string) {
    const shop=this.shops.find(item=>item.name===name)
    if (!shop || this.closed) throw new Error('未配置该店铺，请先导入三店配置。')
    const existing=this.sessions.get(name)
    if (existing) return existing
    const store=session.fromPath(join(this.directory,shop.compassId))
    store.setPermissionCheckHandler(()=>false)
    store.setPermissionRequestHandler((_page,_permission,answer)=>answer(false))
    store.on('will-download',event=>event.preventDefault())
    store.webRequest.onBeforeRequest((details,done)=>{
      done({cancel:details.resourceType==='mainFrame' && !allowed(details.url)})
    })
    this.sessions.set(name,store)
    return store
  }

  private create(group:Group,opener?:Tab,options?:BrowserWindowConstructorOptions) {
    const webPreferences = {
      session:this.session(group.shop), sandbox:true, contextIsolation:true, nodeIntegration:false,
      webSecurity:true, webviewTag:false, backgroundThrottling:false, devTools:false,
    }
    const view=new WebContentsView({...options,webPreferences:{...options?.webPreferences,...webPreferences}})
    // 未挂载的 WebContentsView 即使设置 bounds，网页看到的视口仍为 0 × 0。
    this.backstage ??= new BaseWindow({show:false,...background})
    this.backstage.contentView.addChildView(view)
    view.setBounds(background)
    const tab:Tab={view,group,waiting:false,error:''}
    const wc=view.webContents
    const id=wc.id
    this.tabs.set(id,tab)
    const changed=()=>this.notify(false)
    wc.setWindowOpenHandler(({url})=>{
      if (!allowed(url) || this.closed || this.groupTabs(group).length>=8) return {action:'deny'}
      return {action:'allow',overrideBrowserWindowOptions:{show:false,webPreferences},createWindow:child=>{
        const next=this.create(group,tab,child)
        return next.view.webContents
      }}
    })
    wc.on('will-navigate',(event,url)=>{if (!allowed(url)) event.preventDefault()})
    wc.on('will-redirect',(event,url,_inPlace,main)=>{if (main && !allowed(url)) event.preventDefault()})
    wc.on('will-frame-navigate',event=>{
      if (!/^(https:|about:|data:|blob:)/.test(event.url)) event.preventDefault()
    })
    wc.on('did-start-loading',()=>{tab.error='';changed()})
    wc.on('did-stop-loading',changed)
    wc.on('did-navigate',changed)
    wc.on('did-navigate-in-page',changed)
    wc.on('did-fail-load',(_event,code,_description,_url,main)=>{
      if (main && code!==-3) { tab.error='页面加载失败，请检查网络或重新打开店铺。'; changed() }
    })
    wc.on('render-process-gone',()=>{tab.error='页面已中断，请重新打开。';changed()})
    wc.on('before-input-event',(event,input)=>{
      if (input.type==='keyDown' && input.key==='F6' && this.panel) {
        event.preventDefault()
        this.panel.window.webContents.focus()
      }
    })
    wc.once('destroyed',()=>{
      this.tabs.delete(id)
      if (this.backstage && !this.backstage.isDestroyed()) this.backstage.contentView.removeChildView(view)
      if (this.active===id) {
        const next = this.groupTabs(group).at(-1) ?? [...this.tabs.values()].find(item=>item.waiting)
        this.active=next?.view.webContents.id
        this.present()
      }
      changed()
    })
    if (opener) {
      if (group.transport) {
        void group.transport.attach(wc,opener.view.webContents).catch(()=>{if (!wc.isDestroyed()) wc.close()})
      }
      if (group.source==='manual' || opener.waiting) this.select(tab)
    }
    changed()
    return tab
  }

  private groupTabs(group:Group) {
    return [...this.tabs.values()].filter(tab=>tab.group===group)
  }

  private present() {
    const {window,bounds}=this.panel ?? {}
    const next=this.active && window && !window.isDestroyed() ? this.tabs.get(this.active)?.view : undefined
    if (this.visible && this.visible!==next) {
      if (window && !window.isDestroyed()) window.contentView.removeChildView(this.visible)
      // Electron 在 destroyed 回调前已清空所属视图的 webContents。
      const previous=this.visible.webContents
      if (previous && !previous.isDestroyed() && this.backstage && !this.backstage.isDestroyed()) {
        this.backstage.contentView.addChildView(this.visible)
        this.visible.setBounds(background)
      }
      this.visible=undefined
    }
    if (!window || !bounds || !next) return
    if (this.visible!==next) {
      this.backstage?.contentView.removeChildView(next)
      window.contentView.addChildView(next)
    }
    next.setBounds(bounds)
    this.visible=next
  }

  place(window:BrowserWindow,bounds:ViewBounds|null) {
    if (!bounds) {
      if (this.visible && !window.isDestroyed()) window.contentView.removeChildView(this.visible)
      this.panel=undefined
    } else {
      const [width,height]=window.getContentSize()
      const {x,y}=bounds
      if (![x,y,bounds.width,bounds.height].every(Number.isFinite)) throw new Error('页面显示范围无效。')
      const scale=window.webContents.getZoomFactor()
      const left=Math.max(0,Math.round(x*scale)), top=Math.max(48,Math.round(y*scale))
      this.panel={window,bounds:{x:left,y:top,
        width:Math.max(1,Math.min(width-left,Math.round(bounds.width*scale))),
        height:Math.max(1,Math.min(height-top,Math.round(bounds.height*scale))),
      }}
    }
    this.present()
  }

  private select(tab:Tab,reveal=false) {
    this.active=tab.view.webContents.id
    this.present()
    this.notify(reveal)
  }

  state():BrowserState {
    return { configured:!!this.shops.length,active:this.active,tabs:[...this.tabs].map(([id,tab])=>{
      const wc=tab.view.webContents
      return {id,shop:tab.group.shop,source:tab.group.source,waiting:tab.waiting,error:tab.error,
        host:URL.parse(wc.getURL())?.hostname ?? '',loading:wc.isLoadingMainFrame(),
        back:wc.navigationHistory.canGoBack(),forward:wc.navigationHistory.canGoForward()}
    })}
  }

  command(request:BrowserCommand) {
    if (request?.type==='overview') {
      this.active=undefined
      this.present()
      this.notify(false)
    } else if (request?.type==='open') {
      const {shop,site}=request
      if (site!=='shop' && site!=='compass') throw new Error('请选择抖店或罗盘入口。')
      let tab=[...this.tabs.values()].find(t=>t.group.shop===shop && t.group.site===site)
      if (!tab) {
        tab=this.create({shop,site,source:'manual'})
        void tab.view.webContents.loadURL(entries[site]).catch(()=>{})
      }
      this.select(tab)
    } else {
      const tab=this.tabs.get(request?.id)
      if (!tab) throw new Error('此页面已关闭。')
      const wc=tab.view.webContents
      if (request.type==='select') this.select(tab)
      else if (request.type==='focus' && this.visible===tab.view) wc.focus()
      else if (tab.group.source!=='manual') throw new Error('请先停止此店铺的采集。')
      else if (request.type==='close') wc.close()
      else if (request.type==='reload') wc.reload()
      else if (request.type==='back') wc.navigationHistory.goBack()
      else if (request.type==='forward') wc.navigationHistory.goForward()
      else throw new Error('无法执行该页面操作。')
    }
    return this.state()
  }

  // 手动页和采集页共用同店 Session，采集只持有并关闭自己这组页面。
  async open(shop:string,source:TaskSource,signal:AbortSignal) {
    signal.throwIfAborted()
    const group:Group={shop,source}
    const root=this.create(group)
    const wc=root.view.webContents
    let browser:Browser|undefined
    let closing:Promise<void>|undefined
    const close=()=>closing ??= (async()=>{
      signal.removeEventListener('abort',close)
      try {
        await browser?.close()
      } finally {
        group.transport?.close()
        await Promise.all(this.groupTabs(group).map(closeTab))
      }
    })()
    signal.addEventListener('abort',close,{once:true})
    try {
      await wc.loadURL('about:blank')
      signal.throwIfAborted()
      group.transport=new PageTransport(wc)
      browser=await chromium.connectOverCDP(group.transport,{noDefaults:true,timeout:15000})
      signal.throwIfAborted()
      const page=browser.contexts()[0]?.pages()[0]
      if (!page) throw new Error('内置浏览器未就绪，请重新采集。')
      const show=(current?:Page)=>{
        const tabs=this.groupTabs(group)
        const tab=tabs.find(t=>t.view.webContents.getURL()===current?.url()) ?? tabs.at(-1)
        if (!tab || tab.waiting) return
        const waiting=[...this.tabs.values()].some(t=>t.waiting)
        tab.waiting=true
        if (!waiting) this.select(tab,true)
        else this.notify(false)
      }
      const resume=()=>{
        const pending=this.groupTabs(group).filter(tab=>tab.waiting)
        if (!pending.length) return
        for (const tab of pending) tab.waiting=false
        const next=[...this.tabs.values()].find(t=>t.waiting)
        if (next && this.active && this.tabs.get(this.active)?.group===group) this.select(next)
        else this.notify(false)
      }
      return {page,show,resume,close}
    } catch (error) {
      await close()
      signal.throwIfAborted()
      throw error
    }
  }

  async close() {
    this.closed=true
    for (const {group} of this.tabs.values()) group.transport?.close()
    await Promise.all([...this.tabs.values()].map(closeTab))
    this.backstage?.destroy()
    for (const store of this.sessions.values()) {
      store.flushStorageData()
      await store.cookies.flushStore()
    }
  }
}
