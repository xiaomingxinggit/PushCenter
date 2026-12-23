import { app, BaseWindow, session, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions, type Session } from 'electron'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chromium, type Browser, type Page } from 'playwright-core'
import type { BrowserCommand, BrowserState, ShopEntry, ShopSite, TaskActivity, TaskSource, ViewBounds } from '../../../src/center/browser.ts'
import type { PageSnapshot } from '../../../src/center/assistant.ts'
import type { Profile } from '../profile.ts'
import { PageTransport } from './transport.ts'
import { allowRequest, displayUrl, isLocalBridge, merchantPage, pddHome, publicUrl, requestBlockReason } from './navigation.ts'
import { readSnapshot } from './mcp.ts'
import { OverlayMonitor } from './overlays.ts'
import trade from '../../collector/trade-schema.json' with { type:'json' }

const entries:Record<ShopEntry,string> = {
  pdd:pddHome,
  'pdd-promotion':'https://yingxiao.pinduoduo.com/mains/promotionOverview',
  shop:'https://fxg.jinritemai.com/ffa/mshop/homepage/index',
  compass:'https://compass.jinritemai.com'+trade.page,
}
const background = {x:0,y:0,width:1360,height:900}
type Group = {shop:string; source:TaskSource|'manual'; site?:ShopSite; general?:boolean; transport?:PageTransport
  current?:number; activity?:TaskActivity; step?:number; ending?:boolean}
type Tab = {view:WebContentsView; group:Group; entry?:ShopEntry; readonly waiting:boolean; captcha:boolean; reported:boolean; blocked:boolean; error:string; revision:number; requestBlock?:string}

async function closeTab({view}:Tab) {
  if (view.webContents.isDestroyed()) return
  const closed=once(view.webContents,'destroyed')
  view.webContents.close()
  await closed
}

function allowed(href:string,general?:boolean) {
  if (href==='about:blank') return true
  if (general) return !!publicUrl(href)
  const url = URL.parse(href)
  return !!url && url.protocol==='https:' && !url.username && !url.password && !url.port &&
    ['jinritemai.com','douyin.com','oceanengine.com'].some(domain=>url.hostname===domain || url.hostname.endsWith('.'+domain))
}

function protect(store:Session) {
  store.setPermissionCheckHandler(()=>false)
  store.setPermissionRequestHandler((_page,_permission,answer)=>answer(false))
  store.setDevicePermissionHandler(()=>false)
  store.on('will-download',event=>event.preventDefault())
}

export class ShopBrowser {
  readonly overlays:OverlayMonitor
  private directory:string
  private shops:Profile['shops']
  private pddShops:string[]
  private notify:(reveal:boolean)=>void
  private sessions = new Map<string,Session>()
  private general?:Session
  private tabs = new Map<number,Tab>()
  private active?:number
  private following=false
  private revealVerification=true
  private sequence=0
  private panel?:{window:BrowserWindow; bounds:ViewBounds}
  private visible?:WebContentsView
  private backstage?:BaseWindow
  private closed=false
  private reading?:AbortController

  constructor(directory:string,shops:Profile['shops'],notify:(reveal:boolean)=>void,root=process.cwd(),pddShops:string[]=[]) {
    this.overlays=new OverlayMonitor(app.getPath('userData'),root)
    this.directory=directory
    this.shops=shops
    this.pddShops=pddShops
    this.notify=notify
  }

  session(name:string) {
    const shop=this.shops.find(item=>item.name===name)
    if (!shop || this.closed) throw new Error('未配置该店铺，请先导入三店配置。')
    const existing=this.sessions.get(name)
    if (existing) return existing
    const store=session.fromPath(join(this.directory,shop.compassId))
    protect(store)
    store.webRequest.onBeforeRequest((details,done)=>{
      done({cancel:isLocalBridge(details.url) || (details.resourceType==='mainFrame' && !allowed(details.url))})
    })
    this.sessions.set(name,store)
    return store
  }

  // 地址栏手输进入临时会话。已选店的手动入口和采集页共享该店的登录状态。
  pddSession(shop:string) {
    if (this.closed || (shop!=='' && !this.pddShops.includes(shop))) throw new Error('请核对已启用的拼多多店铺。')
    const key='pdd-'+createHash('sha256').update(shop).digest('hex')
    const existing=this.sessions.get(key)
    if (existing) return existing
    const store=shop ? session.fromPath(join(this.directory,key)) : session.fromPartition('pushcenter-pdd',{cache:false})
    protect(store)
    store.webRequest.onBeforeRequest((details,done)=>{
      const main=details.resourceType==='mainFrame'
      const tab=main && details.webContentsId!==undefined ? this.tabs.get(details.webContentsId) : undefined
      const revision=tab?.revision
      void requestBlockReason(store,details.url,main,'pdd').then(reason=>{
        // 后台资源失败或上一页的迟到结果不能覆盖当前主文档的原因。
        if (tab && tab.revision===revision) tab.requestBlock=reason
        done({cancel:reason!==undefined})
      })
    })
    this.sessions.set(key,store)
    return store
  }

  private browsingSession() {
    if (this.general) return this.general
    const store=session.fromPartition('pushcenter-browsing',{cache:false})
    protect(store)
    store.webRequest.onBeforeRequest((details,done)=>{
      void allowRequest(store,details.url,details.resourceType==='mainFrame').then(ok=>done({cancel:!ok}))
    })
    this.general=store
    return store
  }

  private create(group:Group,opener?:Tab,options?:BrowserWindowConstructorOptions) {
    const pdd=group.site==='pdd'
    const accepts=(href:string)=>{
      if (!pdd) return allowed(href,group.general)
      const url=publicUrl(href)
      return href==='about:blank' || !!url && merchantPage(url)
    }
    const webPreferences = {
      session:pdd ? this.pddSession(group.shop) : group.general ? this.browsingSession() : this.session(group.shop),
      sandbox:true, contextIsolation:true, nodeIntegration:false,
      preload:this.overlays.preload,
      webSecurity:true, webviewTag:false, backgroundThrottling:false, devTools:false,
    }
    const view=new WebContentsView({...options,webPreferences:{...options?.webPreferences,...webPreferences}})
    // 未挂载的 WebContentsView 即使设置 bounds，网页看到的视口仍为 0 × 0。
    this.backstage ??= new BaseWindow({show:false,...background})
    this.backstage.contentView.addChildView(view)
    view.setBounds(background)
    const tab:Tab={view,group,captcha:false,reported:false,blocked:false,error:'',revision:0,
      get waiting(){return this.captcha || this.reported}}
    const wc=view.webContents
    const id=wc.id
    this.overlays.bind(wc,()=>tab.group.source,visible=>this.verification(tab,'captcha',visible),visible=>{
      tab.blocked=visible
      if (visible && this.active===id) this.reading?.abort()
    })
    this.tabs.set(id,tab)
    const changed=()=>this.notify(false)
    wc.setWindowOpenHandler(({url})=>{
      if (!accepts(url) || this.closed || this.groupTabs(tab.group).length>=8) return {action:'deny'}
      return {action:'allow',outlivesOpener:!tab.group.general,overrideBrowserWindowOptions:{show:false,webPreferences},createWindow:child=>{
        const next=this.create(tab.group,tab,child)
        return next.view.webContents
      }}
    })
    wc.on('will-navigate',(event,url)=>{if (!accepts(url)) event.preventDefault()})
    const frameAllowed=(url:string)=>/^(https:|about:|data:|blob:)/.test(url) && !isLocalBridge(url)
    wc.on('will-redirect',(event,url,_inPlace,main)=>{
      if (main ? !accepts(url) : !frameAllowed(url)) {
        event.preventDefault()
        if (main && pdd) {
          tab.error='拼多多页面跳转已拦截，目标不在允许的商家后台网址范围内。'
          changed()
        }
      }
    })
    wc.on('will-frame-navigate',event=>{
      if (!frameAllowed(event.url)) event.preventDefault()
    })
    wc.on('did-start-navigation',(_event,_url,_same,main)=>{
      if (!main) return
      if (this.active===id) this.reading?.abort()
      tab.revision++
      tab.requestBlock=undefined
      changed()
    })
    wc.on('page-title-updated',changed)
    wc.on('did-start-loading',()=>{tab.error='';changed()})
    wc.on('did-stop-loading',changed)
    wc.on('did-navigate',changed)
    wc.on('did-navigate-in-page',changed)
    wc.on('did-fail-load',(_event,code,_description,_url,main)=>{
      if (main && code!==-3) {
        tab.error=pdd && code===-20 && tab.requestBlock ? '拼多多页面已拦截（-20），'+tab.requestBlock+'。' :
          pdd ? '拼多多页面加载失败（'+code+'），请检查网络、代理及域名解析。' :
          group.general ? '无法加载网页，请检查网络和公网 HTTPS 网址。' : '页面加载失败，请检查网络或重新打开店铺。'
        changed()
      }
    })
    wc.on('render-process-gone',()=>{tab.error='页面已中断，请重新打开。';changed()})
    wc.on('before-input-event',(event,input)=>{
      if (input.type!=='keyDown' || !this.panel || this.visible!==view) return
      const address=(input.control||input.meta) && input.key.toLowerCase()==='l'
      const settings=(input.control||input.meta) && !input.shift && !input.alt && input.key===','
      if (input.key==='F6'||address||settings) {
        event.preventDefault()
        const app=this.panel.window.webContents
        app.focus()
        if (address) app.send('browser:address')
        if (settings) app.send('preferences:open')
      }
    })
    wc.once('destroyed',()=>{
      this.tabs.delete(id)
      if (this.backstage && !this.backstage.isDestroyed()) this.backstage.contentView.removeChildView(view)
      if (this.active===id) {
        this.reading?.abort()
        const tabs=[...this.tabs.values()]
        const next = (this.following ? this.taskTab() : undefined) ?? this.groupTabs(tab.group).at(-1) ??
          tabs.find(item=>item.waiting) ?? tabs.reverse().find(item=>item.group.source==='manual')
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

  get hasWaiting() { return [...this.tabs.values()].some(tab=>tab.waiting) }

  // 页面检查和采集器可能同时发现验证码。第一次出现时提醒，两边都解除后再恢复跟随。
  private verification(tab:Tab,origin:'captcha'|'reported',visible:boolean) {
    if (this.closed || tab[origin]===visible) return
    const pendingTask=(t:Tab)=>t.waiting && t.group.source!=='manual' && !t.group.ending
    const waiting=[...this.tabs.values()].some(pendingTask)
    const previous=tab.waiting
    tab[origin]=visible
    if (tab.waiting===previous) return
    const active=this.active===undefined?undefined:this.tabs.get(this.active)
    if (tab.waiting && tab===active) this.reading?.abort()
    if (tab.group.source==='manual' || tab.group.ending) return this.notify(false)
    if (tab.waiting) {
      if (!waiting && (this.following || this.revealVerification)) {
        this.following=true
        this.select(tab,true)
      } else this.notify(false)
    } else {
      const next=[...this.tabs.values()].find(pendingTask)
      if (next && active?.group===tab.group) this.select(next)
      else this.followTask()
    }
  }

  startAutomation(follow:boolean) {
    this.revealVerification=follow
    this.following=follow
    if (follow) this.followTask()
  }

  private taskTab() {
    // 同时采集多店时留在用户正在看的店，验证优先，避免每次接口回包都切换标签页。
    const active=this.active===undefined ? undefined : this.tabs.get(this.active)
    const live=[...this.tabs.values()].filter(t=>t.group.source!=='manual' && !t.group.ending)
    if (active?.waiting && live.includes(active)) return active
    return live.find(t=>t.waiting) ?? live.find(t=>t.group===active?.group && t.group.current===t.view.webContents.id)
      ?? live.filter(t=>t.group.current===t.view.webContents.id)
        .sort((a,b)=>(b.group.step??0)-(a.group.step??0))[0] ?? live.at(-1)
  }

  private followTask() {
    const tab=this.following && this.taskTab()
    if (tab && this.active!==tab.view.webContents.id) this.select(tab)
    else this.notify(false)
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
    if (this.active!==tab.view.webContents.id) this.reading?.abort()
    this.active=tab.view.webContents.id
    this.present()
    this.notify(reveal)
  }

  shopNames() {return this.shops.map(s=>s.name)}

  assertAvailable(id?:number) {
    const tab=id===undefined?undefined:this.tabs.get(id)
    if (tab?.waiting) throw new Error('请先手动完成登录或验证。')
    if (tab?.blocked) throw new Error('页面有弹窗或遮罩，请等待自动处理或手动核对。')
  }

  assistantPage(id:number,revision:number) {
    const tab=this.tabs.get(id)
    this.assertAvailable(id)
    if (!tab || this.closed || this.active!==id || tab.revision!==revision || tab.group.source!=='manual' ||
      tab.error || tab.view.webContents.isDestroyed() || tab.view.webContents.isLoadingMainFrame())
      throw new Error('当前手动页面已变化或正在加载，请重新读取。')
    return tab.view.webContents
  }

  async snapshot(id:number,revision?:number,signal?:AbortSignal):Promise<PageSnapshot> {
    const tab=this.tabs.get(id)
    const changed='当前页面已变化，请重新确认后读取。'
    if (this.closed || !tab || this.active!==id || (revision!==undefined && revision!==tab.revision)) throw new Error(changed)
    if (tab.group.source!=='manual') throw new Error('只能读取手动打开的页面，采集页面不支持读取。')
    this.assertAvailable(id)
    const wc=tab.view.webContents
    if (tab.error || wc.isLoadingMainFrame()) throw new Error('请在网页正常加载后重试。')
    if (this.reading) throw new Error('正在读取网页，请稍后重试。')
    const current=this.reading=new AbortController()
    const timeout=AbortSignal.timeout(12000)
    const combined=AbortSignal.any([current.signal,timeout,...(signal?[signal]:[])])
    try {
      const text=await readSnapshot(wc,combined)
      combined.throwIfAborted()
      const {title,url}=this.state().tabs.find(item=>item.id===id)!
      return {id,revision:tab.revision,title,url,text}
    } catch (error) {
      if (current.signal.aborted) {
        this.assertAvailable(id)
        throw new Error(changed)
      }
      if (signal?.aborted) throw new Error('读取已取消。')
      if (timeout.aborted) throw new Error('读取网页超时，请稍后重试。')
      if (error instanceof Error && /^(登录、授权|此页暂时)/.test(error.message)) throw error
      throw new Error('Playwright MCP 无法读取此页，请检查网页状态后重试。')
    } finally { this.reading=undefined }
  }

  state():BrowserState {
    return { configured:!!this.shops.length,pddShops:[...this.pddShops],active:this.active,tabs:[...this.tabs].map(([id,tab])=>{
      const wc=tab.view.webContents
      return {id,shop:tab.group.shop,entry:tab.entry,source:tab.group.source,waiting:tab.waiting,error:tab.error,
        activity:tab.group.current===id ? tab.group.activity : undefined,
        general:!!tab.group.general,pdd:tab.group.site==='pdd',revision:tab.revision,zoom:wc.getZoomFactor(),url:displayUrl(wc.getURL()),
        title:wc.getTitle().replace(/\u00b7/g,' ').replace(/(https?:\/\/[^?#\s]+)[?#]\S*/gi,'$1').slice(0,140),
        host:URL.parse(wc.getURL())?.hostname ?? '',loading:wc.isLoadingMainFrame(),
        back:wc.navigationHistory.canGoBack(),forward:wc.navigationHistory.canGoForward()}
    })}
  }

  command(request:BrowserCommand) {
    if (this.closed) throw new Error('内置浏览器已关闭。')
    if (request?.type==='follow') {
      const target=request.id===undefined ? undefined : this.tabs.get(request.id)
      if (target?.group.current && !target.group.ending) {
        const tab=this.tabs.get(target.group.current)
        if (tab) this.select(tab)
      }
      this.following=true
      this.followTask()
    } else if (request?.type==='overview') {
      this.following=false
      this.reading?.abort()
      this.active=undefined
      this.present()
      this.notify(false)
    } else if (request?.type==='open') {
      const {shop,site:entry}=request
      if (typeof entry!=='string' || !Object.hasOwn(entries,entry)) throw new Error('请选择有效店铺入口。')
      if (entry==='pdd-promotion' && !this.pddShops.includes(shop)) throw new Error('请选择已启用的拼多多店铺打开推广。')
      const site=entry==='pdd-promotion'?'pdd':entry
      // 入口标记只属于手动打开的根标签，页面弹出的子标签共享会话，不继承入口。
      let tab=[...this.tabs.values()].find(t=>t.group.shop===shop && t.entry===entry)
      if (!tab || (site==='pdd' && tab.error && !tab.view.webContents.isLoadingMainFrame())) {
        tab??=this.create({shop,site,source:'manual'})
        tab.entry=entry
        void tab.view.webContents.loadURL(entries[entry]).catch(()=>{})
      }
      this.following=false
      this.select(tab)
    } else if (request?.type==='navigate') {
      const url=publicUrl(request.url,true)
      if (!url) throw new Error('请输入公网 HTTPS 网址，不支持本机地址、账号或自定义端口。')
      const current=request.id===undefined ? undefined : this.tabs.get(request.id)
      if (request.id!==undefined && !current) throw new Error('此页面已关闭。')
      const pdd=merchantPage(url)
      const tab=current?.group.general && (current.group.site==='pdd')===pdd ? current :
        this.create(pdd ? {shop:'',site:'pdd',source:'manual',general:true} : {shop:'独立浏览',source:'manual',general:true})
      this.following=false
      void tab.view.webContents.loadURL(url.href).catch(()=>{})
      this.select(tab)
    } else {
      const tab=this.tabs.get(request?.id)
      if (!tab) throw new Error('此页面已关闭。')
      const wc=tab.view.webContents
      if (request.type==='select') {
        // 显式选中的页面保持不动，重新进入浏览器或点「查看采集」再跟随。
        this.following=tab.waiting && tab.group.source!=='manual'
        this.select(tab)
      }
      else if (request.type==='focus' && this.visible===tab.view) wc.focus()
      else if (tab.group.source!=='manual') throw new Error('请先停止此店铺的采集。')
      else if (request.type==='zoom') {
        if (!Number.isFinite(request.factor) || request.factor<.5 || request.factor>1.5) throw new Error('缩放比例应为 50% 至 150%。')
        wc.setZoomFactor(request.factor)
        this.notify(false)
      }
      else if (request.type==='close') wc.close()
      else if (request.type==='reload') wc.reload()
      else if (request.type==='back') wc.navigationHistory.goBack()
      else if (request.type==='forward') wc.navigationHistory.goForward()
      else throw new Error('无法执行该页面操作。')
    }
    return this.state()
  }

  // 只复用店铺会话及千川账户编号，保留用户手动打开的页面和原有查询条件。
  videoEntry() {
    const manual=[...this.tabs.values()].reverse().filter(t=>t.group.source==='manual' &&
      !t.group.general && t.group.site!=='pdd' && !t.view.webContents.isDestroyed())
    const active=manual.find(t=>t.view.webContents.id===this.active)
    for (const tab of [active,...manual]) {
      if (!tab) continue
      const url=URL.parse(tab.view.webContents.getURL())
      if (url?.origin!=='https://qianchuan.jinritemai.com' || /^\/login\/?$/.test(url.pathname)) continue
      const ids=url.searchParams.getAll('aavid')
      if (ids.length===1 && /^\d{1,32}$/.test(ids[0])) return {shop:tab.group.shop,account:ids[0]}
    }
    const entry=active ?? manual.find(t=>t.group.site==='shop') ?? manual[0]
    if (entry) return {shop:entry.group.shop}
  }

  // 手动页和采集页共用同店 Session，采集只持有并关闭自己这组页面。
  async open(shop:string,source:TaskSource,signal:AbortSignal) {
    signal.throwIfAborted()
    const group:Group={shop,source,...(source==='pdd'?{site:'pdd' as const}:{})}
    const root=this.create(group)
    const wc=root.view.webContents
    group.current=wc.id
    group.activity={message:source==='pdd'?'正在打开拼多多':source==='video'?'正在打开千川':source==='compass'?'正在打开罗盘':'正在打开抖店'}
    this.followTask()
    let browser:Browser|undefined
    let closing:Promise<void>|undefined
    let restoringAccount=false
    const close=()=>closing ??= (async()=>{
      group.ending=true
      signal.removeEventListener('abort',close)
      try {
        await browser?.close()
      } finally {
        group.transport?.close()
        // 只交还用户正在查看的千川计划页。后台、停止和退出仍释放整组临时页。
        const current=this.active===undefined ? undefined : this.tabs.get(this.active)
        if (source==='live' && !restoringAccount && !this.closed && !signal.aborted && current?.group===group &&
            this.visible===current.view && !current.view.webContents.isDestroyed()) {
          const url=URL.parse(current.view.webContents.getURL())
          if (url?.origin==='https://qianchuan.jinritemai.com' &&
              /^\/(?:overall-prom(?:\/detail)?|uni-prom\/(?:overall|detail))\/?$/.test(url.pathname)) {
            current.group={source:'manual',shop}
            current.reported=false
            this.followTask()
          }
        }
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
      const locate=(current?:Page)=>{
        const tabs=this.groupTabs(group)
        if (current===page) return tabs.find(t=>t===root)
        return tabs.reverse().find(t=>t.view.webContents.getURL()===current?.url()) ?? tabs[0]
      }
      const activity=(current:Page|undefined,step:TaskActivity)=>{
        if (group.ending || this.closed || current?.isClosed()) return
        const tab=locate(current)
        if (!tab) return
        group.current=tab.view.webContents.id
        group.step=++this.sequence
        group.activity=step
        this.followTask()
      }
      const show=(current?:Page)=>{
        const tab=this.groupTabs(group).find(t=>t.captcha)??locate(current)
        if (tab) this.verification(tab,'reported',true)
      }
      const resume=()=>{
        for (const tab of this.groupTabs(group)) this.verification(tab,'reported',false)
      }
      // 切换账户后需要借本任务页面切回。采集端在 finally 还原并关闭，不能提前销毁或交还旧账户详情页。
      const holdForRestore=()=>{
        signal.throwIfAborted()
        restoringAccount=true
        signal.removeEventListener('abort',close)
      }
      const isVerifying=()=>this.groupTabs(group).some(t=>t.captcha)
      return {page,show,resume,close,activity,holdForRestore,isVerifying}
    } catch (error) {
      await close()
      signal.throwIfAborted()
      throw error
    }
  }

  async close() {
    this.closed=true
    this.reading?.abort()
    for (const {group} of this.tabs.values()) group.transport?.close()
    await Promise.all([...this.tabs.values()].map(closeTab))
    this.overlays.close()
    this.backstage?.destroy()
    for (const store of this.sessions.values()) {
      store.flushStorageData()
      await store.cookies.flushStore()
    }
  }
}
