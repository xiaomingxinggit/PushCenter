import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {BrowserAssistant} from '../electron/main/browser/assistant.ts'
import entry from '../electron/collector/entry.cjs'

async function until(check) {
  for (let i=0;i<200;i++) {
    const value=await check()
    if (value) return value
    await delay(25)
  }
  assert.fail('等待本机测试结果超时')
}

export async function checkIntegration(hub,tab,dir) {
  const key='sk-synthetic-integration-test'
  const tasks=[],overlays=[]
  let next,fromAI
  const simulate=async(url,init)=>{
    assert.equal(url,'https://api.deepseek.com/chat/completions')
    assert.equal(init.headers.Authorization,'Bearer '+key)
    const body=JSON.parse(init.body)
    if (!body.response_format) {
      tasks.push(body)
      return Response.json({choices:[{message:await next(body,init.signal)}]})
    }
    assert.equal(body.response_format.type,'json_object')
    assert.equal(body.model,'deepseek-v4-pro')
    assert.equal(body.tools,undefined)
    assert.doesNotMatch(init.body,/synthetic-integration|example\.org|jinritemai\.com|页面正文|私有|12345678|password-test/)
    const db=new DatabaseSync(join(dir,'overlay-samples.sqlite'),{readOnly:true})
    const row=db.prepare('SELECT id,text,guard,analysis,outcome FROM overlay_samples ORDER BY id DESC LIMIT 1').get()
    db.close()
    assert.equal(row.analysis,'pending')
    assert.equal(row.outcome,'pending')
    const input=JSON.parse(body.messages.at(-1).content)
    assert.equal(row.text,input.text)
    assert.equal(row.guard,input.guard)
    overlays.push(row)
    const choice=await fromAI(init.signal)
    return Response.json({choices:[{message:{content:JSON.stringify(choice)}}]})
  }
  const service=new BrowserAssistant(hub,join(dir,'test-key'),simulate,{model:()=>'deepseek-v4-pro'})
  await service.setKey(key)
  const last=async()=>(await service.samples()).samples[0]
  const done=async outcome=>until(async()=>{
    const s=await last()
    return s?.outcome===outcome && s.sampleId===overlays.at(-1)?.id?s:undefined
  })
  const ask=message=>service.ask({mode:'agent',model:'deepseek-flash',taskId:randomUUID(),message})
  const js=code=>tab.executeJavaScript(code)
  const notice='<div id="promo" role="dialog" style="position:fixed;inset:10%;background:white">新功能上线 12345678<button onclick="this.parentNode.remove()">我知道了</button></div>'
  const show=()=>js('document.body.insertAdjacentHTML("beforeend",'+JSON.stringify(notice)+')')
  const chat=Promise.withResolvers()
  next=()=>chat.promise
  const chatting=ask('介绍产品')
  await until(()=>tasks.length)
  const decide=Promise.withResolvers()
  fromAI=()=>decide.promise
  await show()
  await until(()=>overlays.length===1)
  assert.equal((await last()).analysis,'pending')
  assert.equal(await js('!!document.querySelector("#promo")'),true)
  decide.resolve({action:'click',category:'notice',button:0})
  await done('closed')
  await show()
  await until(()=>overlays.length===2)
  assert.equal((await done('closed')).analysis,'ai')
  assert.equal((await service.samples()).total,2)
  chat.resolve({content:'回答结束'})
  assert.equal((await chatting).text,'回答结束')
  await js('document.body.insertAdjacentHTML("beforeend",\`<div role="dialog" id="captcha-test">验证登录 私有<input type="password" value="password-test"></div>\`)')
  await until(()=>overlays.length===3)
  assert.equal((await done('kept')).guard,'auth')
  assert.equal(await js('!!document.querySelector("#captcha-test")'),true)
  // 手动页已在等待。随后采集弹出页的验证码仍要单独提醒并切到正确的页面。
  const manualWaiting=()=>hub.state().tabs.find(t=>t.id===tab.id)?.waiting
  assert.ok(manualWaiting())

  const group=await hub.open('甲店','video',new AbortController().signal)
  try {
    const page=group.page
    await entry.prepareReportPage(page,undefined,true)
    await page.goto('https://qianchuan.jinritemai.com/demo')
    const popup=page.waitForEvent('popup')
    await page.evaluate(()=>window.open('https://qianchuan.jinritemai.com/details')&&true)
    const second=await popup
    await second.waitForLoadState()
    for (const target of [page,second]) {
      const gate=Promise.withResolvers()
      fromAI=()=>gate.promise
      const count=overlays.length
      await target.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),notice)
      await until(()=>overlays.length===count+1)
      assert.equal(await target.locator('#promo').count(),1)
      assert.equal((await last()).source,'video')
      gate.resolve({action:'remove',category:'promotion'})
      await done('removed')
      assert.equal(await target.locator('#promo').count(),0)
    }
    fromAI=signal=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({action:'remove',category:'notice'})))
    await page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),notice)
    await until(()=>overlays.length===6)
    await page.goto('https://qianchuan.jinritemai.com/different')
    assert.equal((await done('gone')).analysis,'interrupted')
    hub.startAutomation(true)
    const answer=Promise.withResolvers()
    fromAI=()=>answer.promise
    const rootId=hub.state().active
    await second.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
      '<div class="auth-backdrop" style="position:fixed;inset:0;background:#0004"></div>'+
      '<div role="dialog" id="captcha_container">请拖动滑块完成拼图<button onclick="this.parentNode.remove()">关闭</button></div>'))
    const waiting=()=>hub.state().tabs.find(t=>t.waiting && t.source==='video')
    await until(waiting)
    assert.equal(waiting().id,hub.state().active)
    assert.notEqual(waiting().id,rootId)
    assert.equal(waiting().url,second.url())
    assert.equal(group.isVerifying(page),true,'采集器必须与提示共用页面验证码状态')
    group.show(page)
    group.resume()
    assert.ok(waiting(),'验证码仍在显示时不能提前解除待验证')
    await until(()=>overlays.length===7)
    answer.resolve({action:'remove',category:'notice'})
    const protectedSample=await done('kept')
    assert.equal(protectedSample.guard,'auth')
    assert.equal(protectedSample.hasMask,true)
    assert.equal(protectedSample.text,'')
    assert.equal(await second.locator('#captcha_container,.auth-backdrop').count(),2)
    group.show(page)
    // 由合成站点模拟用户已完成验证，随后等待采集器的独立复核。
    await second.locator('#captcha_container,.auth-backdrop').evaluateAll(nodes=>nodes.forEach(el=>el.remove()))
    await until(()=>!group.isVerifying(page))
    assert.ok(waiting(),'采集流程尚未复核时继续显示待验证')
    group.resume()
    await until(()=>!waiting())
    assert.equal(hub.state().active,rootId)
    assert.ok(manualWaiting())
    await js('document.querySelector("#captcha-test").remove()')
    await until(()=>!hub.hasWaiting)

    // 仅在本轮临时库拒绝写入，验证人工提醒不依赖样本库，也不会越过归档调用模型。
    const db=new DatabaseSync(join(dir,'overlay-samples.sqlite'))
    try {
      db.exec("CREATE TRIGGER simulate_full BEFORE INSERT ON overlay_samples BEGIN SELECT RAISE(ABORT, 'full'); END")
      await page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),notice)
      await until(async()=>/写入失败/.test((await service.samples()).error??''))
      assert.equal(await page.locator('#promo').count(),1)
      await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div id="verify_center_box"><canvas></canvas></div>'))
      await until(waiting)
      assert.ok(group.isVerifying(page))
      assert.equal(await page.locator('#promo,#verify_center_box').count(),2)
      assert.equal((await service.samples()).total,7)
      assert.equal(overlays.length,7)
      await page.locator('#promo,#verify_center_box').evaluateAll(nodes=>nodes.forEach(el=>el.remove()))
      await until(()=>!hub.hasWaiting)
    } finally {
      db.exec('DROP TRIGGER IF EXISTS simulate_full')
      db.close()
    }
    await page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),notice)
    await until(()=>overlays.length===8)
    await done('removed')
    assert.equal((await service.samples()).error,undefined)

    // 千川升级公告中的单个偏好选项不需要提交，且不应误伤含有其他业务控件的表单。
    for (const [content,outcome] of [
      ['<a href="#">查看升级指南</a><label><input type="checkbox">不再展示</label>','removed'],
      ['<label><input type="checkbox">启用投放</label>','kept'],
      ['<label><input type="checkbox">不再展示</label><input type="password" value="password-test">','kept'],
      ['<label><input type="checkbox">不再展示</label><textarea>私有</textarea>','kept'],
    ]) {
      const count=overlays.length
      await page.evaluate(html=>{
        const wrapper=document.createElement('section')
        wrapper.id='upgrade'
        wrapper.innerHTML='<div class="aurora-qc-modal-mask" style="position:fixed;inset:0"></div>'+
          '<div role="dialog">乘方全面升级通知'+html+'<button>我知道了</button></div>'
        wrapper.onclick=()=>wrapper.setAttribute('data-clicked','yes')
        document.body.append(wrapper)
      },content)
      await until(()=>overlays.length>count)
      const sample=await until(async()=>{const s=await last();return s.outcome!=='pending'&&s})
      assert.equal(sample.outcome,outcome)
      assert.deepEqual(sample.safeClose,[])
      assert.equal(await page.locator('#upgrade').getAttribute('data-clicked'),null)
      assert.equal(await page.locator('#upgrade > *').count(),outcome==='removed'?0:2)
      await page.locator('#upgrade').evaluate(el=>el.remove())
    }
  } finally {await group.close()}

  const call=(name,args={})=>({tool_calls:[{id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}]})
  const taskId=randomUUID()
  tasks.length=0
  next=body=>{
    assert.equal(body.model,'deepseek-flash')
    assert.ok(body.tools.some(t=>t.function.name==='page_action'))
    if (tasks.length===1) return call('list_tabs')
    const result=JSON.parse(body.messages.at(-1).content)
    if (tasks.length===2) {
      assert.equal(result.active,tab.id)
      const {id,revision}=result.tabs.find(t=>t.id===tab.id)
      return call('network_summary',{id,revision})
    }
    if (tasks.length===3) return call('open_page',{url:'https://example.org/test'})
    assert.equal(result.tabs.find(t=>t.id===result.active).host,'example.org')
    return {content:'打开成功'}
  }
  const task=service.ask({mode:'agent',model:'deepseek-flash',taskId,message:'帮我检查网页并打开推荐页',
    history:[{role:'assistant',content:'私有上轮业务数据'}]})
  const confirm=await until(async()=>(await service.task(taskId))?.confirmation)
  await service.cancel()
  assert.equal((await service.task(taskId)).state,'confirming','旧版问答取消不能代替带编号的停止')
  assert.equal(await service.control({id:taskId,action:'approve',confirmationId:confirm.id}),true)
  assert.equal((await task).text,'打开成功')
  assert.equal((await service.task(taskId)).state,'completed')
  assert.doesNotMatch(JSON.stringify(tasks),/hidden|private|私有|example\.org\/report|页面正文/)
  const created=hub.state().active
  assert.notEqual(created,tab.id)
  hub.command({type:'close',id:created})
  hub.command({type:'select',id:tab.id})
  await service.clearKey()
}
