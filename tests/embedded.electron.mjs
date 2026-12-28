import { app, BrowserWindow, webContents } from 'electron'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { ShopBrowser } from '../electron/main/browser/shops.ts'
import { createLocalService } from '../electron/main/local-service.ts'
import { renderPicture } from '../electron/main/picture.ts'
import { renderDaily } from '../src/modules/daily-preview.ts'
import { stores } from '../src/center/shops.ts'
import { mockSite } from './shop-sites.mjs'

const [dir,phase] = process.argv.slice(-2)
const shops = ['甲店','乙店','丙店'].map((name,i)=>({ name,label:name,compassId:String(110+i),liveName:name }))
app.setPath('userData',dir)
app.on('window-all-closed',()=>{})
const home = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index'
const live = 'https://qianchuan.jinritemai.com/home?aavid=42'

async function collectors(hub,reveal,shell) {
  const require=createRequire(join(process.cwd(),'package.json'))
  const compass=require('./electron/collector/compass.cjs')
  const {createEmbeddedDriver}=require('./electron/collector/index.cjs')
  shops[1].liveName+='-6'
  compass.configureShops(shops)
  require('./electron/collector/shop.cjs').configureShops(shops)
  const options={visits:[]}
  for (const [index,shop] of shops.entries()) {
    const protocol=hub.session(shop.name).protocol
    protocol.unhandle('https')
    protocol.handle('https',mockSite(shop,index,options))
  }
  const driver=createEmbeddedDriver(hub)
  const collect=compass.createCompass(dir,hub)
  const range={start:'2026-02-03',end:'2026-02-03'}
  const job={startDate:range.start,endDate:range.end}
  const signal=AbortSignal.timeout(32000)
  const names=shops.map(s=>s.name)
  const saved=[]
  const progress=[]
  const update=s=>{progress.push(s);if(process.env.PC_TRACE) console.error(Math.round(performance.now()),s)}
  // 只记录这轮模拟站点采集在主进程公开的活动，不保存请求、网址参数或页面内容。
  const steps=[]
  const observed={async open(shop,source,signal) {
    const tab=await hub.open(shop,source,signal)
    return {...tab,activity(page,info) {
      tab.activity(page,info)
      const current=hub.state().tabs.find(t=>t.shop===shop && t.source===source && t.activity)
      if (current) steps.push({shop,source,host:current.host,detail:current.url.endsWith('/detail'),...current.activity})
    }}
  }}
  const [batch]=await Promise.all([compass.createCompass(dir,observed)(range,signal,update),
    createEmbeddedDriver(observed).collect(job,names,signal,update,async snapshot=>saved.push(snapshot))])
  for (const shop of names) {
    const live=steps.filter(e=>e.shop===shop && e.source==='live')
    assert.ok(live.some(e=>e.host==='fxg.jinritemai.com'))
    assert.ok(live.some(e=>e.host==='qianchuan.jinritemai.com' && !e.detail && /已核对/.test(e.message)))
    assert.ok(live.some(e=>e.detail && e.http && !e.total))
    assert.deepEqual(live.filter(e=>e.detail && e.http && e.unit==='天').map(e=>[e.completed,e.total]),[[0,1],[1,1]])
    const trade=steps.filter(e=>e.shop===shop && e.source==='compass' && e.host==='compass.jinritemai.com' && e.http)
    assert.ok(trade.some(e=>!e.total))
    assert.deepEqual(trade.filter(e=>e.unit==='项').map(e=>[e.completed,e.total]),
      Array.from({length:12},(_,i)=>[[i,12],[i+1,12]]).flat())
  }
  assert.deepEqual(batch.shops.map(item=>item.current.pay_amt),[1,1.01,1.02])
  assert.deepEqual(batch.shops.map(item=>item.estimatedCommission),[.17,.18,.19])
  for (const [i,{segments}] of batch.shops.entries()) {
    assert.deepEqual(['allLive','allVideo','allCard','live','video','card','partnerLive','partnerVideo','partnerCard'].map(k=>segments[k].current.pay_amt),
      [200,300,400,500,600,700,800,900,1000].map(v=>(v+i)/100))
  }
  assert.deepEqual(saved.map(item=>item.shop),names)
  assert.deepEqual(options.visits,['902','702','902'],'抖店基础账户进入直播账户后原路切回')
  assert.deepEqual(saved.map(item=>item.data.rows[0].gmv),[80,81,82])
  assert.ok(saved.every(item=>item.data.rows[0].date===range.start))
  assert.ok(!progress.some(s=>s.includes('Chrome')))
  assert.deepEqual(hub.state().tabs,[])
  assert.equal(reveal.length,1)
  // 仅保留用户正在看的计划页，任务的抖店和其他弹出页仍然释放。
  for (const path of ['/overall-prom','/overall-prom/detail']) {
    let selected
    const snapshots=[]
    await driver.collect(job,[names[0]],AbortSignal.timeout(10000),text=>{
      if (selected || !text.startsWith('直播业绩 1/1')) return
      selected=hub.state().tabs.find(t=>t.url==='https://qianchuan.jinritemai.com'+path)?.id
      assert.ok(selected)
      hub.command({type:'select',id:selected})
      hub.place(shell,{x:20,y:150,width:900,height:500})
    },async record=>snapshots.push(record.shop))
    assert.deepEqual(snapshots,[names[0]])
    assert.deepEqual(hub.state().tabs.map(t=>[t.id,t.source,t.waiting]),[[selected,'manual',false]])
    assert.equal(hub.state().active,selected)
    const retained=webContents.fromId(selected)
    assert.equal(retained.debugger.isAttached(),false)
    assert.equal(await retained.executeJavaScript(`(() => {
      const button = document.createElement('button')
      document.body.append(button)
      button.click()
      return !!document.querySelector('[data-pushcenter-pointer]')
    })()`),false,'交还页面时移除任务鼠标和点击监听')
    assert.equal(new URL(retained.getURL()).pathname,path)
    assert.equal(await retained.executeJavaScript('document.querySelector(".shop-name").textContent'),shops[0].liveName)
    const closed=new Promise(resolve=>retained.once('destroyed',resolve))
    hub.command({type:'close',id:selected})
    await closed
    hub.place(shell,null)
    assert.deepEqual(hub.state().tabs,[])
  }
  const {createVideoCollector}=require('./electron/collector/video.cjs')
  const targets=shops.flatMap(({name:shop,compassId:shopId,liveName})=>
    [...new Set([shop,liveName])].map(name=>({shop,shopId,name})))
  options.video={queries:[],entries:[],stores:shops,compact:true,slowLive:'703',visits:[]}
  const videos=createVideoCollector(dir,observed,targets)
  // 四份双榜外，还要等同一任务页切回入口并核对编号。
  const product=await videos(range,AbortSignal.timeout(55000),update)
  assert.deepEqual(product.accounts.map(a=>[a.name,a.accountId,a.materials.length,a.materials[0].spendFen]),
    [['甲店','701',5,70100],['乙店','902',5,90200],['乙店-6','702',5,70200],['丙店','703',5,70300]])
  assert.deepEqual(product.accounts.map(a=>a.liveMaterials?.map(m=>m.materialId)),
    Array.from({length:4},()=>['206','205','204','203','202']))
  assert.deepEqual(product.accounts.map(a=>a.liveMaterials[0].spendFen),[70700,90800,70800,70900])
  const replayed=options.video.queries.filter(({body})=>body.OrderBy)
  assert.equal(options.video.switchedAfterLive,true,'先等默认直播榜加载完成，再切换到商品卡')
  assert.equal(replayed.length,8,'商品卡共 107 条，四个账户的双榜仍只各查一次')
  for (const id of ['701','702','703','902']) {
    assert.deepEqual(replayed.filter(q=>q.id===id).map(q=>q.body.Filters.Conditions[1].Values[0]).sort(),['1','2'])
  }
  assert.deepEqual(options.video.entries,[shops[0].name],'视频组应只通过一家店进入千川')
  assert.equal(options.video.visits.at(-1),'701','完成视频素材统计后恢复入口账户')
  assert.ok(replayed.every(q=>q.session===shops[0].name),'所有账户应在同一个千川会话完成')
  assert.ok(replayed.every(({body})=>body.StartTime===range.start+' 00:00:00' &&
    body.EndTime===range.end+' 23:59:59' && body.OrderBy[0].Field==='stat_cost_for_roi2' &&
    body.OrderBy[0].Type===2 && body.PageParams.Offset===0 && body.PageParams.Limit===100))
  assert.deepEqual(steps.filter(e=>e.source==='video' && e.http && e.unit==='条').map(e=>[e.completed,e.total]),
    Array.from({length:4},()=>[[100,100],[7,7]]).flat())
  assert.deepEqual(hub.state().tabs,[])
  // 另一家店已经打开千川，只复用它的登录态，不要求重新进入抖店，也不改动手动页面。
  const manualId=hub.command({type:'open',shop:names[1],site:'shop'}).active
  const manual=webContents.fromId(manualId)
  if (manual.isLoadingMainFrame()) await new Promise(resolve=>manual.once('did-finish-load',resolve))
  const manualUrl='https://qianchuan.jinritemai.com/home?aavid=702&from=manual'
  await manual.loadURL(manualUrl)
  options.video.entries.length=0
  options.video.queries.length=0
  options.video.wrong='702'
  const fromExisting=createVideoCollector(dir,hub,targets)
  await assert.rejects(fromExisting(range,AbortSignal.timeout(12000),update),/店铺|账户/)
  assert.deepEqual(options.video.entries,[],'已有千川会话时不应再次打开抖店')
  assert.ok(options.video.queries.length && options.video.queries.every(q=>q.id==='702' && q.session===names[1] && !q.body.OrderBy))
  assert.deepEqual(hub.state().tabs.map(t=>t.id),[manualId])
  assert.equal(manual.getURL(),manualUrl)
  assert.equal(manual.debugger.isAttached(),false)
  delete options.video.wrong
  options.video.visits.length=0
  options.video.liveFailure='701'
  await assert.rejects(fromExisting(range,AbortSignal.timeout(30000),update),/推直播间/)
  assert.deepEqual(options.video.visits,['702','701','702'],'视频采集中途失败仍应回到复用的入口账号')
  assert.deepEqual(hub.state().tabs.map(t=>t.id),[manualId])
  assert.equal(manual.getURL(),manualUrl)
  const closed=new Promise(resolve=>manual.once('destroyed',resolve))
  hub.command({type:'close',id:manualId})
  await closed
  assert.deepEqual(hub.state().tabs,[])
  delete options.video
  options.authorize=names[1]
  let authorized
  await driver.collect(job,[names[1]],AbortSignal.timeout(20000),(text,waiting)=>{
    update(text)
    if (!waiting) return
    const state=hub.state()
    const target=state.tabs.find(t=>t.id===state.active)
    assert.ok(target?.waiting && target.host==='sso.douyin.com' && target.shop===names[1])
    void webContents.fromId(target.id).executeJavaScript('document.querySelector("button").click()')
  },async record=>{authorized=record.shop})
  assert.equal(authorized,names[1])
  assert.deepEqual(options.visits.slice(-2),['702','902'],'授权后直接进入直播账户也切回本店基础账户')
  delete options.authorize
  options.visits.length=0
  const stopLive=new AbortController()
  await assert.rejects(driver.collect(job,[names[1]],stopLive.signal,message=>{
    update(message)
    if (message==='正在采集直播业绩') stopLive.abort()
  },async()=>assert.fail('已取消不能保存')),/abort/i)
  assert.deepEqual(options.visits,['902','702','902'],'取消时须先切回本店，再关闭任务页面')
  assert.deepEqual(hub.state().tabs,[])
  options.wrong=names[1]
  const mismatchSignal=AbortSignal.timeout(10000)
  await assert.rejects(driver.collect(job,[names[1]],mismatchSignal,update,async()=>assert.fail('错店不能保存')),/店铺|账号/)
  options.mismatch=names[0]
  await assert.rejects(collect(range,mismatchSignal,update),/店铺/)
  delete options.mismatch
  // 真实罗盘在跳转登录页之前，先用成功状态和空对象响应身份查询。
  options.signedOut=names[0]
  const signedOut=new AbortController()
  await assert.rejects(collect(range,signedOut.signal,()=>{
    if (hub.state().tabs.some(t=>t.waiting && t.shop===names[0])) signedOut.abort()
  }),/abort/i)
  assert.equal(signedOut.signal.aborted,true)
  delete options.signedOut
  options.challenge=names[1]
  const controller=new AbortController()
  const waiting=collect(range,controller.signal,()=>{
    if (hub.state().tabs.some(tab=>tab.waiting && tab.shop===names[1])) controller.abort()
  })
  await assert.rejects(waiting,/abort/i)
  options.login=names[0]
  const login=new AbortController()
  await assert.rejects(driver.collect(job,[names[0]],login.signal,(_text,waiting)=>{
    if (waiting && hub.state().tabs.some(tab=>tab.waiting && tab.shop===names[0])) login.abort()
  },async()=>assert.fail('未登录不能保存')),/abort/i)
  assert.deepEqual(hub.state().tabs,[])
  assert.ok(reveal.length>=3)
  delete options.wrong
  delete options.challenge
  delete options.login
  await schedule(hub,options)
}

async function schedule(hub,options) {
  const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-运营部'}
  await mkdir(join(dir,'PushCenter'),{recursive:true})
  await writeFile(join(dir,'PushCenter','profile.local.json'),JSON.stringify({version:1,shops,time:'10:55',contacts:[person]}))
  let now=Date.parse('2026-02-04T10:40:00+08:00')
  let reportDate='2026-02-03'
  const images=[],sent=[]
  const config={
    appDir:process.cwd(),appData:dir,temp:dir,scheduleDir:dir,native:'',createBrowser:()=>hub,
    openFolder:async()=>assert.fail('不应打开文件夹'), renderDaily,
    capture:async html=>{
      assert.ok(html.includes(reportDate))
      const png=await renderPicture(html)
      assert.equal(png.readUInt32BE(16),1320)
      assert.ok(png.readUInt32BE(20)>1200)
      images.push(png.length)
      return png
    },
    adapters:{now:()=>now,download:async()=>({
      shifts:shops.map(({name},i)=>({store:name,date:reportDate,person:'测试主播'+i,role:'主播',
        startMinute:540,endMinute:600,time:'09:00-10:00',sheet:'排班',cell:'A'+i,group:'一',original:'测试主播'+i})),
      bytes:new Uint8Array(),downloadedAt:new Date().toISOString(),
    }),contact:async (_exe,_id,name,target,mode)=>sent.push([name,target.nickname,mode])},
  }
  const service=await createLocalService(config)
  try {
    assert.deepEqual(await service.actions.get('center:daily-tasks')(),[])
    for(const kind of ['studio','shop']) {
      await service.actions.get('center:save-daily-task')({name:kind,id:'',revision:0,kind,time:'10:55',enabled:true,contacts:[person],groups:[]})
    }
    now+=10*60000
    await service.daily.tick()
    assert.equal(service.daily.view().length,2)
    for(const {last} of service.daily.view()) assert.equal(last.phase,'ready',last.message)
    assert.equal(images.length,2)
    assert.deepEqual(sent,[])
    now+=5*60000
    await Promise.all([service.daily.tick(),service.daily.tick()])
    for(const {last} of service.daily.view()) assert.equal(last.phase,'submitted',last.message)
    assert.deepEqual(sent.slice().sort(),[['直播间-日报.png','小林','send-picture'],['抖店-日报.png','小林','send-picture']].sort())
    assert.equal(hub.state().tabs.length,0)
  } finally { await service.close() }
  const reopened=await createLocalService(config)
  try {
    await reopened.daily.tick()
    for(const {last} of reopened.daily.view()) assert.equal(last.phase,'submitted',last.message)
    assert.equal(sent.length,2)
    assert.equal(images.length,2)
    // 模拟晚开机，最后几秒两项采集都在等用户处理验证。超时必须释放本轮全部页面。
    reportDate='2026-02-04'
    now=Date.parse('2026-02-05T11:04:56+08:00')
    options.challenge=shops[1].name
    // 在直播采集的第一家店就触发验证，以免先执行整轮账户切换，错过四秒测试窗口。
    options.login=stores[0]
    const pending=reopened.daily.tick()
    for (let i=0;i<60 && hub.state().tabs.filter(t=>t.waiting).length<2;i++) {
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    assert.deepEqual(hub.state().tabs.filter(t=>t.waiting).map(t=>t.source).sort(),['compass','live'])
    await pending
    for(const {last} of reopened.daily.view()) assert.equal(last.phase,'missed',last.message)
    assert.equal(hub.state().tabs.length,0)
    assert.equal(sent.length,2)
    assert.equal(images.length,2)
    delete options.challenge
    delete options.login
    reportDate='2026-02-05'
    now=Date.parse('2026-02-06T10:55:00+08:00')
    await reopened.daily.tick()
    for(const {last} of reopened.daily.view()) assert.equal(last.phase,'submitted',last.message)
    assert.equal(sent.length,4)
    assert.equal(images.length,4)
  } finally {await reopened.close()}
}

async function checkOverlays(page,hub,reveal) {
  const require=createRequire(join(process.cwd(),'package.json'))
  await page.evaluate(require('./electron/collector/notice-overlays.cjs').watchNoticeOverlays)
  await page.evaluate(()=>{
    document.body.insertAdjacentHTML('beforeend',`
      <main id="root">页面内容</main>
      <div><div class="aurora-qc-modal-mask" style="position:fixed;inset:0"></div>
        <div role="dialog" aria-modal="true" class="aurora-qc-modal">
          乘方全面升级通知<a href="#">查看升级指南</a><button>我知道了</button>
        </div>
      </div>
      <div role="dialog" aria-modal="true" id="later"></div>
      <div role="dialog" aria-modal="true" id="verify"></div>
      <div role="dialog" aria-modal="true">授权登录</div>
      <div role="dialog" aria-modal="true">确认删除计划？</div>
      <div role="dialog" aria-modal="true">填写信息<input></div>
      <div role="dialog" aria-modal="true"><div class="qc-ui-navigator-account-item">甲店</div></div>
      <div role="dialog" aria-modal="true"><div class="aurora-qc-picker-dropdown">昨天</div></div>
      <div role="dialog" aria-modal="true">切换账户<button>甲店</button></div>
      <div role="dialog" aria-modal="true">权限不足<button>我知道了</button></div>
      <div style="position:fixed"><button id="action">查看数据</button>
        <div class="notice" style="position:absolute"><div>星选素材已支持 AIGC 混剪</div>
          <div>了解新功能<button><span>我知道了</span></button></div></div>
      </div>
      <div class="notice" style="position:fixed">低效计划清理通知<button>去删除</button></div>
      <div class="notice" style="position:fixed">为提升计划跑量及探索空间，平台将分批清理删除
        <button>去删除</button><button>我知道了</button></div>
      <div class="keep">星选素材已支持 AIGC 混剪<button>我知道了</button></div>
      <div class="keep" style="position:fixed">推荐活动<button>我知道了</button><button>编辑计划</button></div>
      <div class="keep" style="position:absolute">安全验证<button>我知道了</button></div>
    `)
    document.addEventListener('click',()=>document.body.dataset.clicked='yes')
  })
  await page.waitForTimeout(70)
  await page.evaluate(()=>{
    document.getElementById('verify').textContent='安全验证'
    document.getElementById('later').innerHTML='活动推荐<button>立即参加</button>'
    document.body.insertAdjacentHTML('beforeend','<div class="notice" style="position:fixed">新功能推荐<button>我知道了</button></div>')
  })
  await page.waitForTimeout(100)
  assert.deepEqual(await page.locator('[role="dialog"]').allTextContents(),
    ['安全验证','授权登录','确认删除计划？','填写信息','甲店','昨天','切换账户甲店','权限不足我知道了'])
  assert.deepEqual(await page.locator('.notice').allTextContents(),[])
  assert.equal(await page.locator('.keep').count(),3)
  assert.equal(await page.locator('#action').count(),1)
  assert.equal(await page.locator('.aurora-qc-modal-mask').count(),0)
  assert.equal(await page.locator('#root').textContent(),'页面内容')
  assert.equal(await page.locator('body').getAttribute('data-clicked'),null)
  // 千川首页的引导和升级公告可能连续出现。清理时不能点击下一步或勾选偏好。
  await page.evaluate(()=>{
    document.body.innerHTML=`
      <main id="root">计划视图</main>
      <div><div class="tour-mask" style="position:fixed;inset:0;background:#0006"></div>
        <div id="tour" style="position:absolute">
          <b>升级店铺投放数据，一屏看清</b><span>跳过</span><button>下一步</button>
        </div>
      </div>
      <div class="keep" style="position:fixed">账户验证<span>跳过</span><button>下一步</button></div>
      <div class="keep" style="position:fixed">其他操作<button>跳过</button><button>下一步</button></div>
      <div class="keep ant-modal">编辑计划<label><input type="checkbox">不再展示</label><button>我知道了</button></div>
      <div class="keep ant-modal">乘方全面升级通知<input type="checkbox">启用投放<button>我知道了</button></div>
      <div class="keep ant-modal">乘方全面升级通知<input type="checkbox">不再展示<input type="password"><button>我知道了</button></div>
    `
  })
  await page.waitForTimeout(100)
  await page.evaluate(()=>{
    document.body.insertAdjacentHTML('beforeend',`
      <div><div class="aurora-qc-modal-mask" style="position:fixed;inset:0"></div>
        <div role="dialog" aria-modal="true" class="notice aurora-qc-modal">
          乘方全面升级通知<a href="#">查看升级指南</a>
          <label><input type="checkbox">不再展示</label><button>我知道了</button>
        </div>
      </div>
      <div class="notice" style="position:fixed">乘方全面升级通知
        <label><input type="checkbox">不再展示</label><button>我知道了</button></div>
    `)
  })
  await page.waitForTimeout(120)
  assert.deepEqual(await page.locator('#tour, .tour-mask, .notice, .aurora-qc-modal-mask').allTextContents(),[])
  assert.equal(await page.locator('.keep').count(),5)
  assert.equal(await page.locator('body').getAttribute('data-clicked'),null)
  await page.evaluate(()=>{
    document.body.innerHTML=`
      <style>.overlay{position:fixed;inset:0;z-index:50}</style>
      <main id="app"><button onclick="this.textContent='已进入'">巨量千川</button></main>
      <div><div class="overlay ant-modal-mask" style="background:#0005"></div>
        <div class="overlay ant-modal-wrap"><div class="ant-modal">营销大促<button>查看活动</button></div></div>
      </div>
      <div class="overlay arco-modal-mask" style="opacity:0"></div>
      <div class="overlay semi-modal-wrap"></div>
      <div class="overlay aurora-qc-modal-mask"></div>
      <div id="protected"><div class="overlay ant-modal-mask"></div>
        <div class="overlay ant-modal-wrap"><div class="ant-modal">验证码<div id="captcha_container"></div></div></div>
      </div>
    `
  })
  for(let i=0; i<40 && !hub.hasWaiting; i++) await page.waitForTimeout(50)
  assert.equal(hub.hasWaiting,true,'页面检测到验证码要主动提醒人工验证')
  assert.equal(hub.state().tabs.find(t=>t.waiting)?.id,hub.state().active)
  assert.deepEqual(reveal.splice(0),[true],'验证码只触发一次接管提醒')
  assert.equal(await page.locator('#protected .overlay').count(),2)
  await page.locator('#protected').evaluate(node=>node.remove())
  for(let i=0; i<40 && hub.hasWaiting; i++) await page.waitForTimeout(50)
  assert.equal(hub.hasWaiting,false,'人工处理结束后解除页面验证提示')
  await page.locator('.overlay').first().waitFor({state:'detached',timeout:3000})
  // 后台 WebContents 没有稳定的动画帧，直接从按钮中心发出真实鼠标事件并验证命中。
  const box=await page.getByRole('button',{name:'巨量千川'}).boundingBox()
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
  assert.equal(await page.locator('.overlay').count(),0)
  assert.equal(await page.locator('#app button').textContent(),'已进入')
}

async function checkTaskPointer(page) {
  const pointer=page.locator('[data-pushcenter-pointer]')
  await page.evaluate(()=>{
    document.body.innerHTML='<button id="target" style="position:fixed;left:100px;top:50px;width:140px;height:40px">查看数据</button>'
    const button=document.getElementById('target')
    button.addEventListener('click',()=>{button.textContent='已点击'+(++window.count)})
    window.count=0
  })
  await page.mouse.move(110,60)
  await pointer.waitFor({state:'attached',timeout:1800})
  assert.deepEqual(await pointer.evaluate(node=>[Math.round(node.getBoundingClientRect().x),Math.round(node.getBoundingClientRect().y),
    getComputedStyle(node).pointerEvents,node.getAttribute('aria-hidden'),document.elementFromPoint(110,60).id]),
  [110,60,'none','true','target'])
  await page.mouse.click(130,72)
  assert.deepEqual(await pointer.evaluate(node=>[Math.round(node.getBoundingClientRect().x),Math.round(node.getBoundingClientRect().y),
    node.shadowRoot.querySelectorAll('[data-ripple]').length,window.count]),[130,72,1,1])
  await page.evaluate(()=>document.getElementById('target').click())
  assert.deepEqual(await pointer.evaluate(node=>[Math.round(node.getBoundingClientRect().x),Math.round(node.getBoundingClientRect().y),
    window.count]),[170,70,2])
  await page.goto(live)
  assert.equal(await pointer.count(),0,'新页面没有上个页面的鼠标位置')
}

async function run() {
  const reveal = []
  const hub = new ShopBrowser(join(dir,'sessions'),shops,show=>{if(show) reveal.push(true)})
  for (const {name} of shops) {
    const session = hub.session(name)
    session.protocol.handle('https', request => {
      if (request.url.endsWith('/metrics')) return Response.json({data:123})
      return new Response('<!DOCTYPE html><meta charset="utf-8"><button onclick="window.open(\''+live+'\')">巨量千川</button>',{
        headers:{'Content-Type':'text/html;charset=utf-8'},
      })
    })
  }
  const controller = new AbortController()
  await assert.rejects(hub.open('其他店','live',controller.signal),/店铺/)
  assert.throws(()=>hub.command({type:'open',shop:'甲店',site:'https://example.org'}),/入口/)
  hub.command({type:'open',shop:'甲店',site:'shop'})
  const manual = hub.state().active
  assert.ok(manual)
  if (phase==='first') {
    const store=webContents.fromId(manual)
    if (store.isLoadingMainFrame()) await new Promise(resolve=>store.once('did-finish-load',resolve))
    await store.executeJavaScript(`document.body.insertAdjacentHTML('beforeend',
      '<div id="promo" role="dialog" aria-modal="true">营销活动<button>查看活动</button></div>' +
      '<div id="auth" role="dialog" aria-modal="true">扫码登录</div>')`)
    // 等本机归档和隔离页面的回执，避免高负载下固定延时早于跨进程处理。
    for(let i=0; i<80; i++) {
      const {samples}=hub.overlays.list()
      if (samples.length===2 && samples.every(s=>s.outcome!=='pending')) break
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    assert.deepEqual(hub.overlays.list().samples.map(s=>[s.guard,s.outcome]).sort(),
      [['auth','kept'],['none','removed']])
    assert.equal(await store.executeJavaScript('!!document.getElementById("promo")'),false,'手动店铺页也应收起营销弹窗')
    assert.equal(await store.executeJavaScript('!!document.getElementById("auth")'),true)
  }
  hub.command({type:'open',shop:'甲店',site:'shop'})
  assert.equal(hub.state().tabs.length,1)
  assert.throws(()=>hub.command({type:'select',id:-1}),/页面/)
  hub.command({type:'close',id:manual})
  // 页面和弹窗由应用显式绑定。Electron 42 在罗盘创建子目标时会在原生 AutoAttach 中崩溃。
  const attached=[]
  const observe=(_event,wc)=>{
    const send=wc.debugger.sendCommand.bind(wc.debugger)
    wc.debugger.sendCommand=(method,...args)=>{
      if (method==='Target.setAutoAttach') attached.push(wc.id)
      return send(method,...args)
    }
  }
  app.on('web-contents-created',observe)
  const tasks = await Promise.all(shops.map(s=>hub.open(s.name,'live',controller.signal)))
  for (const [index,task] of tasks.entries()) {
    const {page} = task
    page.setDefaultTimeout(4000)
    await page.goto(home)
    const stored = await page.evaluate(()=>localStorage.getItem('shop'))
    assert.equal(stored,phase==='first'?null:shops[index].name)
    assert.equal(await page.evaluate(()=>document.cookie),phase==='first'?'':'test_shop='+index)
    if (phase==='first') await page.evaluate(({name,index})=>{
      localStorage.setItem('shop',name)
      document.cookie='test_shop='+index+'; Path=/; Max-Age=3600; Secure; SameSite=Lax'
    },{name:shops[index].name,index})
    assert.deepEqual(await page.evaluate(()=>[typeof window.desktopRuntime,typeof window.require,typeof window.process]),['undefined','undefined','undefined'])
    assert.ok(await page.evaluate(()=>innerWidth>=1100))
    await page.bringToFront()
    assert.equal(await page.evaluate(()=>window.open('https://example.org/blocked')===null),true)
    const [popup] = await Promise.all([page.waitForEvent('popup'),page.getByText('巨量千川').click()])
    await popup.waitForURL(live,{timeout:4000})
    assert.equal(await popup.opener(),page)
    const [response] = await Promise.all([popup.waitForResponse('**/metrics',{timeout:4000}),
      popup.evaluate(()=>fetch('/metrics',{method:'POST',body:'{}'}).then(r=>r.json()))])
    assert.deepEqual(await response.json(),{data:123})
    assert.equal(response.request().method(),'POST')
    assert.equal(await popup.evaluate(()=>typeof window.desktopRuntime),'undefined')
    if (index===0 && phase==='first') {
      const detail={message:'读取计划数据',http:true,completed:1,total:2,unit:'天'}
      task.activity(popup,detail)
      const selected=hub.command({type:'follow'})
      const current=selected.tabs.find(t=>t.id===selected.active)
      assert.equal(current.host,'qianchuan.jinritemai.com')
      assert.deepEqual(current.activity,detail)
      tasks[1].activity(tasks[1].page,{message:'校验账户'})
      assert.equal(hub.state().active,current.id,'并行店铺不得跳来跳去')
      task.activity(page,{message:'返回抖店'})
      const root=hub.state().active
      assert.notEqual(root,current.id)
      hub.command({type:'overview'})
      task.activity(popup,detail)
      assert.equal(hub.state().active,undefined,'用户可暂时离开跟随')
      assert.equal(hub.command({type:'follow'}).active,current.id)
    }
    if (index===0 && phase==='first') await checkTaskPointer(popup)
    if (index===0 && phase==='first') await checkOverlays(popup,hub,reveal)
    await popup.close()
    assert.equal(popup.isClosed(),true)
  }
  app.off('web-contents-created',observe)
  assert.deepEqual(attached,[],'只绑定任务页和指定弹窗，不开启 Chromium 子目标自动接管')
  assert.deepEqual(reveal,[])
  assert.equal(BrowserWindow.getAllWindows().length,0)
  tasks[1].show(tasks[1].page)
  tasks[0].activity(tasks[0].page,{message:'继续采集'})
  assert.equal(hub.command({type:'follow'}).tabs.find(t=>t.id===hub.state().active).waiting,true)
  assert.equal(reveal.length,1)
  assert.throws(()=>hub.command({type:'close',id:hub.state().active}),/停止/)
  assert.equal(hub.state().tabs.find(tab=>tab.id===hub.state().active).shop,'乙店')
  const shell = new BrowserWindow({show:false,width:1000,height:750})
  hub.place(shell,{x:20,y:150,width:900,height:500})
  assert.equal(shell.contentView.children.length,1)
  hub.place(shell,null)
  assert.equal(shell.contentView.children.length,0)
  await tasks[0].close()
  controller.abort()
  await Promise.all(tasks.map(task=>task.close()))
  assert.ok(tasks.every(task=>task.page.isClosed()))
  assert.deepEqual(hub.state().tabs,[])
  if (phase==='first') await collectors(hub,reveal,shell)
  await hub.close()
  assert.deepEqual(webContents.getAllWebContents().map(wc=>wc.id),[shell.webContents.id])
  shell.destroy()
}

app.whenReady().then(run).then(()=>app.quit(),error=>{console.error(error);app.exit(1)})
