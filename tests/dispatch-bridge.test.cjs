const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { guardDispatch } = require('../electron/collector/entry.cjs')

test('千川拦截带参数的本地唤起，不影响正常 iframe 或其他属性', () => {
  const window = {}
  class Frame {
    set src(value) { this.address = value }
    setAttribute(name,value) { this[name.toLowerCase() === 'src' ? 'address' : name] = value }
  }
  const guard = vm.runInNewContext('(' + guardDispatch + ')', {
    window, top:window, location:new URL('https://qianchuan.jinritemai.com/overall-prom'),
    HTMLIFrameElement: Frame, URL,
  })
  guard()
  guard()
  const f = new Frame()
  for (const url of ['bytedance://dispatch_message/', 'bytedance://dispatch_message?x=1',
    ' ByTeDaNcE://dispatch_message/?version=1#details']) {
    f.src = url
    assert.equal(f.address, undefined)
    f.setAttribute('SRC', url)
    assert.equal(f.address, undefined)
  }
  f.setAttribute('title', 'bytedance://dispatch_message/')
  assert.equal(f.title, 'bytedance://dispatch_message/')
  f.src = 'https://example.org/?next=bytedance://dispatch_message/'
  assert.match(f.address, /^https:/)
  f.setAttribute('src', '/auth')
  assert.equal(f.address, '/auth')
})

test('店铺会话阻止本机桥接和回环请求，保留正常 HTTPS 与 WSS 资源', () => {
  const { isLocalBridge } = require('../electron/main/browser/navigation.ts')
  for (const url of ['bytedance://dispatch_message/?id=1','http://127.0.0.1:5000/',
    'https://localhost:2888/','http://127.1/','ws://[::1]/','wss://a.localhost./']) {
    assert.equal(isLocalBridge(url),true,url)
  }
  for (const url of ['https://qianchuan.jinritemai.com/home','https://cdn.example.com/file',
    'https://example.org/?url=http://localhost:80','wss://sso.douyin.com','about:blank']) {
    assert.equal(isLocalBridge(url),false,url)
  }
})
