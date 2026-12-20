import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { periodRange } from '../src/center/common.ts'
import { videoBatch } from './video-fixture.ts'
import { mockSite } from './shop-sites.mjs'

// 独立网页只读导入的合成归档。核对窄屏和长图实际使用的 HTML，不能用省略的素材编号标识同名视频。
export async function checkVideoReports(page,link,click) {
  const date='2026-05-31'
  const preview=page.frameLocator('iframe[title="推送预览"]')
  for (const [period,name] of [['day','日报'],['week','周报'],['month','月报']]) {
    await link('视频组')
    await page.getByLabel('视频组日期').fill(date)
    await click(name)
    const range=periodRange(date,period)
    const batch=videoBatch(range)
    batch.accounts[0].materials[0].title='夏日轻盈凉鞋\u00b7通勤穿搭 竖版 01'
    batch.accounts[0].materials[1].title='帆布鞋开箱 '+('无空格长标题'.repeat(14))
    batch.accounts[1].materials[0].spendFen=123456789
    batch.accounts[2].materials=[]
    const importer=page.locator('.video-workspace input[type=file]')
    await importer.setInputFiles({name:'示例素材.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(batch))})
    const tables=page.locator('.video-summary')
    await tables.waitFor()
    assert.deepEqual(await tables.locator('h2').allTextContents(),batch.accounts.map(a=>a.name))
    assert.equal(await tables.getByRole('table').count(),3)
    assert.equal(await tables.getByRole('table',{name:batch.accounts[3].name+' 视频素材消耗排名'}).count(),1)
    assert.equal(await tables.locator('[data-material]').count(),15)
    assert.ok((await tables.innerText()).includes('本期无消耗'))
    assert.doesNotMatch(await tables.innerText(),/\u00b7/)
    if (period==='day') {
      for (const width of [1160,820,440,390,320]) {
        await page.setViewportSize({width,height:760})
        await page.emulateMedia({colorScheme:width===820||width===390?'dark':'light',reducedMotion:'reduce'})
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        assert.ok(await page.locator('.topbar nav').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'导航溢出 '+width)
        assert.ok(await tables.locator('td,th,small').evaluateAll(nodes=>nodes.every(e=>e.scrollWidth<=e.clientWidth+1)))
        await page.screenshot({path:'dist/check/video-'+width+'.png',fullPage:true})
      }
      await page.setViewportSize({width:1160,height:808})
      await page.emulateMedia({colorScheme:'light'})
    }
    await click('预览'+name)
    await preview.locator('#video-page').waitFor()
    assert.equal(await page.locator('#message-template').inputValue(),'video/video-'+period)
    assert.equal(await preview.locator('h1').innerText(),'视频组'+name)
    assert.ok((await preview.locator('body').innerText()).includes('1,234,567.89'))
    await click('复制文本')
    const copy=await page.evaluate(()=>window.copied)
    assert.match(copy,/夏日轻盈凉鞋 通勤穿搭/)
    assert.match(copy,/9876543210000000000/)
    assert.doesNotMatch(copy,/\u00b7|抖店|罗盘|直播间/)
    const [file]=await Promise.all([page.waitForEvent('download'),click('导出 HTML')])
    assert.equal(file.suggestedFilename(),'视频组'+name+'_'+range.start+'.html')
    const html=await readFile(await file.path(),'utf8')
    assert.equal(html,await page.locator('iframe').getAttribute('srcdoc'))
    if (period==='day') {
      const standalone=await page.context().browser().newPage()
      await standalone.setContent(html)
      for (const width of [320,390,440,666]) {
        await standalone.setViewportSize({width,height:650})
        assert.ok(await standalone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        assert.ok(await standalone.locator('tbody td:last-child').evaluateAll(nodes=>nodes.every(el=>
          el.scrollWidth<=el.clientWidth+1 && el.offsetHeight>=el.scrollHeight)))
        if (width===440) await standalone.screenshot({path:'dist/check/video-article.png',fullPage:true})
      }
      await standalone.close()
    }
  }
}

// 通过桌面产品的真实采集按钮调用 IPC，隔离会话中只响应预先生成的测试页面和接口。
export async function mockDesktopVideo(runtime,stores) {
  const responses=[]
  for (const [index,store] of stores.entries()) {
    const fixture=mockSite(store,index,{video:{queries:[],stores,identityDelay:index===0?2600:0}})
    const id=String(701+index)
    const routes={}
    for(const path of ['/ffa/mshop/homepage/index','/home','/dataV3/roi2-material-analysis','/ad/api/v1/account/user/info',
      '/ad/api/data/v1/common/statQuery']) {
      const origin=path.startsWith('/ffa')?'https://fxg.jinritemai.com':'https://qianchuan.jinritemai.com'
      const response=await fixture(new Request(origin+path+'?aavid='+id,path.endsWith('statQuery')?{method:'POST',body:'{}'}:{}))
      assert.ok(response.ok)
      routes[path+(path.startsWith('/ffa')?'':id)]={type:response.headers.get('Content-Type'),body:await response.text()}
    }
    responses.push({dir:store.dir,routes})
  }
  await runtime.evaluate(({session},responses)=>{
    if (process.env.PUSHCENTER_TEST_OFFLINE!=='1') throw new Error('需要隔离环境')
    for (const {dir,routes} of responses) {
      const protocol=session.fromPath(dir).protocol
      protocol.unhandle('https')
      protocol.handle('https',request=>{
        const url=new URL(request.url)
        const entry=url.pathname.startsWith('/ffa')?routes[url.pathname]:
          responses.find(r=>r.routes[url.pathname+url.searchParams.get('aavid')])?.routes[url.pathname+url.searchParams.get('aavid')]
        return entry?new Response(entry.body,{headers:{'Content-Type':entry.type}}):new Response(null,{status:404})
      })
    }
  },responses)
}
