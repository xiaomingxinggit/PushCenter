const test = require('node:test')
const assert = require('node:assert/strict')
const { openShops, loginChoice } = require('../electron/collector/shop.cjs')
const { enterFromDoudian } = require('../electron/collector/entry.cjs')
const { createVideoCollector } = require('../electron/collector/video.cjs')
const { ReportError } = require('../electron/collector/network.cjs')

test('千川普通加载过慢后再跳转登录，仍提示接管对应的页面',async t=>{
  let now=100, step=0
  t.mock.method(Date,'now',()=>now)
  const prompts=[]
  const page={
    url:()=> 'https://qianchuan.jinritemai.com/'+(step===2?'login':'home?aavid=11'),
    isClosed:()=>false,
    locator:()=>({allTextContents:async()=>[]}),
    evaluate:async()=>{
      now+=5000
      if (++step>=3) return {name:'示例官方旗舰店',account:'11'}
      return null
    },
  }
  await openShops(page,'performance',new AbortController().signal,(_text,waiting,target)=>{
    if(waiting) prompts.push(target)
  })
  assert.deepEqual(prompts,[page])
})

test('千川普通慢加载不会误报需要登录或验证码', async t => {
  let now = 100
  t.mock.method(Date, 'now', () => now)
  const messages = []
  const page = {
    url: () => 'https://qianchuan.jinritemai.com/home?aavid=11',
    isClosed: () => false,
    evaluate: async () => {
      if (now > 4000) return { name:'示例官方旗舰店', account:'11' }
      now += 5000
      return null
    },
  }
  await openShops(page, 'performance', new AbortController().signal, text => messages.push(text))
  assert.equal(messages.some(s => /登录|验证/.test(s)), false)
})

test('抖店首页按可见入口判断就绪，导航失败提示具体步骤', async () => {
  let wait
  const page = {
    addInitScript: async () => {},
    goto: async (_, options) => { wait = options.waitUntil; throw new Error('timeout') }
  }
  await assert.rejects(enterFromDoudian(page, new AbortController().signal, () => {}), /抖店首页/)
  assert.equal(wait, 'commit')
})

test('内置采集遇到其他店的千川账户时仍然拒绝', async () => {
  const page = {
    url: () => 'https://qianchuan.jinritemai.com/home?aavid=11',
    isClosed: () => false,
    evaluate: async () => ({ name: '示例鞋类旗舰店', account: '11' }),
  }
  await assert.rejects(openShops(page, 'performance', new AbortController().signal, () => {}, '示例女鞋旗舰店'),
    /账号与目标店铺不符/)
})

test('进入本店优先选基础账户，复用手动千川入口时拒绝跳转后的其他编号',async()=>{
  const base='示例女鞋旗舰店'
  assert.equal(loginChoice([base+'-6',base],'performance',base),base)
  const page={url:()=>'https://qianchuan.jinritemai.com/home?aavid=12',isClosed:()=>false,
    evaluate:async()=>({name:base,account:'12'})}
  await assert.rejects(openShops(page,'video',new AbortController().signal,()=>{},undefined,{entryAccount:'99'}),/入口/)
})

for (const mode of ['default', 'selected', 'alias', 'foreign', 'manual']) {
  test('桌面视频组按入口店登录，在同一页跨店后恢复入口账户 '+mode, async () => {
    const base='示例女鞋旗舰店', live=base+'-6', other='示例鞋类旗舰店'
    const ids={[base]:'11',[live]:'12',[other]:'13'}
    const chosen=[]
    let current=mode==='foreign'?other:mode==='manual'?live:undefined
    const popup={
      url:()=>'https://qianchuan.jinritemai.com/'+(current?'home?aavid='+ids[current]:'login'),
      isClosed:()=>false, async waitForURL(){}, async addInitScript(){}, on(){}, off(){},
      evaluate:async()=>current?{name:current,account:ids[current]}:null,
      getByText:name=>name,
      locator:()=>({
        and(name){this.target=name;return this},filter(){return this},
        allTextContents:async()=>mode==='alias'?[other,live]:[other,live,base],
        async hover(){},async waitFor(){},
        async click(){
          if (!this.target) return
          chosen.push(this.target)
          current=this.target
        },
      }),
      async goto(url){
        if (new URL(url).pathname!=='/home') throw new ReportError('已到达素材页 '+current)
      },
    }
    const link={
      filter(){return this},or(){return this},first(){return this},nth(){return this},
      async click(){},async waitFor(){},isVisible:async()=>false,count:async()=>1,boundingBox:async()=>({y:20}),
    }
    const doudian={
      async addInitScript(){},async goto(){},async waitForLoadState(){},url:()=>'https://fxg.jinritemai.com/',
      getByText:()=>link,locator:()=>link,waitForEvent:async()=>popup,
    }
    const browser={
      videoEntry:()=>mode==='default'?undefined:mode==='manual'?{shop:other,account:'12'}:{shop:base},
      open:async()=>({page:mode==='manual'?popup:doudian,async close(){}}),
    }
    const target=mode==='default'?base:other
    const run=createVideoCollector('.',browser,[{shop:target,name:target}])
    await assert.rejects(run({},AbortSignal.timeout(3000),()=>{}),mode==='foreign'?/账号与目标店铺不符/:new RegExp('已到达素材页 '+target))
    const expected={default:[base],selected:[base,other,base],alias:[live,other,base],foreign:[],manual:[other,live]}
    assert.deepEqual(chosen,expected[mode])
  })
}

for (const login of [false,true]) test('切换动作已发出时取消，等待身份落定后切回 本次从登录页进入 '+login,async()=>{
  const base='示例女鞋旗舰店',live=base+'-6',site='https://qianchuan.jinritemai.com'
  const controller=new AbortController()
  let held=false,account=login?'':'11',reads=0
  const selected=[]
  const page={
    url:()=>site+(account?'/home?aavid='+account:'/login'),isClosed:()=>false,
    evaluate:async()=>{
      if (controller.signal.aborted && ++reads===4) account='12'
      return account?{name:account==='11'?base:live,account}:null
    },
    getByText:text=>text,
    locator:()=>({
      and(name){this.target=name;return this},filter(){return this},
      allTextContents:async()=>[live],async hover(){},async waitFor(){},
      async click(){
        if (!this.target) return
        selected.push(this.target)
        if (this.target===live) {
          assert.equal(held,true)
          controller.abort()
        } else account='11'
      },
    }),
  }
  const session={holdForRestore(){held=true}}
  const open=()=>openShops(page,'performance',controller.signal,()=>{},base,{session})
  if(login) await assert.rejects(open(),/abort/i)
  else {
    const switcher=await open()
    await assert.rejects(switcher.select(base),/abort/i)
    await switcher.restore()
  }
  assert.deepEqual(selected,[live,base])
  assert.equal(account,'11')
})

for (const { title, flaky, embedded, manual } of [
  { title: '网页多店采集完成后切回进入千川时的原账户' },
  { title: '切店浮层消失时重新核对账户再重试', flaky: true },
  { title: '内置采集从本店默认账户切到配置的直播账户后核验', embedded: true },
  { title: '本店切换菜单不可用时保留原采集页，等待指定直播账户', embedded: true, manual: true },
]) test(title, async () => {
  let attempts = 0
  const stores = [embedded ? '示例女鞋旗舰店' : '示例鞋类旗舰店', '示例女鞋旗舰店-6']
  const origin = 'https://qianchuan.jinritemai.com'
  let current = 0
  let url = origin + (embedded ? '/home?aavid=11' : '/overall-prom/detail?aavid=11&adId=22')
  const targets = []
  const page = {
    url: () => url, isClosed: () => false, bringToFront: async () => {},
    evaluate: async () => ({ account: String(current + 11), name: stores[current] }),
    goto: async next => {
      assert.equal(new URL(next).pathname, '/home')
      assert.equal(new URL(next).searchParams.get('aavid'), String(current + 11))
      url = next
    },
    getByText: name => name,
    locator: selector => ({
      and(name) { this.target = name; return this }, filter() { return this },
      async scrollIntoViewIfNeeded() {
        if (!url.includes('/home')) throw new Error('详情页没有账户入口')
        if (!selector.includes('popover-hover-slot')) throw new Error('悬停浮层会因滚动而关闭')
      },
      async waitFor() {
        if (flaky && selector.includes('checkout-account') && ++attempts % 2) throw new Error('菜单意外关闭')
      },
      async evaluate() {}, async hover() { if (manual && current===0) throw new Error('菜单未显示') },
      async click() {
        if (!this.target) return
        targets.push(this.target)
        current = stores.indexOf(this.target)
        url = origin + '/home?aavid=' + (current + 11)
      },
    }),
  }
  const prompts = []
  const shops = await openShops(page, 'performance', new AbortController().signal, (_, waiting, target) => {
    if (!waiting) return
    prompts.push(target)
    current = 1
    url = origin + '/home?aavid=12'
  }, embedded ? '示例女鞋旗舰店' : undefined)
  const identity = await shops.select('示例女鞋旗舰店')
  assert.equal(identity.account, '12')
  url = origin + '/overall-prom/detail?aavid=12&adId=33'
  assert.equal(current, 1)
  assert.deepEqual(targets, manual ? [] : ['示例女鞋旗舰店-6'])
  assert.deepEqual(prompts, manual ? [page] : [])
  if (flaky) assert.equal(attempts, 2)
  await shops.restore()
  await shops.restore()
  assert.equal(current,0)
  assert.equal(shops.current,stores[0])
  assert.deepEqual(targets,manual?[stores[0]]:[stores[1],stores[0]])
})

for(const mode of ['alreadyLive','cancel','slowRestore','wrongId','manualChange','wrongName','same','otherStore','menuGone','popup']) {
  test('千川直播账户收尾核验 '+mode,async t=>{
    const base='示例女鞋旗舰店', live=base+'-6'
    const controller=new AbortController()
    let current=mode==='alreadyLive'?live:base
    let account=current===base?'11':'12', held=false
    const chosen=[]
    let advance
    if (mode==='slowRestore') t.mock.method(AbortSignal,'timeout',ms=>{
      const timer=new AbortController()
      advance=elapsed=>{ if (elapsed>=ms) timer.abort() }
      return timer.signal
    })
    const page={
      url:()=>'https://qianchuan.jinritemai.com/home?aavid='+account,
      isClosed:()=>false,
      evaluate:async()=>({name:current,account}),
      getByText:text=>text,
      locator:()=>({
        and(name){this.target=name;return this},filter(){return this},
        async hover(){if (held && mode==='menuGone') throw new Error('菜单丢失')},
        async waitFor(){},
        async click(){
          if (!this.target) return
          chosen.push(this.target)
          if (held && mode==='slowRestore') advance(15000)
          current=this.target
          account=current===base ? (mode==='wrongId'?'13':'11') : '12'
        },
      }),
    }
    if(mode==='otherStore') current='示例鞋类旗舰店'
    const switcher=await openShops(page,'performance',controller.signal,()=>{},mode==='otherStore'?current:base)
    const identity=mode==='same'?null:await switcher.select(mode==='otherStore'?current:base)
    if (mode==='popup') {
      const popup={...page,url:()=>'https://qianchuan.jinritemai.com/home?aavid=18',evaluate:async()=>({name:'其他账户',account:'18'})}
      await assert.rejects(identity.verify(popup),/已切换/)
    }
    if (mode==='cancel') controller.abort()
    if (mode==='manualChange') {current='其他账户';account='19'}
    if (mode==='wrongName') current='陌生账户'
    held=true
    if(['manualChange','wrongId','wrongName','menuGone','popup'].includes(mode)) {
      await assert.rejects(switcher.restore(),e=>e.code==='QIANCHUAN_RESTORE_FAILED' && /切回/.test(e.message))
      assert.deepEqual(chosen,mode==='wrongId'?[live,base]:[live])
    } else {
      await switcher.restore()
      assert.equal(current,mode==='otherStore'?'示例鞋类旗舰店':base)
      assert.equal(account,'11')
      assert.deepEqual(chosen,mode==='alreadyLive'?[base]:['cancel','slowRestore'].includes(mode)?[live,base]:[])
    }
  })
}
