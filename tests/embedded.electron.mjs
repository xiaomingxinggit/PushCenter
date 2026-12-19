import { app, BrowserWindow, webContents } from 'electron'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { ShopBrowser } from '../electron/main/browser/shops.ts'
import { createLocalService } from '../electron/main/local-service.ts'
import { renderPicture } from '../electron/main/picture.ts'
import { renderDaily } from '../src/modules/daily-preview.ts'
import { mockSite } from './shop-sites.mjs'

const [dir,phase] = process.argv.slice(-2)
const shops = ['甲店','乙店','丙店'].map((name,i)=>({ name,label:name,compassId:String(110+i),liveName:name }))
app.setPath('userData',dir)
app.on('window-all-closed',()=>{})
const home = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index'
const live = 'https://qianchuan.jinritemai.com/home?aavid=42'

async function collectors(hub,reveal) {
  const require=createRequire(join(process.cwd(),'package.json'))
  const compass=require('./electron/collector/compass.cjs')
  const {createEmbeddedDriver}=require('./electron/collector/index.cjs')
  shops[1].liveName+='-6'
  compass.configureShops(shops)
  require('./electron/collector/shop.cjs').configureShops(shops)
  const options={}
  for (const [index,shop] of shops.entries()) {
    const protocol=hub.session(shop.name).protocol
    protocol.unhandle('https')
    protocol.handle('https',mockSite(shop,index,options))
  }
  const driver=createEmbeddedDriver(hub)
  const collect=compass.createCompass(dir,hub)
  const range={start:'2026-02-03',end:'2026-02-03'}
  const job={startDate:range.start,endDate:range.end}
  const signal=AbortSignal.timeout(32000)
  const names=shops.map(s=>s.name)
  const saved=[]
  const progress=[]
  const update=s=>{progress.push(s);if(process.env.PC_TRACE) console.error(s)}
  const [batch]=await Promise.all([collect(range,signal,update),
    driver.collect(job,names,signal,update,async snapshot=>saved.push(snapshot))])
  assert.deepEqual(batch.shops.map(item=>item.current.pay_amt),[1,1.01,1.02])
  assert.deepEqual(saved.map(item=>item.shop),names)
  assert.deepEqual(saved.map(item=>item.data.rows[0].gmv),[80,81,82])
  assert.ok(saved.every(item=>item.data.rows[0].date===range.start))
  assert.ok(!progress.some(s=>s.includes('Chrome')))
  assert.deepEqual(hub.state().tabs,[])
  assert.equal(reveal.length,1)
  options.authorize=names[1]
  let authorized
  await driver.collect(job,[names[1]],AbortSignal.timeout(8000),(_text,waiting)=>{
    if (!waiting) return
    const state=hub.state()
    const target=state.tabs.find(t=>t.id===state.active)
    assert.ok(target?.waiting && target.host==='sso.douyin.com' && target.shop===names[1])
    void webContents.fromId(target.id).executeJavaScript('document.querySelector("button").click()')
  },async record=>{authorized=record.shop})
  assert.equal(authorized,names[1])
  assert.deepEqual(hub.state().tabs,[])
  delete options.authorize
  options.wrong=names[1]
  await assert.rejects(driver.collect(job,[names[1]],signal,update,async()=>assert.fail('错店不能保存')),/店铺|账号/)
  options.mismatch=names[0]
  await assert.rejects(collect(range,signal,update),/店铺/)
  delete options.mismatch
  // 真实罗盘在跳转登录页之前，先用成功状态和空对象响应身份查询。
  options.signedOut=names[0]
  const signedOut=new AbortController()
  await assert.rejects(collect(range,signedOut.signal,()=>{
    if (hub.state().tabs.some(t=>t.waiting && t.shop===names[0])) signedOut.abort()
  }),/abort/i)
  assert.equal(signedOut.signal.aborted,true)
  delete options.signedOut
  options.challenge=names[1]
  const controller=new AbortController()
  const waiting=collect(range,controller.signal,()=>{
    if (hub.state().tabs.some(tab=>tab.waiting && tab.shop===names[1])) controller.abort()
  })
  await assert.rejects(waiting,/abort/i)
  options.login=names[0]
  const login=new AbortController()
  await assert.rejects(driver.collect(job,[names[0]],login.signal,(_text,waiting)=>{
    if (waiting && hub.state().tabs.some(tab=>tab.waiting && tab.shop===names[0])) login.abort()
  },async()=>assert.fail('未登录不能保存')),/abort/i)
  assert.deepEqual(hub.state().tabs,[])
  assert.ok(reveal.length>=3)
  delete options.wrong
  delete options.challenge
  delete options.login
  await schedule(hub,options)
}

async function schedule(hub,options) {
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  await mkdir(join(dir,'PushCenter'),{recursive:true})
  await writeFile(join(dir,'PushCenter','profile.local.json'),JSON.stringify({version:1,shops,time:'08:55',contacts:[person]}))
  let now=Date.parse('2026-02-04T08:40:00+08:00')
  let reportDate='2026-02-03'
  const images=[],sent=[]
  const config={
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',createBrowser:()=>hub,
    openFolder:async()=>assert.fail('不应打开文件夹'), renderDaily,
    capture:async html=>{
      assert.ok(html.includes(reportDate))
      const png=await renderPicture(html)
      assert.equal(png.readUInt32BE(16),1320)
      assert.ok(png.readUInt32BE(20)>1200)
      images.push(png.length)
      return png
    },
    adapters:{now:()=>now,download:async()=>({
      shifts:shops.map(({name},i)=>({store:name,date:reportDate,person:'测试主播'+i,role:'主播',
        startMinute:540,endMinute:600,time:'09:00-10:00',sheet:'排班',cell:'A'+i,group:'一',original:'测试主播'+i})),
      bytes:new Uint8Array(),downloadedAt:new Date().toISOString(),
    }),contact:async (_exe,_id,name,target,mode)=>sent.push([name,target.nickname,mode])},
  }
  const service=await createLocalService(config)
  try {
    const {settings}=await service.actions.get('center:daily-task')()
    assert.equal(settings.enabled,false)
    await service.actions.get('center:save-daily-task')({...settings,enabled:true})
    now+=10*60000
    await service.daily.tick()
    const result=service.daily.view().last
    assert.equal(result.phase,'ready',result.message)
    assert.equal(images.length,2)
    assert.deepEqual(sent,[])
    now+=5*60000
    await Promise.all([service.daily.tick(),service.daily.tick()])
    assert.equal(service.daily.view().last.phase,'submitted')
    assert.deepEqual(sent,[['直播间-日报.png','小林','send-picture'],['抖店-日报.png','小林','send-picture']])
    assert.equal(hub.state().tabs.length,0)
  } finally { await service.close() }
  const reopened=await createLocalService(config)
  try {
    await reopened.daily.tick()
    assert.equal(reopened.daily.view().last.phase,'submitted')
    assert.equal(sent.length,2)
    assert.equal(images.length,2)
    // 模拟晚开机，最后几秒两项采集都在等用户处理验证。超时必须释放本轮全部页面。
    reportDate='2026-02-04'
    now=Date.parse('2026-02-05T09:04:56+08:00')
    options.challenge=shops[1].name
    options.login=shops[0].name
    const pending=reopened.daily.tick()
    for (let i=0;i<60 && hub.state().tabs.filter(t=>t.waiting).length<2;i++) {
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    assert.deepEqual(hub.state().tabs.filter(t=>t.waiting).map(t=>t.source).sort(),['compass','live'])
    await pending
    assert.equal(reopened.daily.view().last.phase,'missed')
    assert.equal(hub.state().tabs.length,0)
    assert.equal(sent.length,2)
    assert.equal(images.length,2)
    delete options.challenge
    delete options.login
    reportDate='2026-02-05'
    now=Date.parse('2026-02-06T08:55:00+08:00')
    await reopened.daily.tick()
    assert.equal(reopened.daily.view().last.phase,'submitted',reopened.daily.view().last.message)
    assert.equal(sent.length,4)
    assert.equal(images.length,4)
  } finally {await reopened.close()}
}

async function run() {
  const reveal = []
  const hub = new ShopBrowser(join(dir,'sessions'),shops,show=>{if(show) reveal.push(true)})
  for (const {name} of shops) {
    const session = hub.session(name)
    session.protocol.handle('https', request => {
      if (request.url.endsWith('/metrics')) return Response.json({data:123})
      return new Response('<!DOCTYPE html><meta charset="utf-8"><button onclick="window.open(\''+live+'\')">巨量千川</button>',{
        headers:{'Content-Type':'text/html;charset=utf-8'},
      })
    })
  }
  const controller = new AbortController()
  await assert.rejects(hub.open('其他店','live',controller.signal),/店铺/)
  assert.throws(()=>hub.command({type:'open',shop:'甲店',site:'https://example.org'}),/入口/)
  hub.command({type:'open',shop:'甲店',site:'shop'})
  const manual = hub.state().active
  assert.ok(manual)
  hub.command({type:'open',shop:'甲店',site:'shop'})
  assert.equal(hub.state().tabs.length,1)
  assert.throws(()=>hub.command({type:'select',id:-1}),/页面/)
  hub.command({type:'close',id:manual})
  // 页面和弹窗由应用显式绑定。Electron 42 在罗盘创建子目标时会在原生 AutoAttach 中崩溃。
  const attached=[]
  const observe=(_event,wc)=>{
    const send=wc.debugger.sendCommand.bind(wc.debugger)
    wc.debugger.sendCommand=(method,...args)=>{
      if (method==='Target.setAutoAttach') attached.push(wc.id)
      return send(method,...args)
    }
  }
  app.on('web-contents-created',observe)
  const tasks = await Promise.all(shops.map(s=>hub.open(s.name,'live',controller.signal)))
  for (const [index,task] of tasks.entries()) {
    const {page} = task
    page.setDefaultTimeout(4000)
    await page.goto(home)
    const stored = await page.evaluate(()=>localStorage.getItem('shop'))
    assert.equal(stored,phase==='first'?null:shops[index].name)
    assert.equal(await page.evaluate(()=>document.cookie),phase==='first'?'':'test_shop='+index)
    if (phase==='first') await page.evaluate(({name,index})=>{
      localStorage.setItem('shop',name)
      document.cookie='test_shop='+index+'; Path=/; Max-Age=3600; Secure; SameSite=Lax'
    },{name:shops[index].name,index})
    assert.deepEqual(await page.evaluate(()=>[typeof window.desktopRuntime,typeof window.require,typeof window.process]),['undefined','undefined','undefined'])
    assert.ok(await page.evaluate(()=>innerWidth>=1100))
    await page.bringToFront()
    assert.equal(await page.evaluate(()=>window.open('https://example.org/blocked')===null),true)
    const [popup] = await Promise.all([page.waitForEvent('popup'),page.getByText('巨量千川').click()])
    await popup.waitForURL(live,{timeout:4000})
    assert.equal(await popup.opener(),page)
    const [response] = await Promise.all([popup.waitForResponse('**/metrics',{timeout:4000}),
      popup.evaluate(()=>fetch('/metrics',{method:'POST',body:'{}'}).then(r=>r.json()))])
    assert.deepEqual(await response.json(),{data:123})
    assert.equal(response.request().method(),'POST')
    assert.equal(await popup.evaluate(()=>typeof window.desktopRuntime),'undefined')
    await popup.close()
    assert.equal(popup.isClosed(),true)
  }
  app.off('web-contents-created',observe)
  assert.deepEqual(attached,[],'只绑定任务页和指定弹窗，不开启 Chromium 子目标自动接管')
  assert.deepEqual(reveal,[])
  assert.equal(BrowserWindow.getAllWindows().length,0)
  tasks[1].show(tasks[1].page)
  assert.equal(reveal.length,1)
  assert.throws(()=>hub.command({type:'close',id:hub.state().active}),/停止/)
  assert.equal(hub.state().tabs.find(tab=>tab.id===hub.state().active).shop,'乙店')
  const shell = new BrowserWindow({show:false,width:1000,height:750})
  hub.place(shell,{x:20,y:150,width:900,height:500})
  assert.equal(shell.contentView.children.length,1)
  hub.place(shell,null)
  assert.equal(shell.contentView.children.length,0)
  await tasks[0].close()
  controller.abort()
  await Promise.all(tasks.map(task=>task.close()))
  assert.ok(tasks.every(task=>task.page.isClosed()))
  assert.deepEqual(hub.state().tabs,[])
  if (phase==='first') await collectors(hub,reveal)
  await hub.close()
  assert.deepEqual(webContents.getAllWebContents().map(wc=>wc.id),[shell.webContents.id])
  shell.destroy()
}

app.whenReady().then(run).then(()=>app.quit(),error=>{console.error(error);app.exit(1)})
