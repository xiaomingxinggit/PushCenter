const test = require('node:test')
const assert = require('node:assert/strict')
const { openShops } = require('../electron/collector/shop.cjs')
const { enterFromDoudian } = require('../electron/collector/entry.cjs')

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

for (const flaky of [false, true]) test(flaky ? '切店浮层消失时重新核对账户再重试' :
  '女鞋使用直播账号，完成后不再切回原店', async () => {
  let attempts = 0
  const stores = ['示例鞋类旗舰店', '示例女鞋旗舰店-6']
  const origin = 'https://qianchuan.jinritemai.com'
  let current = 0
  let url = origin + '/overall-prom/detail?aavid=11&adId=22'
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
      async evaluate() {}, async hover() {},
      async click() {
        if (!this.target) return
        targets.push(this.target)
        current = stores.indexOf(this.target)
        url = origin + '/home?aavid=' + (current + 11)
      },
    }),
  }
  const shops = await openShops(page, 'performance', new AbortController().signal, () => {})
  const identity = await shops.select('示例女鞋旗舰店')
  assert.equal(identity.account, '12')
  url = origin + '/overall-prom/detail?aavid=12&adId=33'
  assert.equal(shops.restore, undefined)
  assert.equal(current, 1)
  assert.deepEqual(targets, [stores[1]])
  if (flaky) assert.equal(attempts, 2)
})
