// npm run test:desktop [-- <打包的 PushCenter.exe>]，只使用临时配置，不访问真实站点或钉钉。
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const home=await mkdtemp(join(tmpdir(),'pc-desktop-'))
const root=join(home,'PushCenter')
const profile=join(root,'profile.local.json')
const shops=['云朵官方旗舰店','云朵鞋类旗舰店','云朵女鞋旗舰店'].map((name,i)=>({
  name,label:['官方店','鞋类店','女鞋店'][i],compassId:String(2001+i),liveName:name,
}))
const data={version:1,shops,time:'08:55',contacts:[
  {nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'},
]}
const packed=process.argv[2]
const errors=[]
const inspectDir=process.env.PUSHCENTER_TEST_SCREENSHOTS

async function checkBrowser({runtime,page}) {
  const link=name=>page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name,exact:true})
  const button=name=>page.getByRole('button',{name,exact:true})
  const shot=async name=>{
    if(inspectDir) await page.screenshot({path:join(inspectDir,name+'.png')})
  }
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  assert.equal(await page.getByLabel('推送模板').inputValue(),'operations/day')
  await button('定时设置').click()
  await page.getByRole('dialog',{name:'定时任务设置'}).getByText(/托盘/).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'hidden'})
  assert.ok(await button('定时设置').evaluate(el=>document.activeElement===el))
  await shot('dashboard')
  await link('主播业绩').click()
  await button('数据来源').click()
  assert.equal(await page.getByText(/Chrome|扩展令牌/).count(),0)
  await page.keyboard.press('Escape')
  await link('内置浏览器').focus()
  await page.keyboard.press('Enter')
  await page.getByRole('heading',{name:'内置浏览器'}).waitFor()
  for (const {name} of shops) await page.getByText(name,{exact:true}).first().waitFor()
  await shot('browser')
  await fits()
  const resize=async (width,height)=>{
    await runtime.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),[width,height])
    await page.waitForFunction(w=>Math.abs(innerWidth-w)<5,width)
  }
  await resize(390,520)
  await fits()
  await shot('browser-small')
  await resize(1150,760)
  await runtime.evaluate(({session},sessions)=>{
    for (const store of sessions) {
      session.fromPath(store.dir).protocol.handle('https',request=>{
        const host=new URL(request.url).hostname
        const body='<h1>'+store.name+'</h1><p>'+host+'</p>'+
          (host.startsWith('compass.')?'<div id="captcha_container">请完成验证</div>':'')
        return new Response('<!DOCTYPE html><meta charset="utf-8">'+body,{headers:{'Content-Type':'text/html;charset=utf-8'}})
      })
    }
  },shops.map(shop=>({name:shop.name,dir:join(root,'shop-sessions',shop.compassId)})))
  await button('打开抖店').first().click()
  await page.getByText('fxg.jinritemai.com',{exact:true}).first().waitFor()
  const embedded=()=>runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children
    .map(v=>({host:new URL(v.webContents.getURL()).hostname,...v.getBounds()})))
  const views=await embedded()
  assert.equal(views.length,1)
  assert.equal(views[0].host,'fxg.jinritemai.com')
  assert.ok(views[0].width>900 && views[0].height>450 && views[0].y>=96)
  const focused=()=>runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.isFocused())
  await page.keyboard.press('F6')
  assert.ok(await focused())
  await runtime.evaluate(({BrowserWindow})=>{
    const wc=BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    wc.sendInputEvent({type:'keyDown',keyCode:'F6'})
    wc.sendInputEvent({type:'keyUp',keyCode:'F6'})
  })
  await page.waitForFunction(()=>document.hasFocus())
  assert.equal(await focused(),false)
  await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0]
    .webContents.executeJavaScript("void window.open('https://qianchuan.jinritemai.com/home')"))
  await page.getByText('qianchuan.jinritemai.com',{exact:true}).first().waitFor()
  assert.equal((await embedded())[0].host,'qianchuan.jinritemai.com')
  await button('关闭页面').click()
  await page.getByText('fxg.jinritemai.com',{exact:true}).first().waitFor()
  await button('店铺列表').click()
  await button('打开罗盘').nth(1).click()
  await page.getByText('compass.jinritemai.com',{exact:true}).first().waitFor()
  assert.equal((await embedded())[0].host,'compass.jinritemai.com')
  await resize(390,520)
  await fits()
  await page.waitForFunction(()=>document.querySelector('[aria-label="店铺网页"]')?.clientWidth<410)
  await shot('tab-small')
  await button('关闭页面').click()
  await button('打开罗盘').first().waitFor()
  assert.deepEqual(await embedded(),[])
  assert.ok(await button('打开罗盘').nth(1).evaluate(el=>document.activeElement===el))
  await button('打开抖店').first().click()
  await page.getByText('fxg.jinritemai.com',{exact:true}).first().waitFor()
  await link('推送中心').click()
  await button('定时设置').waitFor()
  assert.deepEqual(await embedded(),[])
  assert.ok(!(await page.locator('body').innerText()).includes('\u00b7'))
  await resize(1150,760)
  await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close())
  const job=await page.evaluate(()=>window.desktopRuntime.modules.operations.collect({date:'2026-02-03',period:'day'}))
  assert.equal(job.state,'running')
  await page.getByText(/请完成登录或验证/).waitFor()
  assert.ok(await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()))
  await page.getByLabel('切换店铺页面').locator('option').filter({hasText:'待验证'}).nth(2).waitFor({state:'attached'})
  assert.equal((await embedded())[0].host,'compass.jinritemai.com')
  await button('店铺列表').click()
  await button('继续验证').nth(2).waitFor()
  assert.equal(await button('继续验证').count(),3)
  await button('继续验证').nth(2).click()
  await page.getByText(shops[2].name,{exact:true}).first().waitFor()
  await page.getByRole('link',{name:'查看采集进度'}).click()
  await page.getByRole('heading',{name:'运营汇总'}).waitFor()
  await button('停止采集').click()
  await button('采集三店').waitFor()
  assert.equal((await page.evaluate(()=>window.desktopRuntime.modules.operations.status())).state,'stopped')
  const tabs=(await page.evaluate(()=>window.desktopRuntime.browser.state())).tabs
  assert.deepEqual(tabs.map(t=>t.source),['manual'])
  assert.deepEqual(await embedded(),[])
}
async function start(background=false) {
  const runtime=await electron.launch({
    ...(packed?{executablePath:resolve(packed)}:{}),
    args:[...(packed?[]:['.']),...(background?['--pushcenter-background']:[])],
    env:{...process.env,PUSHCENTER_HOME:home,VITE_DEV_SERVER_URL:''},timeout:25000,
  })
  runtime.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text())})
  try {
    const page=await runtime.firstWindow()
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(6000)
    await page.getByRole('heading',{name:'推送中心',exact:true}).waitFor()
    assert.equal(await runtime.evaluate(({app})=>app.getPath('userData')),join(root,'desktop'))
    return {runtime,page}
  } catch(error) {await runtime.close();throw error}
}

let session
try {
  await mkdir(root)
  const source=join(home,'导入.private.json')
  await writeFile(source,JSON.stringify(data))
  session=await start()
  assert.equal(await session.page.evaluate(async()=>(await window.desktopRuntime.browser.state()).configured),false)
  await session.runtime.evaluate(({dialog},file)=>{
    dialog.showOpenDialog=async()=>({filePaths:[file],canceled:false})
    dialog.showMessageBox=async()=>({response:1})
  },source)
  assert.equal(await session.page.evaluate(()=>window.desktopRuntime.browser.importProfile()),true)
  await assert.rejects(session.page.evaluate(()=>window.desktopRuntime.browser.importProfile()),/已有/)
  await session.runtime.close()
  session=await start()
  const {runtime,page}=session
  assert.deepEqual(await page.evaluate(()=>[typeof window.desktopRuntime.dailyTask,typeof window.desktopRuntime.browser?.state]),
    ['function','function'])
  const status=await page.evaluate(()=>window.desktopRuntime.dailyTask())
  assert.equal(status.settings.enabled,false)
  assert.equal(status.settings.time,'08:55')
  assert.deepEqual(status.settings.contacts,data.contacts)
  const updated=await page.evaluate(settings=>window.desktopRuntime.saveDailyTask({...settings,time:'09:15'}),status.settings)
  assert.equal(updated.settings.time,'09:15')
  assert.equal(await page.evaluate(()=>window.desktopRuntime.modules.hostPerformance.configure===undefined),true)
  const backup=join(home,'副本.private.json')
  await runtime.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({filePath:file,canceled:false})},backup)
  assert.equal(await page.evaluate(()=>window.desktopRuntime.browser.exportProfile()),true)
  assert.deepEqual(JSON.parse(await readFile(backup,'utf8')),{...data,time:'09:15'})
  await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close())
  assert.equal(await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false)
  assert.equal((await page.evaluate(()=>window.desktopRuntime.dailyTask())).settings.time,'09:15')
  await runtime.evaluate(({app})=>{app.emit('second-instance',{},[],process.cwd(),{})})
  assert.equal(await runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true)
  await checkBrowser(session)
  await runtime.close()
  session=await start(true)
  assert.equal(await session.runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false)
  assert.equal((await session.page.evaluate(()=>window.desktopRuntime.dailyTask())).settings.time,'09:15')
  assert.deepEqual(JSON.parse(await readFile(profile,'utf8')),data)
  assert.equal(await session.page.evaluate(()=>window.desktopRuntime.browser.startup()),null)
  if (packed) {
    // 用测试进程里的替身捕获 Windows 启动参数，绝不改测试机的注册表。
    const outer=join(home,'免安装版.exe')
    await session.runtime.evaluate(({app},path)=>{
      app.getLoginItemSettings=()=>({openAtLogin:globalThis.testStartup?.openAtLogin ?? false})
      app.setLoginItemSettings=item=>{globalThis.testStartup=item}
      delete process.env.PUSHCENTER_HOME
      process.env.PORTABLE_EXECUTABLE_FILE=path
    },outer)
    assert.equal(await session.page.evaluate(()=>window.desktopRuntime.browser.setStartup(true)),true)
    assert.deepEqual(await session.runtime.evaluate(()=>globalThis.testStartup),
      {openAtLogin:true,path:outer,args:['--pushcenter-background']})
    assert.equal(await session.page.evaluate(()=>window.desktopRuntime.browser.setStartup(false)),false)
  }
  assert.deepEqual(errors,[])
  console.log('桌面配置、定时、导出、托盘恢复、键盘、弹窗、三店验证接管、停止和重启通过')
} finally {
  await session?.runtime.close().catch(()=>{})
  await rm(home,{recursive:true,force:true,maxRetries:8})
}
