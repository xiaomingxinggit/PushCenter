import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import { app, session, webContents } from 'electron'
import { ShopBrowser } from '../electron/main/browser/shops.ts'
import { BrowserAssistant } from '../electron/main/browser/assistant.ts'
import {checkIntegration} from './assistant-integration.mjs'

const dir=process.argv.at(-1)
app.setPath('userData',dir)
app.on('window-all-closed',()=>{})
const syntheticSite=body=>new Response('<!doctype html><meta charset="utf-8">'+body,
  {headers:{'Content-Type':'text/html;charset=utf-8'}})

async function assistant(hub,tab) {
  const folder=join(dir,'private')
  const key='sk-synthetic-test-value'
  const request={model:'deepseek-flash',message:'解释一下'}
  const calls=[]
  let reply={content:'模拟\u00b7回答'}
  const pending=Promise.withResolvers()
  const simulate=async(url,init)=>{
    calls.push({url,method:init.method,redirect:init.redirect,auth:init.headers.Authorization==='Bearer '+key,
      body:JSON.parse(init.body)})
    if (reply==='cancel') {
      pending.resolve()
      return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}))
    }
    if (reply==='error') return new Response('unexpected '+key,{status:401})
    return Response.json({choices:[{message:reply}]})
  }
  const service=new BrowserAssistant(hub,folder,simulate)
  assert.deepEqual(await service.status(),{configured:false,available:true})
  await assert.rejects(service.ask(request),/密钥/)
  await assert.rejects(service.setKey(' '),/密钥/)
  const snapshot=await service.snapshot(tab.id)
  assert.match(snapshot.text,/页面正文/)
  assert.equal(calls.length,0)
  assert.deepEqual(await service.setKey(key),{configured:true,available:true})
  const files=await readdir(folder)
  assert.equal(files.length,1)
  assert.equal((await readFile(join(folder,files[0]))).includes(key),false)
  const reopened=new BrowserAssistant(hub,folder,simulate)
  const normal=await reopened.ask({...request,history:[{role:'user',content:'历史问题',tool_calls:[{}]}]})
  assert.deepEqual(normal,{text:'模拟 回答'})
  assert.equal(calls[0].url,'https://api.deepseek.com/chat/completions')
  assert.equal(calls[0].method,'POST')
  assert.equal(calls[0].redirect,'error')
  assert.equal(calls[0].auth,true)
  assert.equal(calls[0].body.model,'deepseek-flash')
  assert.deepEqual(calls[0].body.messages[1],{role:'user',content:'历史问题'})
  assert.doesNotMatch(JSON.stringify(calls[0].body),/页面正文|fxg\.jinritemai|synthetic-test/)
  await assert.rejects(reopened.ask({...request,pageId:tab.id}),/确认|变化/)
  await assert.rejects(reopened.ask({...request,pageId:tab.id,pageRevision:tab.revision+1}),/确认|变化/)
  assert.equal(calls.length,1)
  const suggest=url=>({type:'function',function:{name:'suggest_open_page',arguments:JSON.stringify({url})}})
  reply={content:null,tool_calls:[suggest('https://example.org/help')]}
  const suggested=await reopened.ask({...request,model:'deepseek-v4-pro',pageId:tab.id,pageRevision:tab.revision})
  assert.equal(suggested.url,'https://example.org/help')
  assert.equal(hub.state().active,tab.id)
  assert.equal(calls[1].body.model,'deepseek-v4-pro')
  assert.deepEqual(calls[1].body.tools.map(tool=>tool.function.name),['suggest_open_page'])
  const shared=JSON.stringify(calls[1].body)
  assert.match(shared,/页面正文/)
  assert.doesNotMatch(shared,/hidden|secret|synthetic-test|catalog|店铺专用|私有|页面凭证/)
  reply={content:'仅供参考',tool_calls:[suggest('https://localhost/path')]}
  assert.equal((await reopened.ask(request)).url,undefined)
  reply='error'
  await assert.rejects(reopened.ask(request),error=>/密钥/.test(error.message) && !error.message.includes(key))
  reply='cancel'
  const waiting=reopened.ask(request)
  await pending.promise
  await reopened.cancel()
  await assert.rejects(waiting,/取消|停止/)
  assert.deepEqual(await reopened.clearKey(),{configured:false,available:true})
  assert.deepEqual(await readdir(folder),[])
  await assert.rejects(service.ask(request),/密钥/)
  assert.equal(calls.length,5)
}

async function run() {
  const hub=new ShopBrowser(join(dir,'sessions'),[{name:'甲店',compassId:'100'}],()=>{})
  const shop=hub.session('甲店')
  shop.protocol.handle('https',()=>syntheticSite('<title>商家</title><p>店铺专用</p>'))
  const browsing=session.fromPartition('pushcenter-browsing',{cache:false})
  browsing.resolveHost=async host=>({endpoints:[{address:host==='lan.example.org'?'10.0.0.1':'8.8.8.8',family:'ipv4'}]})
  browsing.protocol.handle('https',request=>syntheticSite(
    '<title>独立\u00b7测试</title><h1>'+(new URL(request.url).pathname==='/details'?'details':'目录')+'</h1><p>页面正文</p>'+
    '<div class="puzzle-card">儿童拼图 100 片</div>'+
    '<input value="私有输入值"><textarea>私有备注</textarea><div contenteditable>私有草稿</div>'+
    '<a href="https://example.org/?code=私有标识">帮助</a><p hidden>私有隐藏</p>'+
    '<p>api_key=页面凭证</p><p>https://example.org/?token=私有参数</p>'+
    '<p><span>密钥</span><span>私有字串A</span></p>'))

  const open=async request=>{
    const {active}=hub.command(request)
    const wc=webContents.fromId(active)
    if (wc.isLoadingMainFrame()) await once(wc,'did-stop-loading')
    return wc
  }
  const view=()=>hub.state().tabs.find(tab=>tab.id===hub.state().active)
  for (const url of ['file:///C:/','javascript:alert(1)','data:text/plain,hello','http://example.org','https://127.1',
    'https://0x7f000001','https://[::1]','https://localhost','https://test.localhost','https://private.local',
    'https://account:secret@example.org','https://example.org:8088','https://example.org\\@localhost']) {
    assert.throws(()=>hub.command({type:'navigate',url}),/网址|HTTPS/)
  }
  assert.equal(hub.state().tabs.length,0)
  const store=await open({type:'open',shop:'甲店',site:'shop'})
  await store.executeJavaScript('localStorage.setItem("private","shop-only")')
  const general=await open({type:'navigate',id:store.id,url:'fxg.jinritemai.com/catalog?token=hidden#private'})
  assert.equal(general.session,browsing)
  assert.equal(browsing.getStoragePath(),null)
  assert.equal(hub.state().tabs.length,2)
  assert.equal(view().general,true)
  assert.equal(view().url,'https://fxg.jinritemai.com/catalog')
  assert.equal(view().title,'独立 测试')
  assert.equal(await general.executeJavaScript('localStorage.getItem("private")'),null)
  assert.equal(await general.executeJavaScript('typeof window.desktopRuntime'),'undefined')
  assert.equal(await general.executeJavaScript('window.open("file:///C:/")===null'),true)
  assert.equal(await general.executeJavaScript('window.open("https://localhost/x")===null'),true)
  assert.equal(await store.executeJavaScript('window.open("https://example.org")===null'),true)
  const count=webContents.getAllWebContents().length
  const read=await hub.snapshot(general.id)
  assert.equal(read.revision,view().revision)
  assert.equal(read.url,'https://fxg.jinritemai.com/catalog')
  assert.match(read.text,/页面正文/)
  assert.match(read.text,/儿童拼图 100 片/)
  assert.match(read.text,/帮助/)
  assert.doesNotMatch(JSON.stringify(read),/店铺专用|secret|hidden|\u00b7|私有|页面凭证/)
  assert.equal(general.debugger.isAttached(),false)
  assert.equal(webContents.getAllWebContents().length,count)
  await assistant(hub,view())
  // 上一页专测含 token 的地址脱敏。普通营销通知在不含认证参数的页面测试。
  await open({type:'navigate',id:general.id,url:'https://example.org/catalog?view=private'})
  await checkIntegration(hub,general,dir)
  for (let i=0;i<2;i++) {
    await general.executeJavaScript('document.querySelector("p").textContent="更新'+i+'"')
    assert.match((await hub.snapshot(general.id)).text,new RegExp('更新'+i))
    assert.equal(general.debugger.listenerCount('message'),0)
  }
  const attached=once(general.debugger,'message')
  const switching=hub.snapshot(general.id)
  await attached
  hub.command({type:'select',id:store.id})
  await assert.rejects(switching,/切换|变化|当前/)
  assert.equal(general.debugger.isAttached(),false)
  await assert.rejects(hub.snapshot(general.id),/当前/)
  assert.match((await hub.snapshot(store.id)).text,/店铺专用/)
  hub.command({type:'select',id:general.id})
  await general.executeJavaScript('document.body.insertAdjacentHTML("afterbegin",\'<input type=password>\')')
  await assert.rejects(hub.snapshot(general.id),/登录|验证/)
  await general.executeJavaScript('document.body.innerHTML=\'<div id="captcha_container">请完成验证</div>\'')
  await assert.rejects(hub.snapshot(general.id),/登录|验证/)
  hub.command({type:'zoom',id:general.id,factor:0.75})
  assert.ok(Math.abs(view().zoom-.75)<.01)
  assert.throws(()=>hub.command({type:'zoom',id:general.id,factor:2}),/缩放/)
  const first=view().revision
  await open({type:'navigate',id:general.id,url:'https://example.org/details'})
  assert.equal(hub.state().tabs.length,2)
  assert.ok(view().revision>first)
  await assert.rejects(hub.snapshot(general.id,first),/变化|当前/)
  assert.match((await hub.snapshot(general.id)).text,/details/)
  await open({type:'navigate',id:general.id,url:'https://example.org/login?state=secret'})
  await assert.rejects(hub.snapshot(general.id),/登录|验证/)
  assert.equal(await general.executeJavaScript('fetch("https://lan.example.org/private",{mode:"no-cors"}).then(()=>true,()=>false)'),false)
  const id=general.id
  const closed=once(general,'destroyed')
  hub.command({type:'close',id})
  await closed
  await assert.rejects(hub.snapshot(id),/当前|关闭/)
  const task=await hub.open('甲店','live',AbortSignal.timeout(8000))
  task.show(task.page)
  await assert.rejects(hub.snapshot(hub.state().active),/手动|采集/)
  await task.close()
  await hub.close()
  assert.equal(webContents.getAllWebContents().length,0)
}

app.whenReady().then(run).then(()=>app.quit(),error=>{console.error(error);app.exit(1)})
