import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import opentype from 'opentype.js'
import { periodRange, titles } from '../src/center/common.ts'
import { pddApi } from '../electron/main/pdd-api.ts'
import { buildPddGoods, buildPddPromotionMetrics } from '../electron/main/pdd-insights.ts'
import { checkPreviewCopy } from './preview-copy.mjs'
import { checkPddHome } from './pdd-home.mjs'

const goodsPage='/sycm/goods_effect?msfrom=mms_sidenav'
const goodsApi='/sydney/api/goodsDataShow/queryGoodsDetailVOListV2ForMMS'
const promotionPage='/mains/promotionOverview?msfrom=mms_sidenav'
const promotionApi='/poseidon/api/report/queryRangeReport'
const goods=[
  ['云杉休闲鞋','1,000.00'],['山野徒步鞋','90.00'],['春雨帆布鞋','50.00'],
  ['晴空运动鞋','35.00'],['白桦凉鞋','20.00'],['第六名样品','5.39'],
].map(([goodsName,payOrdrAmt],i)=>({
  goodsId:String(10001+i),goodsName,payOrdrAmt,goodsUv:100,goodsPv:150,payOrdrGoodsQty:2,
  payOrdrCnt:2,payOrdrUsrCnt:2,goodsVcr:'2.00%',goodsFavCnt:7,ordrVstrRto:'4.00%',payOrdrRto:'50.00%',imprUsrCnt:0,
}))
const sumReport={
  spend:{value:'100.00',unit:'YUAN'},netGmv:{value:'657.00',unit:'YUAN'},
  orderSpendNetRoi:{value:'6.57',unit:'PER_ONE'},netOrderNum:8,gmv:{value:'741.00',unit:'YUAN'},
  orderSpendRoiUnified:{value:'7.41',unit:'PER_ONE'},impression:12345,
}
async function checkDaily(root) {
  for (const [section,labels,values] of [
    ['.pdd-daily',['成交金额','成交订单数','客单价','退款金额','退款单数','退款率'],
      ['1,200.39','12','120.04','60.02','2','5.00%']],
    ['.pdd-promotion',['花费','净交易额','净实际投产比','净成交笔数','实际投产比'],
      ['100.00','657.00','6.57','8','7.41']],
  ]) {
    const cards=root.locator(section+' [data-metric]')
    assert.deepEqual(await cards.evaluateAll(rows=>rows.map(row=>row.dataset.metric)),labels)
    assert.deepEqual(await cards.locator('strong').allTextContents(),values)
  }
  assert.match(await root.innerText(),/商品推广/)
  assert.match(await root.innerText(),/商品\s*TOP\s*5/)
  const rows=root.locator('.pdd-goods tbody tr')
  assert.equal(await rows.count(),5)
  assert.deepEqual(await rows.locator('th').allTextContents(),goods.slice(0,5).map((item,i)=>(i+1)+item.goodsName))
  assert.deepEqual(await rows.locator('td strong').allTextContents(),
    goods.slice(0,5).flatMap(item=>[item.payOrdrAmt,String(item.payOrdrCnt)]))
}

// 只生成一个示例数字，验证主进程读取字体并把测试金额还原成 1,200.39。
function sampleFont() {
  const path=new opentype.Path()
  path.moveTo(0,0)
  path.lineTo(100,400)
  path.lineTo(100,0)
  path.close()
  const glyphs=[
    new opentype.Glyph({name:'.notdef',advanceWidth:500,path}),
    new opentype.Glyph({name:'one',unicode:0xe001,advanceWidth:500,path}),
  ]
  const font=new opentype.Font({familyName:'Test',styleName:'Regular',unitsPerEm:1000,ascender:800,descender:-200,glyphs})
  return Array.from(new Uint8Array(font.toArrayBuffer()))
}

// 只接收本次验收的临时店铺会话，不回退到网络或用户的浏览器。
export async function checkPddCollection(runtime,page,root) {
  const dir=join(root,'shop-sessions','pdd-'+createHash('sha256').update('测试店').digest('hex'))
  const date='2026-05-30'
  const trade='/sycm/stores_data/operation?dateFlag=0'
  const rule='offline-test-rule'
  const fontUrl='https://pfile.pddpic.com/offline.ttf'
  const state=()=>page.evaluate(()=>window.desktopRuntime.browser.state())
  async function until(check) {
    const end=Date.now()+25000
    do {
      if (await check()) return
      await delay(100)
    } while (Date.now()<end)
    const job=await page.evaluate(()=>window.desktopRuntime.modules.pdd.status())
    assert.fail('拼多多模拟任务超时 '+job.state+' '+job.message)
  }
  assert.deepEqual((await state()).pddShops,['测试店'])
  const intercepted=await runtime.evaluate(async({session},{dir,date,trade,api,rule,fontUrl,font,
    goodsPage,goodsApi,goods,promotionPage,promotionApi,sumReport})=>{
    if (process.env.PUSHCENTER_TEST_OFFLINE!=='1' || !process.env.PUSHCENTER_HOME ||
        !dir.startsWith(process.env.PUSHCENTER_HOME+'\\')) throw new Error('需要隔离环境')
    const store=session.fromPath(dir)
    let first=true
    store.resolveHost=async()=>{
      if (first) {
        first=false
        return {endpoints:[{address:'127.0.0.1',family:'ipv4'}]}
      }
      return {endpoints:[{address:'198.18.0.41',family:'ipv4'},{address:'2001:2::41',family:'ipv6'}]}
    }
    globalThis.pddVisits=[]
    globalThis.pddTrade=Promise.withResolvers()
    const responses=new Map([
      [api.tradeInfo,{
        payOrdrAmt:'\ue001,200.39',payOrdrAmtPct:'5.12%',payOrdrAmtPctRised:true,payOrdrCnt:'12',
        payOrdrUsrCnt:'10',payUvRto:'4.50%',payOrdrAup:'120.04',rpayUsrRtoDth:'20.00%',
        mallFavCnt:'100',sucRfOrdrAmt1d:'60.02',sucRfOrdrCnt1d:'2',uvCfmVal:'5.40',
      }],
      [api.tradeList,{dayList:[{stateDate:date}]}],
      [api.afterSaleInfo,{
        statDate:date,sucRfOrdrCnt1d:2,sucRfOrdrAmt1d:60.02,rfSucRto1m:0.0239,
        dsptRfSucOrdrCnt1m:0,dsptRfSucRto1m:0,pltInvlOrdrCnt1m:1,pltInvlOrdrRto1m:0.01,
        qurfOrdCnt1m:0,qurfOrdRto1m:0,avgSucRfProcTime1m:0.5,avgSlfSucRfProcTime1mMgr:1,
        avgSlfSucRfProcTime1mMr:0.125,
      }],
      [api.afterSaleList,[{statDate:date}]],
      [goodsApi,{goodsDetailList:goods,totalNum:goods.length}],
    ])
    const html=body=>new Response('<!doctype html><meta charset="utf-8"><title>离线经营数据</title>'+body,
      {headers:{'Content-Type':'text/html;charset=utf-8'}})
    store.protocol.handle('https',async request=>{
      const url=new URL(request.url)
      const path=url.pathname+url.search
      if (url.origin==='https://yingxiao.pinduoduo.com') {
        if (path===promotionApi && request.method==='POST') {
          globalThis.pddVisits.push([path,await request.json()])
          return Response.json({result:{sumReport,dailyReportList:[{date}]}})
        }
        if (path!==promotionPage) return new Response(null,{status:404})
        globalThis.pddVisits.push(path)
        return html('<p>花费(元)</p><input placeholder="开始日期"><input placeholder="结束日期">'+
          '<table><tr><td title="'+date+'">'+date+'</td></tr></table><script>'+
          'localStorage.setItem("pms_userinfo",JSON.stringify({mall_id:"10001"}));'+
          'const [start,end]=document.querySelectorAll("input");'+
          'document.querySelector("td").onclick=function(){'+
          'if(!start.value){start.value=this.title;return}end.value=this.title;'+
          'fetch("'+promotionApi+'",{method:"POST",body:JSON.stringify({startDate:start.value,endDate:end.value,blockTypes:[1]})}).then(r=>r.json())'+
          '}</script>')
      }
      if (url.origin!=='https://mms.pinduoduo.com') return new Response(null,{status:404})
      if (request.method==='POST' && responses.has(path)) {
        const body=await request.json()
        if (path===goodsApi && body.initial) return Response.json({})
        globalThis.pddVisits.push([path,body,request.headers.get('webspiderrule')])
        return Response.json(responses.get(path))
      }
      if (!['/home/',trade,goodsPage].includes(path)) return new Response(null,{status:404})
      globalThis.pddVisits.push(path)
      if (path===trade) await globalThis.pddTrade.promise
      const body='<header>测试店</header>'+
        '<script>localStorage.setItem("new_userinfo",JSON.stringify({mall_id:"10001",mall:{mall_name:"测试店"}}));'+
        'window.__mms={fetch:{post:async(path,body,init)=>'+
        '(await fetch(path,{...init,method:"POST",body:JSON.stringify(body)})).json()}}</script>'
      if (path!==goodsPage) return html(body)
      return html(body+'<style>@font-face{font-family:spider-font;src:url("'+fontUrl+'")}</style>'+
        '<script>window.__mms.fetch.post("'+goodsApi+'",{initial:true},'+
        '{headers:{"Anti-Content":"offline","webspiderrule":"'+rule+'"}})</script>')
    })
    const address=session.fromPartition('pushcenter-pdd',{cache:false})
    address.resolveHost=store.resolveHost
    address.protocol.handle('https',()=>new Response('<!doctype html><title>Offline address</title>',
      {headers:{'Content-Type':'text/html;charset=utf-8'}}))
    if (!await store.protocol.isProtocolHandled('https') || !await address.protocol.isProtocolHandled('https')) return false
    // 字体由主进程直接读取，不经过店铺的协议处理器。拒绝所有未声明的请求。
    const original=globalThis.fetch
    globalThis.restorePddFetch=()=>{globalThis.fetch=original;delete globalThis.restorePddFetch}
    globalThis.fetch=async(url,options)=>{
      if (url===api.font && options?.method==='POST') {
        globalThis.pddVisits.push([url,JSON.parse(options.body)])
        return Response.json({web_spider_rule:rule,ttf_url:fontUrl})
      }
      if (url===fontUrl && (options?.method??'GET')==='GET') {
        globalThis.pddVisits.push(url)
        return new Response(new Uint8Array(font))
      }
      throw new Error('离线测试禁止外部请求')
    }
    return true
  },{dir,date,trade,api:pddApi,rule,fontUrl,font:sampleFont(),goodsPage,goodsApi,goods,promotionPage,promotionApi,sumReport})
  assert.equal(intercepted,true)
  const link=page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:'拼多多',exact:true})
  const workspace=page.locator('.pdd-workspace')
  const button=name=>workspace.getByRole('button',{name,exact:true})
  const browser=page.getByRole('heading',{name:'内置浏览器',exact:true})
  const manual=await checkPddHome(page)
  await link.click()
  await button('日报').click()
  await workspace.getByLabel('拼多多日期').fill(date)
  try {
    await button('采集数据').click()
    await browser.waitFor()
    await until(async()=>{
      const {active,tabs}=await state()
      return tabs.some(t=>t.id===active && t.source==='pdd' && t.pdd && t.shop==='测试店')
    })
    assert.notEqual((await state()).active,manual)
  } finally { await runtime.evaluate(()=>globalThis.pddTrade.resolve()) }
  await until(async()=>{
    const job=await page.evaluate(()=>window.desktopRuntime.modules.pdd.status())
    return job.range?.end===date && ['done','failed','stopped'].includes(job.state)
  })
  // 若任务超时，保留离线拦截至测试进程退出，避免未完成的采集请求触网。
  await runtime.evaluate(()=>globalThis.restorePddFetch())
  const job=await page.evaluate(()=>window.desktopRuntime.modules.pdd.status())
  assert.equal(job.state,'done',job.message)
  assert.deepEqual([job.completed,job.total],[1,1])
  const visits=await runtime.evaluate(()=>globalThis.pddVisits)
  const query={queryType:0,queryDate:date}
  assert.deepEqual(visits,['/home/',trade,[pddApi.font,{scene:'cp_b_data_center'}],fontUrl,
    [pddApi.tradeInfo,query,rule],[pddApi.tradeList,query,rule],
    [pddApi.afterSaleInfo,{queryDate:date},null],[pddApi.afterSaleList,{startDate:date,endDate:date},null],
    goodsPage,fontUrl,[goodsApi,{startDate:date,endDate:date,queryType:0,sortCol:8,sortType:1,pageSize:50,
      pageNum:1,actVs:1,crawlerInfo:'offline'},rule],promotionPage,[promotionApi,{startDate:date,endDate:date,blockTypes:[1]}]])
  const archive=await page.evaluate(()=>window.desktopRuntime.modules.pdd.list())
  const saved=archive.batches.find(batch=>batch.start===date && batch.end===date).shops[0]
  assert.deepEqual(saved.goods,buildPddGoods(goods.length,goods))
  assert.deepEqual(saved.promotion.metrics,buildPddPromotionMetrics(sumReport))
  const {tabs}=await state()
  assert.ok(tabs.some(t=>t.id===manual && t.source==='manual' && t.url.endsWith('/home/')))
  assert.ok(!tabs.some(t=>t.source==='pdd'))
  await link.click()
  const summary=workspace.locator('.pdd-summary')
  await summary.waitFor()
  assert.equal(await summary.locator('[data-group="trade"] tbody tr').count(),10)
  assert.equal(await summary.locator('[data-group="afterSale"] tbody tr').count(),12)
  assert.equal(await summary.locator('[data-group="afterSale"] tr').filter({hasText:'成功退款率'}).locator('td').innerText(),'2.39%')
  await checkDaily(summary)
  await button('预览日报').click()
  const article=page.frameLocator('iframe[title="推送预览"]').locator('#pdd-page')
  await article.waitFor()
  await checkDaily(article)
  assert.match(await article.innerText(),/↑ 5\.12%/)
  assert.doesNotMatch(await article.innerText(),/成功退款率|2\.39%|成交买家数/)
  await page.getByRole('button',{name:'导出图片',exact:true}).click()
  await page.getByText(/已导出 拼多多-日报\.png/).waitFor()
  const png=await readFile(join(root,'..','拼多多-日报.png'))
  assert.equal(png.readUInt32BE(16),1320)
  assert.ok(png.readUInt32BE(20)>2000)
}

// 三份归档结束于同一天，确保切换周期时按完整区间取数。
export async function checkPddReports(page,home) {
  const date='2026-05-31'
  const workspace=page.locator('.pdd-workspace')
  const preview=page.frameLocator('iframe[title="推送预览"]')
  const button=name=>page.getByRole('button',{name,exact:true})
  for (const period of home?['month']:['day','week','month']) {
    const name=titles[period]
    const range=periodRange(date,period)
    const amount={day:'1,200.39',week:'6,204.00',month:'27,105.55'}[period]
    const shop=period==='day'?{
      shop:'测试店',trade:[{label:'成交金额',value:amount,change:'+5.12%'},{label:'成交订单数',value:'12'},
        {label:'客单价',value:'120.04'},{label:'退款金额',value:'60.02'},{label:'退款单数',value:'2'}],
      afterSale:[{label:'成功退款率',value:'2.39%'}],
      goods:buildPddGoods(goods.length,goods.toReversed()),promotion:{metrics:buildPddPromotionMetrics(sumReport)},
    }:{shop:'测试店',trade:[{label:'支付金额',value:amount,change:'+5.12%'},{label:'支付人数',value:'123'}],
      afterSale:[{label:'退款率',value:'3.40%'},{label:'退款笔数',value:'0'}]}
    const batch={...range,source:'pdd-overview-v1',collectedAt:'2026-06-01T02:00:00Z',shops:[shop]}
    const link=page.getByRole('navigation',{name:'主导航'}).getByRole('link',{name:'拼多多',exact:true})
    await link.press('Enter')
    await workspace.getByLabel('拼多多日期').fill(date)
    await workspace.getByRole('button',{name,exact:true}).click()
    assert.ok(await button('预览'+name).isDisabled())
    await workspace.locator('input[type=file]').setInputFiles({
      name:'拼多多示例.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(batch)),
    })
    const summary=workspace.locator('.pdd-summary')
    await summary.waitFor()
    const checkTables=async root=>{
      assert.deepEqual(await root.locator('.pdd-shop h2').allTextContents(),['测试店'])
      for (const [key,label] of [['trade','交易数据'],['afterSale','售后数据']]) {
        const table=root.getByRole('table',{name:'测试店 '+label,exact:true})
        assert.deepEqual(await table.locator('tbody th').allTextContents(),shop[key].map(item=>item.label))
        assert.deepEqual(await table.locator('tbody td:first-of-type').allTextContents(),shop[key].map(item=>item.value))
      }
      assert.match(await root.innerText(),/\+5\.12%/)
    }
    await checkTables(summary)
    if (period==='day') {
      await checkDaily(summary)
      await page.setViewportSize({width:320,height:700})
      await page.emulateMedia({colorScheme:'dark'})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await page.screenshot({path:'dist/check/pdd-small-dark.png',fullPage:true})
      await page.setViewportSize({width:1160,height:808})
      await page.emulateMedia({colorScheme:'light'})
    }
    await button('预览'+name).click()
    const article=preview.locator('#pdd-page')
    await article.waitFor()
    assert.equal(await page.locator('#message-template').inputValue(),'pdd/pdd-'+period)
    assert.equal(await preview.locator('h1').innerText(),'拼多多'+name)
    if (period==='day') await checkDaily(article)
    else await checkTables(article)
    if (home) {
      await button('导出图片').click()
      await page.getByText(/已导出 拼多多-月报\.png/).waitFor()
      const png=await readFile(join(home,'拼多多-月报.png'))
      assert.equal(png.readUInt32BE(16),1320)
      await checkPreviewCopy(page,png)
    } else {
      await button('复制文本').click()
      const text=await page.evaluate(()=>window.copied)
      if (period==='day') {
        assert.ok(text.includes('成交金额 '+amount) && text.includes('退款率 5.00%'))
        assert.match(text,/商品推广[\s\S]*净实际投产比[\s\S]*6\.57/)
        assert.match(text,/商品\s*TOP\s*5[\s\S]*云杉休闲鞋[\s\S]*白桦凉鞋/)
        assert.doesNotMatch(text,/第六名样品|成功退款率/)
      } else assert.ok(text.includes('支付金额 '+amount) && text.includes('退款率 3.40%'))
      const [file]=await Promise.all([page.waitForEvent('download'),button('导出 HTML').click()])
      assert.equal(file.suggestedFilename(),'拼多多'+name+'_'+range.start+'.html')
      const html=await readFile(await file.path(),'utf8')
      assert.equal(html,await page.locator('iframe[title="推送预览"]').getAttribute('srcdoc'))
      if (period==='day') assert.doesNotMatch(html,/第六名样品|成功退款率/)
      assert.doesNotMatch(html+text,/罗盘|千川|NaN|undefined|\u00b7/)
    }
  }
}
