// 先构建桌面开发入口，再用 node tests/pdd-home.mjs 验收离线商家首页和推广入口。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright-core'

const homeUrl='https://mms.pinduoduo.com/home/'

// 两个调用者均须先在临时店铺和独立地址栏会话安装本地协议处理器。
export async function checkPddHome(page) {
  const state=()=>page.evaluate(()=>window.desktopRuntime.browser.state())
  const link=page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:'拼多多',exact:true})
  const open=async()=>{
    await link.click()
    await page.locator('.pdd-workspace').getByRole('button',{name:'打开商家后台',exact:true}).click()
    await page.getByRole('heading',{name:'内置浏览器',exact:true}).waitFor()
  }
  async function until(check,reason) {
    const end=Date.now()+12000
    do {
      const {active,tabs}=await state()
      const tab=tabs.find(t=>t.id===active)
      if (tab && !tab.loading && check(tab,tabs)) return tab.id
      await delay(100)
    } while (Date.now()<end)
    assert.fail(reason)
  }
  await open()
  const blocked=await until(t=>t.pdd && t.error.includes('-20'),'首次访问未拦截本机地址')
  assert.match((await state()).tabs.find(t=>t.id===blocked).error,/解析结果包含受限的 IPv4 地址/)
  await open()
  const manual=await until(t=>t.source==='manual' && t.pdd && !t.general && t.shop==='测试店' &&
    t.url===homeUrl && t.title==='离线经营数据' && !t.error,'重新打开商家后台未恢复首页')
  assert.equal(manual,blocked)
  const input=page.getByLabel('网页地址',{exact:true})
  await input.fill(homeUrl)
  await input.press('Enter')
  await until(t=>t.id!==manual && t.general && t.pdd && !t.error && t.url===homeUrl &&
    t.title==='Offline address','地址栏未在独立会话打开商家首页')
  await page.getByRole('button',{name:'关闭页面',exact:true}).click()
  await until((_tab,tabs)=>!tabs.some(t=>t.general && t.pdd) && tabs.some(t=>t.id===manual),'未保留原店铺首页')
  return manual
}

if (import.meta.main) {
  const promotionUrl='https://yingxiao.pinduoduo.com/mains/promotionOverview'
  const home=await mkdtemp(join(tmpdir(),'pc-pdd-home-'))
  const root=join(home,'PushCenter')
  const desktop=join(root,'desktop')
  const dir=join(root,'shop-sessions','pdd-'+createHash('sha256').update('测试店').digest('hex'))
  let runtime
  try {
    await mkdir(join(root,'settings'),{recursive:true})
    await writeFile(join(root,'settings','pdd-shops.local.json'),JSON.stringify(['测试店']))
    runtime=await electron.launch({
      args:['.','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
      env:{...process.env,PUSHCENTER_HOME:home,PUSHCENTER_TEST_OFFLINE:'1',VITE_DEV_SERVER_URL:''},
      timeout:25000,
    })
    const ready=await runtime.evaluate(async({app,session},{home,desktop,dir,homeUrl,promotionUrl})=>{
      await app.whenReady()
      if (process.env.PUSHCENTER_TEST_OFFLINE!=='1' || process.env.PUSHCENTER_HOME!==home ||
          app.getPath('userData')!==desktop || app.getPath('sessionData')!==desktop) throw new Error('需要隔离环境')
      const store=session.fromPath(dir)
      const address=session.fromPartition('pushcenter-pdd',{cache:false})
      const sessions=[store,address,session.fromPartition('pushcenter-browsing',{cache:false}),session.defaultSession]
      globalThis.pddHomeVisits=[]
      let first=true
      for (const current of sessions) {
        current.resolveHost=async()=>{
          if (current===store && first) {
            first=false
            return {endpoints:[{address:'127.0.0.1',family:'ipv4'}]}
          }
          return {endpoints:[{address:'198.18.0.41',family:'ipv4'},{address:'2001:2::41',family:'ipv6'}]}
        }
        current.protocol.handle('https',request=>{
          if (![homeUrl,promotionUrl].includes(request.url) || (current!==store && current!==address)) return new Response(null,{status:404})
          const homePage=request.url===homeUrl
          const title=homePage ? (current===store?'离线经营数据':'Offline address') : (current===store?'店铺推广':'独立推广')
          const body=homePage ? '<h1>离线商家首页</h1><a target="_blank" href="'+promotionUrl+'">推广</a>' : '<h1>离线推广</h1>'
          globalThis.pddHomeVisits.push(title)
          return new Response('<!doctype html><meta charset="utf-8"><title>'+title+'</title>'+body,
            {headers:{'Content-Type':'text/html;charset=utf-8'}})
        })
        if (!await current.protocol.isProtocolHandled('https')) return false
      }
      return true
    },{home,desktop,dir,homeUrl,promotionUrl})
    assert.equal(ready,true)
    const page=await runtime.firstWindow()
    page.setDefaultTimeout(10000)
    await page.getByRole('navigation',{name:'主导航'}).waitFor()
    assert.deepEqual(await page.evaluate(async()=>(await window.desktopRuntime.browser.state()).pddShops),['测试店'])
    const manual=await checkPddHome(page)
    assert.deepEqual(await runtime.evaluate(()=>globalThis.pddHomeVisits),['离线经营数据','Offline address'])
    const waitForPromotion=general=>page.waitForFunction(async({manual,promotionUrl,general})=>{
      const {active,tabs}=await window.desktopRuntime.browser.state()
      const tab=tabs.find(t=>t.id===active)
      return tab && tab.id!==manual && !tab.loading && !tab.error && tab.pdd && tab.url===promotionUrl &&
        tab.general===general && tab.shop===(general?'':'测试店') && tab.title===(general?'独立推广':'店铺推广')
    },{manual,promotionUrl,general})
    await runtime.evaluate(({webContents},id)=>webContents.fromId(id).executeJavaScript('document.querySelector("a").click()',true),manual)
    await waitForPromotion(false)
    const input=page.getByLabel('网页地址',{exact:true})
    await input.fill(promotionUrl)
    await input.press('Enter')
    await waitForPromotion(true)
    assert.deepEqual(await runtime.evaluate(()=>globalThis.pddHomeVisits),['离线经营数据','Offline address','店铺推广','独立推广'])
    const state=()=>page.evaluate(()=>window.desktopRuntime.browser.state())
    const command=request=>page.evaluate(request=>window.desktopRuntime.browser.command(request),request)
    const before=await state()
    const platform=page.locator('.store-platform[data-platform="pdd"]')
    const promotion=platform.getByRole('button',{name:'打开推广',exact:true})
    const current=platform.locator('button[aria-current="page"]')
    assert.equal(await current.count(),0)
    await promotion.click()
    await waitForPromotion(false)
    await current.filter({hasText:'推广'}).waitFor()
    const first=await state()
    assert.equal(first.tabs.length,before.tabs.length+1)
    assert.ok(!before.tabs.some(t=>t.id===first.active))
    assert.ok(first.tabs.some(t=>t.id===first.active && t.source==='manual'))
    assert.ok(first.tabs.some(t=>t.id===before.active && t.general && t.url===promotionUrl))
    assert.ok(first.tabs.some(t=>t.id===manual && t.url===homeUrl))
    await platform.getByRole('button',{name:'打开拼多多后台',exact:true}).click()
    await current.filter({hasText:'后台'}).waitFor()
    assert.equal((await state()).active,manual)
    await promotion.click()
    await waitForPromotion(false)
    const second=await state()
    assert.equal(second.active,first.active)
    assert.equal(second.tabs.length,first.tabs.length)
    assert.deepEqual(await runtime.evaluate(()=>globalThis.pddHomeVisits),['离线经营数据','Offline address','店铺推广','独立推广','店铺推广'])
    for (const shop of ['','未启用店']) {
      await assert.rejects(command({type:'open',site:'pdd-promotion',shop}),/拼多多店铺打开推广/)
    }
    for (const site of [promotionUrl,'constructor']) {
      await assert.rejects(command({type:'open',site,shop:'测试店'}),/有效店铺入口/)
    }
    console.log('拼多多离线验收通过，已验证首页拦截与重试、推广入口复用、店铺会话和地址栏独立会话。')
  } finally {
    await runtime?.close()
    await rm(home,{recursive:true,force:true,maxRetries:8})
  }
}
