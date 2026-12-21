import assert from 'node:assert/strict'
import { videoBatch } from './video-fixture.ts'

// 独立页面仅注入合成归档和批次状态，不接入本机服务、原生助手或剪贴板。
export async function checkDingTalkProgress(browser,url) {
  const page=await browser.newPage({viewport:{width:1120,height:760},reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  try {
    const date='2026-05-31'
    await page.clock.install()
    await page.addInitScript(batch=>{
      window.stops=[]
      window.polls=0
      window.progress={id:'scheduled-id',source:'scheduled',state:'running',stage:'capture',
        current:0,total:3,submitted:0,elapsedMs:270,stageMs:270,timings:{capture:270}}
      window.desktopRuntime={
        platform:'win32',modules:{video:{
          list:async()=>({batches:[batch],unreadable:[]}),
          status:async()=>({id:'',state:'idle',message:'',completed:0,total:0}),
        }},
        dailyTasks:async()=>[{
          settings:{id:'task',revision:1,kind:'video',name:'样例任务',enabled:false,time:'10:05',contacts:[],groups:[]},
          next:null,last:{phase:'stopped',day:'2026-06-01',reportDate:'2026-05-31',submitted:0,total:1,message:'',updatedAt:1},
        }],saveDailyTask:async()=>{},deleteDailyTask:async()=>{},
        contacts:async()=>[1,2].map(n=>({nickname:'模拟目标'+n,realName:'样例'+n,role:'测试',department:'测试部门'})),
        prepareDingTalk:async()=>{throw new Error('不得进入附件复制')},
        sendDingTalk:({batchId})=>new Promise(resolve=>{window.batchId=batchId;window.finish=resolve}),
        dingTalkStatus:async()=>{
          window.polls++
          const snapshot=structuredClone(window.progress)
          if(window.hold){
            window.hold=false
            await new Promise(resolve=>{window.release=resolve})
          }
          if(window.offline)throw new Error('模拟目标1 不应展示接口错误原文')
          return snapshot
        },
        stopDingTalk:async id=>{
          window.stops.push(id)
          if(id!==window.progress.id)return false
          window.progress.state='stopping'
          return true
        },
      }
    },videoBatch({start:date,end:date}))
    await page.goto(url)
    const progress=page.getByRole('region',{name:'钉钉推送进度'})
    const stop=progress.getByRole('button',{name:'停止推送',exact:true})
    const button=name=>page.getByRole('button',{name,exact:true})
    await progress.getByText(/定时推送/).waitFor()
    assert.match(await progress.innerText(),/准备中/)
    assert.doesNotMatch(await progress.innerText(),/第 0|scheduled-id/)
    await page.getByRole('link',{name:'定时任务'}).click()
    await page.getByRole('heading',{name:'定时任务',exact:true}).waitFor()
    await page.locator('.task-row summary').getByText(/已停止/).waitFor()
    await page.evaluate(()=>Object.assign(window.progress,{stage:'search',current:2,submitted:1,
      elapsedMs:5100,stageMs:350,timings:{capture:270,search:1300}}))
    await progress.getByRole('status').getByText(/搜索收件人/).waitFor()
    assert.match(await progress.innerText(),/第 2 \/ 3 条/)
    assert.match(await progress.innerText(),/350 毫秒/)
    assert.match(await progress.innerText(),/5\.1 秒/)
    await progress.locator('summary').press('Enter')
    assert.match(await progress.locator('details').innerText(),/搜索收件人\s*1\.3 秒/)
    await page.evaluate(()=>{
      window.offline=true
      window.dispatchEvent(new Event('focus'))
    })
    await progress.getByRole('alert').waitFor()
    assert.doesNotMatch(await progress.innerText(),/模拟目标1/)
    assert.ok(await stop.isEnabled())
    // 恢复后的旧响应晚于新阶段到达，不能覆盖最新状态或改变停止目标。
    await page.evaluate(()=>{
      window.offline=false
      window.hold=true
      window.dispatchEvent(new Event('focus'))
      window.progress.stage='verify'
      window.dispatchEvent(new Event('focus'))
    })
    const phase=progress.getByRole('status')
    await phase.getByText('核对会话').waitFor()
    await page.evaluate(()=>{
      window.release()
      return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    })
    assert.match(await phase.innerText(),/核对会话/)
    await stop.press('Enter')
    await progress.getByText(/正在停止/).first().waitFor()
    assert.ok(await stop.isDisabled())
    assert.deepEqual(await page.evaluate(()=>window.stops),['scheduled-id'])
    await page.evaluate(()=>{window.progress.state='stopped'})
    await progress.getByText(/已停止/).first().waitFor()
    assert.equal(await stop.count(),0)
    const idlePolls=await page.evaluate(()=>window.polls)
    await page.clock.runFor(1600)
    assert.equal(await page.evaluate(()=>window.polls),idlePolls,'已结束的批次应降低查询频率')
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(6000)
    assert.equal(await page.evaluate(()=>window.polls),idlePolls,'隐藏页面不继续轮询')
    await page.evaluate(()=>{
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.waitForFunction(count=>window.polls>count,idlePolls)

    await page.getByRole('link',{name:'推送中心',exact:true}).click()
    await page.getByLabel('推送模板').selectOption('video/video-day')
    await page.getByLabel('报告日期',{exact:true}).fill(date)
    const dialog=page.getByRole('dialog')
    async function submit() {
      await button('钉钉推送').click()
      for(const n of [1,2])await page.getByRole('checkbox',{name:new RegExp('模拟目标'+n)}).check()
      await button('核对推送').click()
      assert.match(await dialog.innerText(),/模拟目标1/)
      const polls=await page.evaluate(()=>window.polls)
      await button('确认发送 2 条').click()
      await page.waitForFunction(count=>window.polls>count&&window.batchId&&window.batchId!==window.progress.id,polls)
      assert.equal(await progress.count(),0,'手动确认框不应沿用上一批次')
      assert.doesNotMatch(await dialog.innerText(),/模拟目标/)
    }
    await submit()
    await page.evaluate(()=>Object.assign(window.progress,{id:window.batchId,source:'manual',state:'running',
      stage:'submit',current:2,total:2,submitted:1,elapsedMs:6200,stageMs:150,timings:{search:1300,submit:450}}))
    await progress.getByRole('status').getByText(/确认发送结果/).waitFor()
    await page.setViewportSize({width:320,height:520})
    await page.emulateMedia({colorScheme:'dark'})
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.keyboard.press('Escape')
    assert.ok(await dialog.isVisible())
    await page.keyboard.press('Tab')
    assert.ok(await stop.evaluate(el=>document.activeElement===el&&el.matches(':focus-visible')&&
      el.offsetWidth>=24&&el.offsetHeight>=24))
    await page.keyboard.press('Space')
    await progress.getByText(/正在停止/).first().waitFor()
    assert.match(await progress.innerText(),/核验.*只停止后续/)
    assert.deepEqual(await page.evaluate(()=>window.stops),['scheduled-id',await page.evaluate(()=>window.batchId)])
    await page.evaluate(()=>{
      window.progress.state='uncertain'
      window.finish({submitted:1,error:'结果待核实。'})
    })
    await button('完成').waitFor()
    await progress.getByText(/待核实/).first().waitFor()
    assert.match(await progress.innerText(),/已提交 1 \/ 2 条/)
    assert.match(await dialog.innerText(),/第 2 条\s*待核实/)
    assert.doesNotMatch(await dialog.innerText(),/模拟目标|测试部门|\u00b7/)
    assert.equal(await stop.count(),0)
    await button('完成').click()
    assert.ok(await button('钉钉推送').evaluate(el=>document.activeElement===el))
    await progress.getByText(/待核实/).first().waitFor()
    assert.match(await progress.innerText(),/钉钉核对/)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await submit()
    await page.evaluate(()=>{
      Object.assign(window.progress,{id:window.batchId,state:'stopped',stage:'restore'})
      window.finish({submitted:1,error:'本次已停止。',stopped:true})
    })
    await button('完成').waitFor()
    await phase.getByText(/已停止/).waitFor()
    assert.match(await dialog.innerText(),/第 2 条\s*未发送/)
    assert.doesNotMatch(await dialog.innerText(),/待核实|模拟目标/)
    await button('完成').click()
    await submit()
    await page.evaluate(()=>{
      Object.assign(window.progress,{id:window.batchId,state:'running',stage:'restore',submitted:1})
      window.dispatchEvent(new Event('focus'))
    })
    await phase.getByText('还原窗口').waitFor()
    assert.equal(await stop.count(),0,'部分提交后还原窗口也不能再停止')
    await page.evaluate(()=>{
      window.progress.state='failed'
      window.finish({submitted:1,blocked:true})
    })
    await button('完成').waitFor()
    await phase.getByText(/推送失败/).waitFor()
    assert.match(await dialog.innerText(),/第 1 条\s*已提交/)
    assert.match(await dialog.innerText(),/第 2 条\s*未发送/)
    assert.doesNotMatch(await dialog.innerText(),/待核实|模拟目标/)
    await button('完成').click()
    await page.evaluate(()=>{
      Object.assign(window.progress,{id:'last',source:'scheduled',state:'running',stage:'restore',submitted:2})
      window.dispatchEvent(new Event('focus'))
    })
    await phase.getByText('还原窗口').waitFor()
    assert.equal(await stop.count(),0,'全部提交后只需等待恢复窗口')
    assert.deepEqual(errors,[])
  } finally {await page.close()}
}
