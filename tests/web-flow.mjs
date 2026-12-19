import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { preview } from 'vite'
import { addDays, todayShanghai } from '../src/center/common.ts'
import { scheduleName } from '../src/modules/host-performance/workbooks.ts'
import { desktopSchedule } from '../electron/main/fresh.ts'
import { createLocalService } from '../electron/main/local-service.ts'
import { StudioGroupBlocked } from '../electron/main/dingtalk.ts'
import { renderDaily } from '../dist/report/daily-preview.js'
import { localWebPlugin } from '../web/plugin.ts'

// 用真实的本机 Web 入口和临时 SQLite，只替换钉钉、千川及罗盘三个外部数据源。
export async function checkLocalWeb(browser, book, batch) {
  const dir = await mkdtemp(join(tmpdir(),'pc-web-'))
  const day=todayShanghai()
  const date = addDays(day,-1)
  const clock = time=>Date.parse(day+'T'+time+':00+08:00')
  let now=clock('08:45')
  const ranges=[]
  book.getWorksheet('排班').getCell('B1').value = date
  const bytes = await book.xlsx.writeBuffer()
  const downloads = Promise.withResolvers()
  const collection = Promise.withResolvers()
  const verification = Promise.withResolvers()
  let verifying = false
  const calls = []
  const deliveries = []
  const group={name:'直播测试群',organization:'测试公司',members:12}
  const groupPictures=[]
  let draftInChat=true
  const captures = []
  const first = Promise.withResolvers()
  let stopAt = 0
  const unexpected = async () => { throw new Error('不应调用本机组件') }
  const service = await createLocalService({
    renderDaily, appDir:dir, appData:dir, temp:dir, scheduleDir:dir, native:'', openFolder:unexpected, capture:async html=>{captures.push(html);return Buffer.from('example')},
    adapters:{
      now:()=>now,
      group:async (_exe,target,file)=>{
        assert.deepEqual(target,group)
        if (file && draftInChat) throw new StudioGroupBlocked('群聊输入框有草稿，未提交。')
        if (file) groupPictures.push(file.filename)
      },
      contact:async (_native,_id,filename,contact,mode)=>{
        deliveries.push([mode,contact.nickname,filename])
        if(deliveries.length===1) await first.promise
        if(stopAt===deliveries.length) throw new Error('单聊身份不符')
      },
      download:async (_native, scheduleDir, report) => {
        calls.push('sync')
        report('正在下载排班表')
        await downloads.promise
        await writeFile(join(scheduleDir,scheduleName),bytes)
        return desktopSchedule(scheduleDir)
      },
      host:{
        settings:async () => ({profile:'Default',hasToken:true}), configure:unexpected, importConnection:unexpected,
        collect:async ({startDate,endDate}, pending, signal, _report, save) => {
          calls.push('host')
          ranges.push([startDate,endDate])
          await collection.promise
          for (const shop of pending) {
            signal.throwIfAborted()
            await save({shop,collectedAt:new Date().toISOString(),data:{startDate,endDate,
              rows:[{date,time:'09:00:00',gmv:100,cost:20},{date,time:'10:00:00',gmv:70,cost:10},{date,time:'11:00:00',gmv:999999,cost:99999}]}})
          }
        },
      },
      shop:async (range,signal,progress) => {
        calls.push('shop')
        ranges.push([range.start,range.end])
        await collection.promise
        if (verifying) {
          progress('鞋类旗舰店 等待人工验证，请在 Chrome 完成滑块，窗口会保留',2,['示例鞋类旗舰店'])
          await verification.promise
        }
        signal.throwIfAborted()
        return { ...range, source:batch.source, collectedAt:new Date().toISOString(), shops:batch.shops }
      },
    },
  })
  const {plugin} = localWebPlugin(service.actions,process.cwd())
  let server, page
  try {
    server = await preview({ plugins:[plugin],preview:{host:'127.0.0.1',port:0,open:false,cors:false} })
    page = await browser.newPage({viewport:{width:440,height:956}})
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror',e => errors.push(e.message))
    const button = name => page.getByRole('button',{name,exact:true})
    await page.goto(server.resolvedUrls.local[0])
    assert.equal(await page.getByLabel('推送模板').inputValue(),'operations/day')
    await button('启动采集').click()
    await page.locator('#collect-info').getByText('正在下载排班表').waitFor()
    await page.reload()
    await button('停止千川采集').waitFor()
    assert.ok(await button('停止千川采集').isDisabled())
    assert.ok(await button('停止抖店采集').isDisabled())
    assert.deepEqual(calls,['sync'])
    downloads.resolve()
    await page.waitForFunction(() => document.querySelectorAll('.collect-actions button:enabled').length === 2)
    assert.deepEqual(calls.slice(1).sort(),['host','shop'])
    collection.resolve()
    const frame = page.frameLocator('iframe[title="推送预览"]')
    await frame.locator('.op-store').first().waitFor()
    assert.equal(await frame.locator('.op-store').count(),3)
    assert.match(await frame.locator('#host-page').textContent(),/小林/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),440)
    await button('钉钉推送').click()
    const person = { '钉钉昵称':'测试昵称', '真实姓名':'测试姓名', '职务':'测试岗位' }
    for (const [key,value] of Object.entries(person)) await page.getByLabel(key,{exact:true}).fill(value)
    await button('保存为常用联系人').click()
    const recipient = name=>page.getByRole('checkbox',{name:new RegExp(name)})
    await recipient('测试昵称').waitFor()
    assert.equal(await recipient('测试昵称').isChecked(),true)
    assert.ok(await button('核对推送').isDisabled())
    await button('补充部门').click()
    await page.getByLabel('完整部门').fill('测试公司-管理组')
    await button('保存为常用联系人').click()
    await button('新增联系人').click()
    for(const [field,value] of Object.entries({'钉钉昵称':'小林','真实姓名':'林测试','职务':'运营经理','完整部门':'测试公司-运营组'})){
      await page.getByLabel(field,{exact:true}).fill(value)
    }
    await button('保存为常用联系人').click()
    await recipient('小林').waitFor()
    await button('取消').click()
    await page.reload()
    await button('钉钉推送').click()
    await recipient('测试昵称').waitFor()
    assert.equal(await recipient('测试昵称').isChecked(),false)
    assert.equal(await recipient('小林').isChecked(),false)
    assert.ok(await button('核对推送').isDisabled())
    await recipient('测试昵称').check()
    await recipient('小林').check()
    await page.getByText('2 位收件人，4 条消息').waitFor()
    await button('核对推送').click()
    assert.deepEqual(deliveries,[])
    await button('返回修改').click()
    await button('核对推送').click()
    await button('确认发送 4 条').click()
    await page.getByText(/正在提交/).waitFor()
    await assert.rejects(service.actions.get('center:send-dingtalk')(null),/钉钉/)
    await assert.rejects(service.actions.get('center:prepare-dingtalk')(null),/钉钉/)
    first.resolve()
    await page.getByText('已提交 4 条消息').waitFor()
    assert.equal(captures.length,2)
    assert.deepEqual(deliveries,['测试昵称','小林'].flatMap(n=>['直播间-日报.png','抖店-日报.png'].map(f=>['send-picture',n,f])))
    await button('完成').click()
    await button('钉钉推送').click()
    await recipient('小林').check()
    await recipient('测试昵称').check()
    await page.getByLabel('直播间-日报.png').uncheck()
    stopAt=5
    await button('核对推送').click()
    await button('确认发送 2 条').click()
    await page.getByText(/单聊身份不符/).waitFor()
    assert.deepEqual(deliveries.slice(4),[['send-picture','测试昵称','抖店-日报.png']])
    await button('完成').click()
    await button('钉钉推送').click()
    await recipient('小林').check()
    await recipient('测试昵称').check()
    await page.getByRole('radio',{name:'HTML 文件'}).check()
    await button('逐条复制').click()
    await button('已手动发送，继续下一条').click()
    await button('结束复制').click()
    assert.deepEqual(deliveries.slice(5),[['contact','测试昵称','日报.html'],['contact','小林','日报.html']])
    await page.route('**/api/center/send-dingtalk',route=>route.abort(),{times:1})
    await button('钉钉推送').click()
    await recipient('小林').check()
    await button('核对推送').click()
    await button('确认发送 2 条').click()
    await page.getByText(/请先在钉钉核对/).waitFor()
    assert.equal(await page.getByText('待核实',{exact:true}).count(),2)
    assert.equal(await page.getByText('未发送',{exact:true}).count(),0)
    await button('完成').click()
    await page.setViewportSize({width:320,height:680})
    await button('钉钉推送').click()
    await recipient('小林').waitFor()
    assert.ok(await page.getByRole('dialog',{name:'钉钉推送'}).evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await button('取消').click()
    await service.actions.get('center:save-studio-group')(group)
    for (const [template,expected] of [['operations/shop-day',['shop']],['host-performance/daily',['sync','host']]]) {
      calls.length = 0
      await page.getByLabel('推送模板').selectOption(template)
      await button('启动采集').click()
      await button('钉钉推送').waitFor()
      assert.deepEqual(calls,expected)
      if (template==='operations/shop-day') assert.equal(await page.getByText(group.name,{exact:true}).count(),0)
    }
    const target=page.getByRole('region',{name:'主播日报群推送'})
    await target.getByText(group.name,{exact:true}).waitFor()
    await target.getByRole('button',{name:'核对群推送'}).click()
    const confirmation=page.getByRole('dialog',{name:'核对群推送'})
    await confirmation.getByText(/12 人/).waitFor()
    assert.ok((await confirmation.innerText()).includes(date))
    assert.ok(await confirmation.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.keyboard.press('Escape')
    await confirmation.waitFor({state:'hidden'})
    assert.deepEqual(groupPictures,[])
    await target.getByRole('button',{name:'核对群推送'}).click()
    await confirmation.getByRole('button',{name:'确认发送 1 张'}).click()
    await target.getByText(/有草稿/).waitFor()
    assert.deepEqual(groupPictures,[])
    draftInChat=false
    await target.getByRole('button',{name:'核对群推送'}).click()
    await confirmation.getByRole('button',{name:'确认发送 1 张'}).click()
    await target.getByText(/已提交/).waitFor()
    assert.deepEqual(groupPictures,['直播间-日报.png'])
    await page.getByLabel('推送模板').selectOption('operations/shop-day')
    await page.getByLabel('推送模板').selectOption('host-performance/daily')
    await target.getByText(/已发起/).waitFor()
    assert.equal(await target.getByRole('button',{name:'核对群推送'}).count(),0)
    assert.equal(service.daily.view().next,null)
    // 页面上选择其他模板和日期，不应影响独立运行的昨天日报。
    await button('定时设置').click()
    const panel=page.getByRole('dialog',{name:'定时任务设置'})
    assert.equal(await panel.getByLabel('发送时间').inputValue(),'08:55')
    await panel.getByLabel('启用定时推送').check()
    assert.equal(await button('保存设置').isDisabled(),true)
    await panel.getByRole('checkbox',{name:/小林/}).check()
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await button('保存设置').click()
    const card=page.getByRole('region',{name:'定时任务'})
    await card.getByText('已启用',{exact:true}).waitFor()
    await page.reload()
    await card.getByText('已启用',{exact:true}).waitFor()
    assert.match(await card.innerText(),/08:55/)
    assert.match(await card.innerText(),/小林/)
    assert.doesNotMatch(await card.innerText(),/测试昵称/)
    assert.ok((await card.innerText()).includes(date))
    await button('定时设置').click()
    await panel.waitFor({state:'visible'})
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    assert.ok(await button('定时设置').evaluate(el=>document.activeElement===el))
    // 页面空闲时从服务端发起任务，无需手动刷新也能看到等待验证和完成状态。
    verifying=true
    await service.actions.get('operations:collect')({date,period:'day'})
    const info=page.locator('#collect-info')
    await info.getByText(/抖店 2\/3.*鞋类旗舰店.*等待人工验证/).waitFor()
    assert.ok(await button('停止抖店采集').isEnabled())
    assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    verification.resolve()
    await info.getByText(/三店数据已更新.*鞋类旗舰店.*验证窗口已保留/).waitFor()
    verifying=false
    await page.close()
    page=undefined
    calls.length=0
    ranges.length=0
    captures.length=0
    deliveries.length=0
    stopAt=0
    now=clock('08:50')
    await service.daily.tick()
    assert.equal(calls[0],'sync')
    assert.deepEqual(calls.slice(1).sort(),['host','shop'])
    assert.deepEqual(ranges,[[date,date],[date,date]])
    assert.equal(service.daily.view().last.phase,'ready',service.daily.view().last.message)
    assert.equal(captures.length,2)
    assert.match(captures[0],/主播业绩日报/)
    assert.match(captures[1],/抖店运营日报/)
    for(const html of captures){
      assert.ok(html.includes(date))
      assert.ok(!html.includes('999,999'))
      assert.ok(html.includes('data:image/jpeg;base64,'))
    }
    assert.deepEqual(deliveries,[])
    now=clock('08:55')
    await Promise.all([service.daily.tick(),service.daily.tick()])
    assert.equal(captures.length,2)
    assert.equal(service.daily.view().last.phase,'submitted',service.daily.view().last.message)
    assert.deepEqual(deliveries,[['send-picture','小林','直播间-日报.png'],['send-picture','小林','抖店-日报.png']])
    page=await browser.newPage({viewport:{width:1440,height:900}})
    await page.goto(server.resolvedUrls.local[0])
    await page.getByRole('region',{name:'定时任务'}).getByText(/已提交 2 张图片/).waitFor({timeout:6000})
    await button('定时设置').click()
    await page.getByLabel('启用定时推送').uncheck()
    await button('保存设置').click()
    await page.getByRole('region',{name:'定时任务'}).getByText('已暂停',{exact:true}).waitFor({timeout:6000})
    assert.deepEqual(errors,[])
    console.log('Local Web collection, refresh, contacts and unattended yesterday-only push passed')
  } finally {
    verification.resolve()
    first.resolve()
    downloads.resolve()
    collection.resolve()
    await page?.close()
    await server?.close()
    await service.close()
    await rm(dir,{recursive:true,force:true,maxRetries:5})
  }
}
