import assert from 'node:assert/strict'

// 只替换模型边界与任务回执。桌面端仍经过真实的 preload、IPC 和 React 表单。
export function mockAssistant({ipcMain}) {
  for(const name of ['ask','task','control']) ipcMain.removeHandler('assistant:'+name)
  globalThis.testQuestions=[]
  globalThis.testControls=[]
  ipcMain.handle('assistant:ask',(_event,request)=>{
    globalThis.testQuestions.push(request)
    if (request.mode!=='agent') return {data:{text:'已整理示例页面。',url:'https://example.org/summary'}}
    globalThis.testTask={id:request.taskId,state:'running',step:2,message:'核对\u00b7示例表格',log:['读取\u00b7示例数据']}
    if (request.message==='采集运营汇总') Object.assign(globalThis.testTask,{
      state:'confirming',confirmation:{id:'collect',title:'开始采集运营汇总',detail:'更新示例报表，不发送消息'},
    })
    return new Promise(resolve=>{
      globalThis.finishTask=reply=>{
        globalThis.testTask.state=reply.error?'cancelled':'completed'
        globalThis.testTask.log.push('示例任务已收尾')
        resolve(reply)
      }
    })
  })
  ipcMain.handle('assistant:task',async(_event,id)=>{
    const task=globalThis.testTask
    if (id!==task?.id) return {data:null}
    if (globalThis.taskOffline) return {error:'读取进度失败'}
    const snapshot=structuredClone(task)
    if (globalThis.holdPoll) {
      globalThis.holdPoll=false
      await new Promise(resolve=>{globalThis.releasePoll=resolve})
    }
    return {data:snapshot}
  })
  ipcMain.handle('assistant:control',(_event,command)=>{
    globalThis.testControls.push(command)
    const task=globalThis.testTask
    if (command.id!==task.id || (['approve','reject'].includes(command.action) &&
      task.confirmation?.id!==command.confirmationId)) return {data:false}
    if (command.action==='pause') task.state='paused'
    if (command.action==='resume') {
      task.state='confirming'
      task.confirmation={id:'first',title:'核对\u00b7操作',detail:'仅修改示例筛选条件'}
    }
    if (command.action==='approve') {
      task.state='running'
      task.message='等待示例结果'
      delete task.confirmation
    }
    if (command.action==='reject'||command.action==='cancel') task.state='stopping'
    return {data:true}
  })
}

export async function checkAssistantDefault(page) {
  const mode=page.getByRole('group',{name:'助手模式'})
  assert.equal(await mode.getByRole('button',{name:'全权限'}).getAttribute('aria-pressed'),'true')
  assert.match(await page.locator('.ai-panel').innerText(),/按需.*网页.*业务数据.*DeepSeek/)
  assert.equal(await page.getByLabel('仅本次分享当前网页').count(),0)
  await mode.getByRole('button',{name:'仅问答'}).press('Enter')
}

// 人工确认后启动隔离的罗盘采集。两个进度入口都要让出原生视图，保留同一任务及其控制。
export async function checkAssistantCollection(page,runtime) {
  const button=name=>page.getByRole('button',{name,exact:true})
  const task=page.getByRole('region',{name:'助手任务'})
  const browser=page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:'内置浏览器'})
  const views=()=>runtime.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.length)
  await button('全权限').click()
  await page.getByLabel('交给助手的任务').fill('采集运营汇总')
  await button('发送任务').click()
  await task.getByText('开始采集运营汇总').waitFor()
  const id=await runtime.evaluate(()=>globalThis.testTask.id)
  const controls=()=>runtime.evaluate((_,id)=>globalThis.testControls.filter(c=>c.id===id).map(c=>c.action),id)
  await button('仅允许这一次').click()
  await task.getByText('等待示例结果').waitFor()
  assert.deepEqual(await controls(),['approve'])
  const job=await page.evaluate(()=>window.desktopRuntime.modules.operations.collect({date:'2026-02-04',period:'day'}))
  try {
    await page.waitForFunction(async()=>(await window.desktopRuntime.browser.state()).tabs.filter(t=>t.waiting).length===3)
    async function visit(link) {
      await link.press('Enter')
      await page.getByRole('heading',{name:'运营汇总'}).waitFor()
      assert.ok(!await task.isVisible())
      assert.equal(await views(),0,'查看采集进度时必须解除原生网页挂载')
      assert.ok(await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'F6',cancelable:true}))))
      assert.ok(!(await controls()).includes('cancel'),'查看进度不能取消助手')
      const status=await page.evaluate(()=>window.desktopRuntime.modules.operations.status())
      assert.equal(status.id,job.id)
      assert.equal(status.state,'running')
      await browser.press('Enter')
      await task.waitFor()
      await page.locator('.store-viewport').waitFor()
      assert.equal(await views(),1)
      assert.equal(await runtime.evaluate(()=>globalThis.testTask.id),id)
    }
    await visit(page.getByRole('link',{name:'查看采集进度'}))
    await task.getByText(/已暂停后续步骤/).waitFor()
    assert.ok(await button('停止任务').isEnabled())
    await button('继续').press('Space')
    await task.getByText('核对 操作',{exact:true}).waitFor()
    await visit(page.locator('.browser-jobs a[href="#/modules/operations"]'))
    await task.getByText('核对 操作',{exact:true}).waitFor()
    assert.equal((await controls()).filter(action=>action==='approve').length,1,'切换页面不得代替用户同意下一步')
    await button('仅允许这一次').click()
    await button('停止任务').click()
    await task.getByText(/正在停止/).first().waitFor()
    assert.equal((await controls()).filter(action=>action==='cancel').length,1)
  } finally {
    await page.evaluate(id=>window.desktopRuntime.modules.operations.stop(id),job.id)
  }
  await page.waitForFunction(async()=>(await window.desktopRuntime.modules.operations.status()).state==='stopped')
  await runtime.evaluate(()=>globalThis.finishTask({error:'已停止示例采集。'}))
  await page.getByText(/已停止示例采集/).first().waitFor()
  await button('仅问答').click()
}

export async function checkAssistantTasks(page,runtime,followAutomation) {
  const button=name=>page.getByRole('button',{name,exact:true})
  const task=page.getByRole('region',{name:'助手任务'})
  const prompt=page.getByLabel('交给助手的任务')
  const chat=page.getByLabel('向助手提问')
  assert.match(await page.locator('.ai-panel').innerText(),/弹窗.*DeepSeek.*自动分析/)
  await chat.fill('保留问答草稿')
  await page.getByLabel('仅本次分享当前网页').check()
  await button('全权限').click()
  assert.match(await page.locator('.ai-panel').innerText(),/弹窗.*DeepSeek.*自动分析/)
  assert.equal(await prompt.inputValue(),'')
  assert.equal(await page.getByText('已整理示例页面。',{exact:true}).count(),0)
  await prompt.fill('核对示例网页')
  await prompt.press('Enter')
  await task.getByText(/核对 示例表格/).waitFor()
  assert.match(await task.innerText(),/第 2 步/)
  assert.ok(await button('仅问答').isDisabled())
  const request=await runtime.evaluate(()=>globalThis.testQuestions.at(-1))
  assert.equal(request.mode,'agent')
  assert.match(request.taskId,/^[a-f\d-]{36}$/i)
  assert.equal('pageId' in request||'pageRevision' in request,false)
  assert.deepEqual(request.history,[])
  await followAutomation()
  await runtime.evaluate(()=>{globalThis.taskOffline=true})
  await task.getByRole('alert').filter({hasText:/无法刷新/}).waitFor()
  assert.ok(await button('停止任务').isEnabled())
  await runtime.evaluate(()=>{globalThis.taskOffline=false})
  await task.getByRole('alert').waitFor({state:'hidden'})
  await task.locator('summary').press('Enter')
  assert.match(await task.innerText(),/读取 示例数据/)
  await page.keyboard.press('Tab')
  assert.ok(await button('暂停').evaluate(el=>document.activeElement===el&&el.matches(':focus-visible')&&
    el.offsetWidth>=24&&el.offsetHeight>=24))
  await page.keyboard.press('Enter')
  await button('继续').press('Space')
  await task.getByText('核对 操作',{exact:true}).waitFor()
  assert.match(await task.innerText(),/仅修改示例筛选条件/)
  assert.doesNotMatch(await task.innerText(),/\u00b7/)
  const approve=button('仅允许这一次')
  // 主进程不再承认这个任务时，过期的确认不能继续点击。
  await runtime.evaluate(()=>{globalThis.testTask.id='expired'})
  await task.getByRole('alert').filter({hasText:/无法刷新/}).waitFor()
  assert.ok(await approve.isDisabled())
  await runtime.evaluate(()=>{globalThis.testTask.id=globalThis.testQuestions.at(-1).taskId})
  await task.getByRole('alert').filter({hasText:/无法刷新/}).waitFor({state:'hidden'})
  await approve.evaluate(button=>{button.click();button.click()})
  await task.getByText(/等待示例结果/).waitFor()
  assert.deepEqual(await runtime.evaluate(()=>globalThis.testControls),[
    {id:request.taskId,action:'pause'},{id:request.taskId,action:'resume'},
    {id:request.taskId,action:'approve',confirmationId:'first'},
  ])
  await runtime.evaluate(()=>globalThis.finishTask({data:{text:'示例任务\u00b7完成'}}))
  await page.getByText('示例任务 完成',{exact:true}).waitFor()
  await page.getByRole('log',{name:'对话'}).locator('summary').press('Enter')
  await page.getByText('示例任务已收尾',{exact:true}).waitFor()
  await button('仅问答').click()
  assert.equal(await chat.inputValue(),'保留问答草稿')
  assert.ok(!await page.getByLabel('仅本次分享当前网页').isChecked())
  assert.equal(await page.getByText('示例任务 完成',{exact:true}).count(),0)
  await chat.press('Enter')
  await page.waitForFunction(()=>document.querySelector('.ai-compose textarea:enabled'))
  const next=await runtime.evaluate(()=>globalThis.testQuestions.at(-1))
  assert.equal(next.message,'保留问答草稿')
  assert.equal('pageId' in next||'taskId' in next,false)
  assert.deepEqual(next.history,[{role:'user',content:'你好'},{role:'assistant',content:'已整理示例页面。'}])

  await button('全权限').click()
  await prompt.fill('第二次示例任务')
  await button('发送任务').click()
  await button('暂停').click()
  assert.deepEqual(await runtime.evaluate(()=>globalThis.testQuestions.at(-1).history),[],'前一次任务中的资料不能自动分享')
  await button('继续').click()
  await button('拒绝并停止').press('Enter')
  await task.getByText(/正在停止/).first().waitFor()
  const rejected=await runtime.evaluate(()=>globalThis.testControls.at(-1))
  assert.notEqual(rejected.id,request.taskId)
  assert.equal(rejected.action,'reject')
  assert.equal(rejected.confirmationId,'first')
  await runtime.evaluate(()=>globalThis.finishTask({error:'已拒绝该操作。'}))
  await page.getByText(/已拒绝该操作/).first().waitFor()
  await prompt.fill('停止示例任务')
  await button('发送任务').click()
  await task.getByText(/核对 示例表格/).waitFor()
  await button('停止任务').click()
  await task.getByText(/正在停止/).first().waitFor()
  assert.ok(await button('停止任务').isDisabled())
  assert.equal(await runtime.evaluate(()=>globalThis.testControls.at(-1).action),'cancel')
  await runtime.evaluate(()=>globalThis.finishTask({error:'已停止示例任务。'}))
  await page.getByText(/已停止示例任务/).first().waitFor()
  await button('仅问答').click()
}
