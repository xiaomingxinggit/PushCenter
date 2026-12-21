// 仅在构建后手动运行。测试进程使用独立用户目录和随机本地调试端口，不访问店铺或钉钉。
import { chromium } from 'playwright-core'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import pkg from '../package.json' with {type:'json'}
import { checkAssistantDefault } from './assistant-ui.mjs'

const home=await mkdtemp(join(tmpdir(),'pc-portable-'))
const exe=join(home,'便携版 测试.exe')
await copyFile(resolve(process.argv[2] ?? join('release','PushCenter-Portable-'+pkg.version+'.exe')),exe)
const ack=randomBytes(16).toString('hex')
const launch=args=>{
  const child=spawn(exe,args,{cwd:home,env:{...process.env,PUSHCENTER_HOME:home,PUSHCENTER_TEST_OFFLINE:'1',
    PUSHCENTER_UPDATE_ACK:ack},windowsHide:true,stdio:'ignore'})
  return {child,done:once(child,'exit')}
}
const first=launch(['--remote-debugging-port=0','--pushcenter-background','--updated'])
let second,browser
try {
  const file=join(home,'PushCenter','desktop','DevToolsActivePort')
  let port
  for (let i=0;i<200 && !port;i++) {
    assert.equal(first.child.exitCode,null)
    const content=await readFile(file,'utf8').catch(()=>'')
    port=Number(content.split('\n')[0])
    if (!port) await delay(200)
  }
  assert.ok(port>0,'免安装程序未就绪')
  browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:10000})
  const context=browser.contexts()[0]
  const page=context.pages()[0] ?? await context.waitForEvent('page',{timeout:10000})
  page.setDefaultTimeout(10000)
  await page.getByRole('heading',{name:'推送中心',exact:true}).waitFor()
  const helper=resolve(dirname(fileURLToPath(page.url())),'../../../native/ReadRoster.exe')
  const original=await readFile(helper)
  assert.equal((await page.evaluate(()=>window.desktopRuntime.updates.state())).mode,'portable')
  assert.equal(await readFile(join(home,'.PushCenter-'+ack+'.ready'),'utf8'),'ready')
  const updater=join(dirname(helper),'UpdateInstall.exe')
  assert.deepEqual(await readFile(updater),await readFile('dist/native/UpdateInstall.exe'))
  second=launch([])
  const exit=await Promise.race([second.done,delay(40000,undefined,{ref:false})])
  assert.equal(exit?.[0],0,'第二次启动应交还首个实例并退出')
  // 同一构建共用解压目录时，第二个外壳退出会把首个实例的助手删掉。
  assert.deepEqual(await readFile(helper),original)
  assert.deepEqual(await readFile(updater),await readFile('dist/native/UpdateInstall.exe'))
  await page.reload()
  await page.getByRole('heading',{name:'推送中心',exact:true}).waitFor()
  await page.getByRole('link',{name:'定时任务',exact:true}).click()
  await page.getByRole('main',{name:'定时任务'}).getByText('还没有定时任务',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.desktopRuntime.dailyTasks()),[])
  await page.getByRole('link',{name:'内置浏览器',exact:true}).click()
  await page.getByRole('button',{name:'AI 助手',exact:true}).click()
  await checkAssistantDefault(page)
  await page.getByRole('button',{name:'读取本页'}).waitFor()
  assert.equal((await page.evaluate(()=>window.desktopRuntime.assistant.status())).configured,false)
  console.log('免安装版重复启动后，原窗口、原生助手和定时服务正常')
} finally {
  if (browser) {
    const quit=browser.newBrowserCDPSession().then(session=>session.send('Browser.close'))
    await Promise.race([quit.catch(()=>{}),delay(3000)])
    await browser.close().catch(()=>{})
    await Promise.race([first.done,delay(5000)])
  }
  for (const run of [second,first]) {
    const child=run?.child
    if (child?.pid && child.exitCode===null && !child.signalCode) {
      execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
      await run.done
    }
  }
  await rm(home,{recursive:true,force:true,maxRetries:8})
}
