import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { app, session, webContents } from 'electron'
import { ShopBrowser } from '../electron/main/browser/shops.ts'
import { createPageTools } from '../electron/main/browser/page-tools.ts'

const dir=process.argv.at(-1)
app.disableHardwareAcceleration()
app.setPath('userData',dir)
app.on('window-all-closed',()=>{})
const response=body=>new Response('<!doctype html><meta charset="utf-8">'+body,
  {headers:{'Content-Type':'text/html;charset=utf-8'}})
const fixture=`
  <h1>素材&#183;列表</h1>
  <table><tr><th>类目</th><th>成交</th></tr>
    <tr><td>饮品<span hidden>私有</span></td><td>23</td></tr>
    <tr><td>密钥</td><td>私有凭证</td></tr></table>
  <label>关键词<input type=search value="私有搜索" onkeydown="window.key=event.key"></label>
  <p>私有搜索</p><p>token=私有令牌</p><p hidden>私有隐藏</p>
  <textarea>私有草稿</textarea><div contenteditable>私有编辑</div>
  <h2>筛选条件</h2>
  <select aria-label="月份"><option value="私有一月">一月</option><option value="私有二月">二月</option></select>
  <label><input type=checkbox>仅显示有库存</label>
  <button id="search" onclick="window.result='已查询'" onmouseover="window.over=true">查询</button>
  <button onclick="window.sent=true">发送</button>
  <button onclick="window.unknown=true">继续</button>
  <button hidden>私有隐藏按钮</button>
  <a href="https://example.org/list?token=私有参数">帮助</a>
  <div style="height:2000px"></div>
`

async function run() {
  const hub=new ShopBrowser(join(dir,'sessions'),[{name:'甲店',compassId:'100'}],()=>{})
  // 模拟自动分析保留的提示。手动助手工具也不能越过归档或保留决定。
  hub.overlays.analyze=async()=>({action:'keep',category:'notice'})
  const browsing=session.fromPartition('pushcenter-browsing',{cache:false})
  browsing.resolveHost=async()=>({endpoints:[{address:'8.8.8.8',family:'ipv4'}]})
  browsing.protocol.handle('https',()=>response(fixture))
  hub.session('甲店').protocol.handle('https',()=>response('<h1>本店页面</h1>'))
  const tools=createPageTools(hub)
  const snapshot=tools.find(tool=>tool.name==='page_snapshot')
  const action=tools.find(tool=>tool.name==='page_action')
  const open=async request=>{
    const {active}=hub.command(request)
    const wc=webContents.fromId(active)
    if (wc.isLoadingMainFrame()) await once(wc,'did-stop-loading')
    return wc
  }
  const wc=await open({type:'navigate',url:'https://example.org/list?session=私有'})
  const context={
    message:'关闭弹窗，搜索饮品，筛选二月和仅显示有库存',
    signal:new AbortController().signal,
    checkpoint:async()=>{},progress:()=>{},confirm:async()=>assert.fail('不应请求确认'),
  }
  const page=()=>{
    const {active,tabs}=hub.state()
    return {id:active,revision:tabs.find(t=>t.id===active).revision}
  }
  const read=(args={})=>snapshot.run({...page(),...args},context)
  let view=await read()
  assert.equal(view.id,wc.id)
  assert.equal(view.revision,page().revision)
  assert.match(view.text,/素材 列表/)
  assert.deepEqual(view.tables[0].slice(0,2),[['类目','成交'],['饮品','23']])
  assert.doesNotMatch(JSON.stringify(view),/私有|密钥|token=|\u00b7/)
  const byName=name=>view.controls.find(c=>c.name===name)
  assert.deepEqual(byName('月份').options,['一月','二月'])
  assert.equal(byName('仅显示有库存').checked,false)
  const doAction=(name,operation,extra={},ctx=context)=>action.run({...page(),ref:byName(name).ref,action:operation,...extra},ctx)
  const js=code=>wc.executeJavaScript(code)
  const promo='<div role="dialog"><p>春季促销</p><button aria-label="关闭" onclick="this.parentNode.remove()">×</button></div>'
  await js('document.body.insertAdjacentHTML("afterbegin",'+JSON.stringify(promo)+')')
  await assert.rejects(doAction('关键词','press',{key:'Escape'}),/无效|验证|弹窗/)
  await assert.rejects(read(),/弹窗|验证/)
  await delay(180)
  await assert.rejects(hub.snapshot(wc.id),/弹窗|验证/)
  assert.equal(await js('!!document.querySelector("[role=dialog]")'),true)
  await js('document.querySelector("[role=dialog]").remove()')
  await delay(150)
  view=await read()
  await doAction('关键词','fill',{value:'饮品'})
  assert.equal(await js('document.querySelector("input").value'),'饮品')
  await doAction('关键词','press',{key:'ArrowDown'})
  assert.equal(await js('window.key'),'ArrowDown')
  await doAction('月份','select',{value:'二月'})
  assert.equal(await js('document.querySelector("select").selectedIndex'),1)
  await doAction('仅显示有库存','check',{checked:true})
  assert.equal(await js('document.querySelector("[type=checkbox]").checked'),true)
  await doAction('查询','hover')
  assert.equal(await js('window.over'),true)
  await doAction('查询','click')
  assert.equal(await js('window.result'),'已查询')
  await action.run({...page(),action:'scroll',distance:300},context)
  assert.ok(await js('window.scrollY')>0)
  await action.run({...page(),action:'wait',milliseconds:40},context)
  assert.equal(wc.debugger.isAttached(),false)
  assert.equal(wc.debugger.listenerCount('message'),0)

  // 只接受当前任务最新一轮返回的真实引用，禁止附加脚本、选择器和任意快捷键。
  const old={...page(),ref:byName('查询').ref,action:'click'}
  const otherTask=createPageTools(hub).find(tool=>tool.name==='page_action')
  await assert.rejects(otherTask.run(old,context),/变化/)
  for (const extra of [{selector:'#search'},{script:'window.bad=true'},{ref:'#search'},
    {action:'press',key:'Control+V'},{action:'wait',milliseconds:100000},{action:'fill',value:'sk-synthetic-key'}]) {
    await assert.rejects(action.run({...old,...extra},context),/无效|变化/)
  }
  await js('window.result="未执行"; const q=document.querySelector("#search"); q.replaceWith(q.cloneNode(true))')
  await assert.rejects(action.run(old,context),/变化/)
  assert.equal(await js('window.result'),'未执行')
  view=await read()
  await assert.rejects(action.run(old,context),/变化/)

  // 每次有副作用的动作都确认。拒绝或确认间状态变化不点击。
  const prompts=[]
  const approved={...context,confirm:async(title,detail)=>{prompts.push({title,detail})}}
  const denied={...context,confirm:async()=>{throw new Error('拒绝网页操作')}}
  await assert.rejects(doAction('发送','click',{},denied),/拒绝/)
  assert.equal(await js('window.sent'),undefined)
  await doAction('发送','click',{},approved)
  assert.equal(await js('window.sent'),true)
  assert.match(prompts[0].detail,/example\.org[\s\S]*发送/)
  assert.doesNotMatch(prompts[0].detail,/私有|session=/)
  await doAction('继续','click',{},approved)
  assert.equal(await js('window.unknown'),true)
  await doAction('关键词','fill',{value:'从页面读取的资料'},approved)
  assert.match(prompts[2].detail,/从页面读取的资料/)
  assert.equal(prompts.length,3)
  await js('window.sent=false')
  await assert.rejects(doAction('发送','click',{},{
    ...context,confirm:()=>js('document.querySelectorAll("button")[1].textContent="删除"'),
  }),/变化/)
  assert.equal(await js('window.sent'),false)

  // 主世界的 DOM 方法和全局变量不影响隔离世界的定位和复核。
  await js('HTMLElement.prototype.click=()=>window.forged=true; Document.prototype.querySelectorAll=()=>[];void 0')
  await doAction('查询','click')
  assert.equal(await js('window.forged'),undefined)
  assert.equal(await js('window.result'),'已查询')

  // 资料输入和账户变更不提供入口。表单伪装成普通搜索时也不放行。
  await js('document.body.innerHTML='+JSON.stringify(
    '<h1>商品查询</h1><button>切换账户</button><button>选择店铺</button>'+
    '<a href="https://qianchuan.jinritemai.com/overall?aavid=123">切换</a>'+
    '<div class="qc-navigator-account"><button>菜单</button></div><button class="checkout-account">切换</button>'+
    '<div class="qc-ui-navigator-account-item"><button>乙店</button></div>'+
    '<select aria-label="账户"><option>乙店</option></select>'+
    '<input aria-label="身份证"><input type=file aria-label="文件">'+
    '<input type=submit value="删除" aria-label="查询">'+
    '<input aria-label="私有输入" value="私有输入"><button aria-label="私有输入">查询</button>'+
    '<form><input autocomplete="cc-number" aria-label="卡号"><button>查询</button></form>'+
    '<table><tr><th>口令</th><th>备注</th></tr><tr><td>私有字串</td><td><button>查看</button></td></tr></table>'+
    '<table><tr><td>编号</td><td>银行卡</td><td>备注</td></tr><tr><td>1</td><td>私有卡号</td><td>私有备注</td></tr></table>'+
    '<form><button formaction="javascript:void(0)">查看</button></form>'))
  view=await read()
  assert.deepEqual(view.controls,[])
  assert.doesNotMatch(JSON.stringify(view),/私有|口令|银行卡/)
  for (const panel of ['<input type=password>','<input autocomplete=one-time-code>',
    '<div class="captcha-panel"><button>关闭</button></div>','<div>请拖动滑块完成拼图</div>',
    '<div>请向右滑动完成拼图</div>','<div class="puzzle-slider"><div class="slider-handle">向右滑动</div></div>',
    '<div class="puzzle-slider"><span>向右滑动</span></div>',
    '<iframe title="滑块验证"></iframe>',
    '<section role=dialog><button>确认授权</button></section>','<div id=captcha_container>验证码</div>']) {
    await js('document.body.innerHTML='+JSON.stringify('<h2>验证场景</h2>'+panel))
    await assert.rejects(read(),/验证|授权/)
    await assert.rejects(action.run({...page(),action:'scroll',distance:30},context),/验证|授权/)
    assert.equal(wc.debugger.isAttached(),false,'敏感页面不占用调试连接')
  }
  // 确保最后一个模拟验证页已被主进程识别，覆盖验证结束后恢复读取的路径。
  const verifying=()=>hub.state().tabs.find(tab=>tab.id===wc.id).waiting
  for (let i=0;i<80 && !verifying();i++) await delay(25)
  assert.equal(verifying(),true)
  await js('document.body.innerHTML="<h1>新列表</h1><button onclick=window.sent=true>发布</button>"')
  // DOM 已换页时，预加载脚本可能还在异步通知验证及遮罩状态。只等待状态，不重试助手操作。
  for (let i=0;i<80;i++) {
    try {hub.assertAvailable(wc.id);break}
    catch (error) {
      if (!/登录或验证|弹窗或遮罩/.test(error.message)) throw error
      await delay(25)
    }
  }
  assert.equal(verifying(),false)
  hub.assertAvailable(wc.id)
  view=await read()
  const first={...page(),ref:byName('发布').ref,action:'click'}
  const shop=await open({type:'open',site:'shop',shop:'甲店'})
  await assert.rejects(action.run(first,approved),/变化/)
  await assert.rejects(action.run({...first,...page()},approved),/变化/)
  hub.command({type:'select',id:wc.id})
  await assert.rejects(action.run(first,{...context,confirm:async()=>hub.command({type:'select',id:shop.id})}),/变化/)
  assert.equal(await js('window.sent'),false)
  hub.command({type:'select',id:wc.id})
  await open({type:'navigate',id:wc.id,url:'https://example.org/new'})
  await assert.rejects(action.run(first,approved),/变化/)
  await assert.rejects(action.run({...first,...page()},approved),/变化/)
  await open({type:'navigate',id:wc.id,url:'https://example.org/login?token=private'})
  await assert.rejects(read(),/登录|验证/)
  await open({type:'navigate',id:wc.id,url:'https://example.org/new'})

  // 同名按钮必须向用户展示实际行，页面伪造的 aria-label 不得掩盖可见操作。
  const setBody=body=>js('document.body.innerHTML='+JSON.stringify(body))
  await setBody('<table><tr data-id="A"><td>订单甲</td><td><button aria-label="查询" onclick="window.erased=true">删除</button></td></tr>'+
    '<tr><td>订单乙</td><td><button>删除</button></td></tr></table>'+
    '<button role="私有角色">查看</button>')
  view=await read()
  assert.equal(view.controls[0].name,'删除')
  assert.doesNotMatch(JSON.stringify(view),/私有角色/)
  await assert.rejects(doAction('删除','click',{},{
    ...context,confirm:async(_,detail)=>{
      assert.match(detail,/订单甲/)
      assert.match(detail,/删除/)
      await js('document.querySelector("tr").dataset.id="B"')
    },
  }),/变化/)
  assert.equal(await js('window.erased'),undefined)

  // 业务确认框上的关闭动作仍可能取消当前业务，不能当作营销弹窗跳过。
  await setBody('<section role=dialog><h2>确认支付订单</h2><button onclick="window.closedOrder=true">关闭</button></section>')
  await assert.rejects(read(),/弹窗|验证/)
  assert.equal(await js('window.closedOrder'),undefined)
  await setBody('<button onclick="window.sendPayment=true">查看详情</button>')
  await delay(150)
  view=await read()
  await assert.rejects(doAction('查看详情','click',{},denied),/拒绝/)
  assert.equal(await js('window.sendPayment'),undefined)
  await setBody('<form method="get"><button type="submit" formmethod="post" formaction="/save-order">查询</button></form>')
  view=await read()
  await assert.rejects(doAction('查询','click',{},denied),/拒绝/)
  await assert.rejects(doAction('查询','click',{},{
    ...context,confirm:async()=>{await js('document.querySelector("button").formMethod="get"')},
  }),/变化/)

  // 回车只在未被站点处理的普通搜索中补交一次。脚本改写目标后不得提交。
  await setBody('<form onsubmit="event.preventDefault();window.submits=(window.submits||0)+1">'+
    '<input aria-label="查找" type=search onkeydown="this.form.requestSubmit()"></form>')
  view=await read()
  await doAction('查找','press',{key:'Enter'})
  assert.equal(await js('window.submits'),1)
  await js('document.querySelector("input").onkeydown=event=>event.target.form.action="https://other.example.org/submit";void 0')
  await assert.rejects(doAction('查找','press',{key:'Enter'}),/变化/)
  assert.equal(await js('window.submits'),1)

  // 模型单次结果长度有限，控件、表格和正文均能从上一段结束处续读。
  await setBody(Array.from({length:140},(_,i)=>'<button>商品编号'+i+'</button>').join('')+
    '<table>'+Array.from({length:90},(_,i)=>'<tr><td>第'+i+'行</td><td>'+'合成数据'.repeat(24)+'</td></tr>').join('')+'</table>')
  const summary=await read()
  assert.ok(JSON.stringify(summary).length<=16000,'大页面必须在工具返回限制内分页')
  assert.equal(summary.next.controls,summary.controls.length)
  assert.equal(summary.next.tables,summary.tables[0].length)
  const rest=await read({section:'controls',offset:summary.next.controls})
  assert.equal(rest.controls[0].name,'商品编号'+summary.controls.length)
  assert.equal(rest.controls.at(-1).name,'商品编号139')
  const rows=await read({section:'tables',offset:summary.next.tables})
  assert.equal(rows.tables[0][0][0],'第'+summary.tables[0].length+'行')
  assert.equal(rows.tables[0].at(-1)[0],'第89行')
  const tail=await read({section:'text',offset:summary.next.text})
  assert.match(tail.text,/第89行/)
  await assert.rejects(read({section:'script'}),/无效/)
  await open({type:'navigate',id:wc.id,url:'https://example.org/new'})

  // 取消、销毁和自动采集隔离，调试连接应在任务退出时已释放。
  const abort=new AbortController()
  const reading=snapshot.run(page(),{...context,signal:abort.signal})
  await once(wc.debugger,'message')
  abort.abort()
  await assert.rejects(reading,/停止|取消/)
  assert.equal(wc.debugger.isAttached(),false,'中止快照时释放调试连接')
  assert.equal(wc.debugger.listenerCount('message'),0)
  view=await read()
  const cancelled=new AbortController()
  await assert.rejects(doAction('发送','click',{},{
    ...context,signal:cancelled.signal,confirm:async()=>cancelled.abort(),
  }),/停止|取消/)
  assert.equal(await js('window.sent'),undefined)
  const waiting=action.run({...page(),action:'wait',milliseconds:5000},context)
  const closed=once(wc,'destroyed')
  hub.command({type:'close',id:wc.id})
  await assert.rejects(waiting,/变化|关闭/)
  await closed
  const task=await hub.open('甲店','live',AbortSignal.timeout(8000))
  task.show(task.page)
  await assert.rejects(read(),/手动|采集/)
  await task.close()
  await hub.close()
  assert.equal(webContents.getAllWebContents().length,0)
}

app.whenReady().then(run).then(()=>app.quit(),error=>{console.error(error);app.exit(1)})
