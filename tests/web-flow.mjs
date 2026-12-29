import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { renderWebPicture } from '../web/picture.ts'
import { checkCopyGuards, checkPreviewCopy } from './preview-copy.mjs'
import { videoBatch } from './video-fixture.ts'

async function checkDouyinGoals(page,date) {
  const month=date.slice(0,7)
  const previous=addDays(month+'-01',-1).slice(0,7)
  const open=page.getByRole('button',{name:'设置月目标',exact:true})
  const dialog=page.locator('dialog.dy-goals')
  const selected=dialog.getByLabel('目标月份')
  const gsv=dialog.locator('input[name="gsv"]')
  const roi=dialog.getByLabel('综合营销 ROI 目标')
  const save=dialog.getByRole('button',{name:'保存目标',exact:true})
  await open.click()
  assert.equal(await selected.inputValue(),month)
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await gsv.fill('200000.29')
  await roi.fill('4.125')
  assert.ok(await roi.evaluate(el=>el.validity.stepMismatch))
  await roi.fill('4.15')
  await save.click()
  await dialog.waitFor({state:'hidden'})
  await open.click()
  await selected.fill(previous)
  assert.equal(await gsv.inputValue(),'')
  assert.equal(await roi.inputValue(),'')
  await gsv.fill('150000')
  await roi.fill('3.25')
  await save.click()
  await dialog.waitFor({state:'hidden'})
  await page.reload()
  await open.click()
  assert.deepEqual([await selected.inputValue(),await gsv.inputValue(),await roi.inputValue()],[month,'200000.29','4.15'])
  await selected.fill(previous)
  assert.deepEqual([await gsv.inputValue(),await roi.inputValue()],['150000','3.25'])
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(await page.evaluate(()=>window.desktopRuntime.modules.operations.listGoals()),[
    {month,gsv:200000.29,roi:4.15},{month:previous,gsv:150000,roi:3.25},
  ])
}

async function checkManualCollection(page,day,ranges) {
  const nav=page.getByRole('navigation',{name:'主导航'})
  const link=name=>nav.getByRole('link',{name,exact:true})
  const manual=page.locator('.manual-page')
  const field=name=>manual.getByLabel(name,{exact:true})
  const button=name=>manual.getByRole('button',{name,exact:true})
  const start=button('开始采集')
  const before=ranges.length
  const archive=async date=>{
    await page.waitForFunction(async date=>(await window.desktopRuntime.modules.operations.list()).batches
      .some(batch=>batch.start===date && batch.end===date && batch.shops.length===3),date,{polling:200})
    await start.and(page.locator(':enabled')).waitFor()
  }
  await link('推送中心').click()
  const template=await page.getByLabel('推送模板').inputValue()
  const reportDate=await page.locator('#message-date').inputValue()
  await link('手动采集').click()
  await field('采集内容').selectOption('shop')
  await field('采集日期').fill(day)
  assert.ok(await start.isDisabled(),'不能采集未结束的抖店业务日')
  await field('采集日期').fill('2024-02-28')
  await start.press('Enter')
  await archive('2024-02-28')
  await field('采集内容').selectOption('douyin')
  await button('日期范围').click()
  await field('开始日期').fill('2024-02-29')
  await field('结束日期').fill('2024-02-28')
  assert.ok(await start.isDisabled(),'起止日期倒置')
  await field('结束日期').fill('2024-03-31')
  assert.ok(await start.isDisabled(),'含首尾共 32 天')
  await field('结束日期').fill('2024-03-30')
  assert.ok(await start.isEnabled(),'含首尾共 31 天')
  await button('上个月').click()
  await button('2024-02-29').click()
  assert.ok(await start.isDisabled(),'日历还缺结束日期')
  await button('下个月').click()
  await button('2024-03-01').click()
  await link('推送中心').click()
  assert.equal(await page.getByLabel('推送模板').inputValue(),template)
  assert.equal(await page.locator('#message-date').inputValue(),reportDate)
  await link('手动采集').click()
  assert.equal(await field('采集内容').inputValue(),'douyin')
  assert.equal(await field('开始日期').inputValue(),'2024-02-29')
  assert.equal(await field('结束日期').inputValue(),'2024-03-01')
  await page.screenshot({path:'dist/check/manual-range.png',fullPage:true})
  await start.click()
  await archive('2024-03-01')
  await archive('2024-02-29')
  await button('2024-03-01 已归档').waitFor()
  assert.deepEqual(ranges.slice(before),[
    ['2024-02-28','2024-02-28'],['2024-02-29','2024-02-29'],['2024-03-01','2024-03-01'],
  ],'手动采集逐日归档，不扩展到整周或整月')
  assert.doesNotMatch(await manual.innerText(),/\u00b7/)
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
  for (const width of [320,440]) {
    await page.setViewportSize({width,height:740})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.ok(await manual.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await page.screenshot({path:'dist/check/manual-dark.png',fullPage:true})
  await button('单日').click()
  await button('预览日报').click()
  assert.equal(await page.getByLabel('推送模板').inputValue(),'douyin-daily/douyin-day')
  assert.equal(await page.locator('#message-date').inputValue(),'2024-02-29')
  await page.getByLabel('推送模板').selectOption('pdd/pdd-day')
  await page.getByRole('link',{name:'自选日期采集'}).click()
  assert.equal(await field('采集内容').inputValue(),'pdd')
  await field('采集内容').selectOption('studio')
  await field('采集日期').fill(day)
  assert.ok(await start.isEnabled(),'主播可以采集今天的小时明细')
  const yesterday=addDays(day,-1)
  await button('昨天').click()
  await start.click()
  await manual.getByText(/三店采集完成/).waitFor()
  assert.deepEqual(ranges.at(-1),[yesterday,yesterday],'手动采集主播按自然日截止')
}

// 用真实的本机 Web 入口和临时 SQLite，只替换钉钉、千川及罗盘三个外部数据源。
export async function checkLocalWeb(browser, book, batch) {
  const dir = await mkdtemp(join(tmpdir(),'pc-web-'))
  const day=todayShanghai()
  const date = addDays(day,-1)
  const clock = time=>Date.parse(day+'T'+time+':00+08:00')
  let now=clock('09:55')
  const ranges=[]
  book.getWorksheet('排班').getCell('B1').value = date
  const bytes = await book.xlsx.writeBuffer()
  const downloads = Promise.withResolvers()
  const collection = Promise.withResolvers()
  const verification = Promise.withResolvers()
  let verifying = false
  const calls = []
  const videoRequests=[]
  const automations=[]
  const deliveries = []
  const group={name:'直播测试群',organization:'测试公司',members:12,confidential:false}
  let ocrLines=[]
  const groupPictures=[]
  let draftInChat=true
  const captures = []
  const first = Promise.withResolvers()
  let stopAt = 0
  const unexpected = async () => { throw new Error('不应调用本机组件') }
  const service = await createLocalService({
    onAutomation:kind=>automations.push(kind),
    renderDaily, appDir:dir, appData:dir, temp:dir, scheduleDir:dir, native:'', openFolder:unexpected,
    capture:async (html,layout)=>{
      if (layout) return renderWebPicture(html,layout)
      captures.push(html)
      return Buffer.from('example')
    },
    adapters:{
      now:()=>now,
      recognize:async (_exe,bytes)=>{
        assert.equal(Buffer.from(bytes).subarray(1,4).toString(),'PNG')
        return ocrLines
      },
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
      video:async range=>{
        videoRequests.push(range)
        return {...videoBatch(range),collectedAt:new Date().toISOString()}
      },
      shop:async (range,signal,progress) => {
        calls.push('shop')
        ranges.push([range.start,range.end])
        await collection.promise
        if (verifying) {
          progress('鞋类旗舰店 等待人工验证，请在内置浏览器完成滑块，窗口会保留',2,['示例鞋类旗舰店'])
          await verification.promise
        }
        signal.throwIfAborted()
        return { ...range, source:batch.source, collectedAt:new Date().toISOString(), shops:batch.shops }
      },
    },
  })
  const exported=[]
  service.actions.set('center:save-pictures',async input=>{
    const folder=await mkdtemp(join(dir,'export-'))
    const names=await service.exportPictures(folder,input)
    const bytes=await readFile(join(folder,names[0]))
    exported.push(bytes)
    return names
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
    assert.equal(await page.getByLabel('推送模板').inputValue(),'host-performance/daily')
    const nav=page.getByRole('navigation',{name:'主导航'})
    const tasks=nav.getByRole('link',{name:'定时任务',exact:true})
    assert.equal(await tasks.count(),1,'本机 Web 应提供独立的定时任务入口')
    assert.equal(await button('定时设置').count(),0,'首页只保留手动推送')
    await button('启动采集').click()
    await page.locator('#collect-info').getByText('正在下载排班表').waitFor()
    await page.reload()
    await button('停止千川采集').waitFor()
    assert.ok(await button('停止千川采集').isDisabled())
    assert.equal(await button('停止抖店采集').count(),0)
    assert.deepEqual(calls,['sync'])
    downloads.resolve()
    await page.waitForFunction(() => document.querySelectorAll('.collect-actions button:enabled').length === 1)
    assert.deepEqual(calls,['sync','host'])
    collection.resolve()
    const frame = page.frameLocator('iframe[title="推送预览"]')
    await frame.locator('.pc-people').first().waitFor()
    assert.equal(await frame.locator('.op-store').count(),0)
    assert.match(await frame.locator('.pc-people').first().textContent(),/小林/)
    assert.equal(await page.evaluate(() => innerWidth),440)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      '可见滚动条不应挤出横向滚动')
    await button('钉钉推送').click()
    await button('新增联系人').click()
    const png=await page.locator('.target-drop').screenshot()
    const screenshot=()=>page.getByLabel('选择资料截图').setInputFiles({name:'资料.png',mimeType:'image/png',buffer:png})
    ocrLines=['昵称：测试昵称','真实姓名：测试姓名','职务：测试岗位']
    await page.getByLabel('钉钉昵称').fill('旧昵称')
    await page.getByLabel('完整部门',{exact:true}).fill('旧公司')
    await screenshot()
    await page.getByText(/已填入钉钉昵称/).waitFor()
    assert.equal(await page.getByLabel('钉钉昵称').inputValue(),'测试昵称')
    assert.equal(await page.getByLabel('完整部门',{exact:true}).inputValue(),'')
    await button('保存为常用联系人').click()
    const recipient = name=>page.getByRole('checkbox',{name:new RegExp(name)})
    await recipient('测试昵称').waitFor()
    assert.equal(await recipient('测试昵称').isChecked(),true)
    assert.ok(await button('核对推送').isDisabled())
    await button('补充部门').click()
    await page.getByLabel('完整部门',{exact:true}).fill('测试公司-管理组')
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
    await page.getByText('2 位联系人',{exact:true}).waitFor()
    await button('核对推送').click()
    assert.deepEqual(deliveries,[])
    await button('返回修改').click()
    await button('核对推送').click()
    await button('确认发送 2 条').click()
    await page.getByText(/正在提交/).waitFor()
    await page.getByRole('region',{name:'钉钉推送进度'}).getByText(/手动推送.*第 1/).waitFor()
    const activeBatch=await page.evaluate(()=>window.desktopRuntime.dingTalkStatus())
    assert.deepEqual([activeBatch.state,activeBatch.total,activeBatch.submitted],['running',2,0])
    assert.equal(await page.evaluate(()=>window.desktopRuntime.stopDingTalk('stale')),false)
    await assert.rejects(service.actions.get('center:send-dingtalk')(null),/钉钉/)
    await assert.rejects(service.actions.get('center:prepare-dingtalk')(null),/钉钉/)
    first.resolve()
    await page.getByText('已提交 2 条消息').waitFor()
    assert.equal(captures.length,1)
    assert.deepEqual(deliveries,['测试昵称','小林'].map(n=>['send-picture',n,'直播间-日报.png']))
    await button('完成').click()
    const template=page.getByLabel('推送模板')
    await template.selectOption('operations/shop-day')
    await button('启动采集').click()
    await frame.locator('.op-store').first().waitFor()
    assert.equal(await frame.locator('.op-store').count(),3)
    assert.equal(await frame.locator('.pc-people').count(),0)
    assert.deepEqual(calls,['sync','host','shop'])
    await nav.getByRole('link',{name:'抖音每日数据'}).click()
    assert.equal(await page.getByLabel('抖音数据日期').inputValue(),date)
    await checkDouyinGoals(page,date)
    await page.getByText('查看十组原始指标').click()
    await button('合作短视频').click()
    await page.getByRole('heading',{name:/合作短视频.*本期全部指标/}).waitFor()
    assert.equal(await page.locator('.daily-indicators tbody tr').count(),58)
    await page.setViewportSize({width:1440,height:960})
    await button('预览日报').click()
    await frame.locator('#douyin-page').waitFor()
    assert.equal(await button('手机').count(),0)
    assert.equal(await button('适合宽度').getAttribute('aria-pressed'),'true')
    for(const view of ['适合宽度','原始大小']) {
      await button(view).click()
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/api/center/save-pictures'),{timeout:20000}),
        button('导出图片').click(),
      ])
      const result=await response.json()
      assert.equal(response.status(),200,view+' '+result.error)
      await page.waitForFunction(()=>!document.querySelector('.center-actions button')?.disabled)
      assert.match(await page.locator('.center-options small[role=status]').innerText(),/已导出 抖音数据-日报.png/)
      await checkPreviewCopy(page,exported.at(-1))
    }
    assert.deepEqual(exported.map(file=>file.readUInt32BE(16)),[3740,3740])
    assert.deepEqual(exported[0],exported[1],'适宽缩放不改变导出原图')
    await checkCopyGuards(page)
    await nav.getByRole('link',{name:'运营汇总'}).click()
    await page.getByRole('heading',{name:'运营汇总'}).waitFor()
    await button('预览日报').click()
    await frame.locator('.op-store').first().waitFor()
    assert.deepEqual(calls,['sync','host','shop'],'查看两份数据不再次请求罗盘')
    await button('钉钉推送').click()
    await recipient('小林').check()
    await recipient('测试昵称').check()
    stopAt=3
    await button('核对推送').click()
    await button('确认发送 2 条').click()
    await page.getByText(/单聊身份不符/).waitFor()
    assert.deepEqual(deliveries.slice(2),[['send-picture','小林','抖店-日报.png']])
    await button('完成').click()
    await button('钉钉推送').click()
    await recipient('小林').check()
    await recipient('测试昵称').check()
    await page.getByRole('radio',{name:'HTML 文件'}).check()
    await button('逐条复制').click()
    await button('已手动发送，继续下一条').click()
    await button('结束复制').click()
    assert.deepEqual(deliveries.slice(3),['小林','测试昵称'].map(n=>['contact',n,'抖店运营日报_'+date+'.html']))
    await page.route('**/api/center/send-dingtalk',route=>route.abort(),{times:1})
    await button('钉钉推送').click()
    await recipient('小林').check()
    await button('核对推送').click()
    await button('确认发送 1 条').click()
    await page.getByText(/请先在钉钉核对/).waitFor()
    assert.equal(await page.getByText('待核实',{exact:true}).count(),1)
    assert.equal(await page.getByText('未发送',{exact:true}).count(),0)
    await button('完成').click()
    await page.setViewportSize({width:320,height:680})
    await template.selectOption('host-performance/daily')
    await button('钉钉推送').click()
    await recipient('小林').waitFor()
    assert.ok(await page.getByRole('dialog',{name:'钉钉推送'}).evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await button('新增群聊').click()
    ocrLines=['群名称：直播测试群','所属企业：测试公司','群人数：12人','群类型：普通内部群']
    await page.locator('.recipient-editor').evaluate((el,base64)=>{
      const files=new DataTransfer()
      files.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'截图.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:files,bubbles:true,cancelable:true}))
    },png.toString('base64'))
    await page.getByText(/已填入群名称/).waitFor()
    assert.equal(await page.getByLabel('群名称',{exact:true}).inputValue(),group.name)
    assert.equal(await page.getByLabel('群人数',{exact:true}).inputValue(),'12')
    assert.equal(await page.getByLabel('群类型',{exact:true}).inputValue(),'false')
    assert.ok(await page.locator('.recipient-editor').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.screenshot({path:'dist/check/ocr-small.png'})
    await button('核验并保存群聊').click()
    await recipient(group.name).waitFor()
    assert.equal(await recipient(group.name).isChecked(),true)
    await button('核对推送').click()
    const confirmation=page.getByRole('dialog',{name:'核对推送'})
    await confirmation.getByText(/12 人/).waitFor()
    assert.ok(await confirmation.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.keyboard.press('Escape')
    await confirmation.waitFor({state:'hidden'})
    assert.deepEqual(groupPictures,[])
    const sendGroup=async()=>{
      await button('钉钉推送').click()
      await recipient(group.name).check()
      assert.equal(await button('定位并复制附件').count(),0)
      await button('核对推送').click()
      await button('确认发送 1 条').click()
    }
    await sendGroup()
    await page.getByText(/有草稿/).waitFor()
    await button('完成').click()
    assert.deepEqual(groupPictures,[])
    draftInChat=false
    await sendGroup()
    await page.getByText('已提交 1 条消息',{exact:true}).waitFor()
    await button('完成').click()
    await sendGroup()
    await page.getByText(/已拦截重复提交/).waitFor()
    await button('完成').click()
    assert.deepEqual(groupPictures,['直播间-日报.png'])
    assert.deepEqual(service.daily.view(),[])
    // 页面上选择其他模板和日期，不应影响独立运行的昨天日报。
    await button('前一天').click()
    const manualDate=await page.locator('#message-date').inputValue()
    await nav.getByRole('link',{name:'抖音每日数据'}).click()
    await page.getByRole('heading',{name:'当前周期暂无数据'}).waitFor()
    const countBefore=calls.filter(c=>c==='shop').length
    await button('采集三店').click()
    await page.locator('.douyin-summary').waitFor()
    assert.deepEqual(ranges.at(-1),[manualDate,manualDate])
    await nav.getByRole('link',{name:'运营汇总'}).click()
    await page.getByRole('heading',{name:'运营汇总'}).waitFor()
    assert.equal(await page.getByLabel('运营日期',{exact:true}).inputValue(),manualDate)
    assert.equal(await page.locator('.ops-shop').count(),3)
    assert.equal(calls.filter(c=>c==='shop').length,countBefore+1)
    await nav.getByRole('link',{name:'推送中心',exact:true}).click()
    await tasks.click()
    const card=page.getByRole('main',{name:'定时任务'})
    await card.getByText('还没有定时任务',{exact:true}).waitFor()
    assert.deepEqual(await nav.locator('[aria-current="page"]').allTextContents(),['定时任务'])
    assert.equal(await page.title(),'PushCenter 定时任务')
    assert.equal(await page.getByLabel('推送模板').count(),0)
    assert.ok(await nav.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.goBack()
    assert.equal(await page.getByLabel('推送模板').inputValue(),'host-performance/daily')
    assert.equal(await page.locator('#message-date').inputValue(),manualDate)
    await page.goForward()
    const create=async(name,kind,target)=>{
      await button('新建任务').click()
      const panel=page.getByRole('dialog',{name:'新建定时任务'})
      assert.equal(await panel.getByLabel('发送时间').inputValue(),'10:05')
      assert.ok(!await panel.getByLabel('启用定时推送').isChecked())
      await panel.getByLabel('任务名称').fill(name)
      await panel.getByLabel('推送内容').selectOption(kind)
      await panel.getByLabel('启用定时推送').check()
      assert.ok(await button('保存任务').isDisabled())
      await recipient(target).check()
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await button('保存任务').click()
      await panel.waitFor({state:'hidden'})
      await card.getByRole('heading',{name}).waitFor()
    }
    await create('主播早报','studio','小林')
    await create('运营早报','shop',group.name)
    assert.equal(service.daily.view().length,2)
    await page.reload()
    const row=name=>page.locator('.task-row').filter({hasText:name})
    await row('主播早报').getByText('已启用',{exact:true}).waitFor()
    assert.equal(await page.locator('.task-row').count(),2)
    await row('主播早报').locator('summary').click()
    assert.match(await row('主播早报').innerText(),/10:00 开始采集/)
    assert.match(await row('主播早报').innerText(),/小林/)
    assert.doesNotMatch(await row('主播早报').innerText(),/测试昵称|直播测试群/)
    assert.match(await row('运营早报').innerText(),/直播测试群/)
    assert.ok((await card.innerText()).includes(date))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await page.screenshot({path:'dist/check/tasks-mobile.png',fullPage:true})
    await page.getByLabel('搜索任务').fill('小林')
    assert.equal(await page.locator('.task-row').count(),1)
    await button('编辑').click()
    await page.getByLabel('任务名称').fill('主播分发')
    await button('保存任务').click()
    await row('主播分发').waitFor()
    await row('主播分发').getByRole('button',{name:'暂停'}).click()
    await button('已暂停').click()
    await row('主播分发').getByRole('button',{name:'启用'}).click()
    await page.getByText('没有匹配的任务').waitFor()
    await button('清除筛选').click()
    await row('主播分发').getByRole('button',{name:'编辑'}).click()
    await page.getByRole('dialog',{name:'编辑定时任务'}).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.activeElement?.textContent==='编辑')
    await create('待删除','studio','测试昵称')
    await row('待删除').getByRole('button',{name:'删除'}).click()
    await button('取消').click()
    assert.equal(service.daily.view().length,3)
    await row('待删除').getByRole('button',{name:'删除'}).click()
    await button('确认删除').click()
    await row('待删除').waitFor({state:'detached'})
    assert.equal(service.daily.view().length,2)
    // 页面空闲时从服务端发起任务，无需手动刷新也能看到等待验证和完成状态。
    await nav.getByRole('link',{name:'推送中心',exact:true}).click()
    await page.getByLabel('推送模板').selectOption('operations/shop-day')
    verifying=true
    await service.actions.get('operations:collect')({date,period:'day'})
    const info=page.locator('#collect-info')
    await info.getByText(/抖店 2\/3.*鞋类旗舰店.*等待人工验证/).waitFor()
    assert.ok(await button('停止抖店采集').isEnabled())
    assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await nav.getByRole('link',{name:'抖音每日数据'}).click()
    assert.ok(await button('停止采集').isEnabled())
    await nav.getByRole('link',{name:'推送中心'}).click()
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
    now=clock('10:00')
    await service.daily.tick()
    assert.deepEqual(calls.slice().sort(),['host','sync'],'复用刚刚完成的三店日采集')
    assert.deepEqual(ranges,[[date,date]])
    for(const {last} of service.daily.view())assert.equal(last.phase,'ready',last.message)
    assert.equal(captures.length,2)
    assert.ok(captures.some(html=>html.includes('主播业绩日报')))
    assert.ok(captures.some(html=>html.includes('抖店运营日报')))
    for(const html of captures){
      assert.ok(html.includes(date))
      assert.ok(!html.includes('999,999'))
      assert.ok(html.includes('data:image/jpeg;base64,'))
    }
    assert.deepEqual(deliveries,[])
    now=clock('10:05')
    await Promise.all([service.daily.tick(),service.daily.tick()])
    assert.equal(captures.length,2)
    for(const {last} of service.daily.view())assert.equal(last.phase,'submitted',last.message)
    assert.deepEqual(deliveries,[['send-picture','小林','直播间-日报.png']])
    assert.deepEqual(groupPictures,['直播间-日报.png','抖店-日报.png'])
    page=await browser.newPage({viewport:{width:1440,height:900}})
    page.setDefaultTimeout(7000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(server.resolvedUrls.local[0]+'#/schedule')
    const schedule=page.getByRole('main',{name:'定时任务'})
    await schedule.locator('.task-details .submitted').nth(1).waitFor()
    await page.screenshot({path:'dist/check/tasks.png'})
    await row('运营早报').getByRole('button',{name:'暂停'}).click()
    await row('运营早报').getByText('已暂停',{exact:true}).waitFor()
    const mainNav=page.getByRole('navigation',{name:'主导航'})
    const count=calls.length
    await mainNav.getByRole('link',{name:'推送中心'}).click()
    await page.getByLabel('推送模板').selectOption('video/video-day')
    assert.match(await page.locator('#collect-info').innerText(),/按千川账户.*推商品卡.*推直播间.*TOP5/)
    await button('启动采集').click()
    const video=page.frameLocator('iframe[title="推送预览"]').locator('#video-page')
    await video.waitFor()
    assert.equal(await video.locator('[data-goal="product"] [data-material]').count(),20)
    assert.equal(await video.locator('[data-goal="live"] [data-material]').count(),20)
    assert.deepEqual(videoRequests,[{start:date,end:date}])
    for (const width of [320,390,420,441,520,601,660,740,980,1200]) {
      await page.setViewportSize({width,height:780})
      assert.ok(await mainNav.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'本机网页导航溢出 '+width)
    }
    await page.setViewportSize({width:1440,height:900})
    await button('钉钉推送').click()
    await recipient('小林').check()
    await button('核对推送').click()
    await button('确认发送 1 条').click()
    await page.getByText('已提交 1 条消息',{exact:true}).waitFor()
    await button('完成').click()
    assert.deepEqual(deliveries.at(-1),['send-picture','小林','视频组-日报.png'])
    await mainNav.getByRole('link',{name:'视频组'}).click()
    await page.reload()
    await page.locator('.video-summary').waitFor()
    assert.equal(videoRequests.length,1)
    assert.equal(calls.length,count,'视频素材不可触发罗盘、排班或直播采集')
    await mainNav.getByRole('link',{name:'定时任务'}).click()
    await button('新建任务').click()
    const editor=page.getByRole('dialog',{name:'新建定时任务'})
    await editor.getByLabel('任务名称').fill('素材汇总')
    await editor.getByLabel('推送内容').selectOption('video')
    await editor.getByLabel('报告周期').selectOption('month')
    await recipient(group.name).check()
    await button('保存任务').click()
    await row('素材汇总').getByText('已暂停',{exact:true}).waitFor()
    assert.match(await row('素材汇总').innerText(),/视频组月报/)
    const tasksBefore=service.daily.view().map(task=>task.settings)
    const sent=[deliveries.length,groupPictures.length]
    const started=automations.length
    await checkManualCollection(page,day,ranges)
    assert.deepEqual(automations.slice(started),['compass','compass','live'],'手动任务只跟随一次，主播不额外同步排班')
    assert.deepEqual([deliveries.length,groupPictures.length],sent,'手动采集不发送报表')
    assert.deepEqual(service.daily.view().map(task=>task.settings),tasksBefore,'手动采集不修改定时任务')
    assert.deepEqual(errors,[])
    console.log('Local Web collection, refresh, contacts, video push and scheduled reports passed')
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
