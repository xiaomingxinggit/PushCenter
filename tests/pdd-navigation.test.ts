import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Session} from 'electron'
import {allowRequest,requestBlockReason} from '../electron/main/browser/navigation.ts'

const home='https://mms.pinduoduo.com/home/'
function resolver(...addresses:string[]) {
  return {resolveHost:async()=>({endpoints:addresses.map(address=>({address}))})} as unknown as Session
}

test('推广概览可在拼多多会话打开，仍限定 HTTPS 域名并拒绝内网解析',async()=>{
  const overview='https://yingxiao.pinduoduo.com/mains/promotionOverview'
  const proxy=resolver('198.18.0.41','2001:2::41')
  assert.equal(await allowRequest(proxy,overview,true,'pdd'),true)
  assert.equal(await allowRequest(resolver('8.8.8.8'),overview+'?from=home',true,'pdd'),true)
  assert.equal(await allowRequest(proxy,overview,true),false)
  assert.equal(await allowRequest(resolver('198.18.0.41','127.0.0.1'),overview,true,'pdd'),false)
  for (const url of ['http://yingxiao.pinduoduo.com/', 'https://yingxiao.pinduoduo.com:8080/',
    'https://yingxiao.pinduoduo.com.example.org/', 'https://other.pinduoduo.com/']) {
    assert.equal(await allowRequest(resolver('8.8.8.8'),url,true,'pdd'),false)
  }
})

test('首页区分网址、跳转、解析失败与地址拦截，错误原因不泄露网址参数或地址',async()=>{
  const dns=resolver()
  const failed={resolveHost:async()=>{throw new Error('private')}} as unknown as Session
  const deny=(store:Session,url=home)=>requestBlockReason(store,url,true,'pdd')
  assert.equal(await deny(dns,'http://mms.pinduoduo.com/'),'网址不符合 HTTPS 要求')
  assert.equal(await deny(dns,'https://example.org/login?private=1'),'目标不在商家后台域名范围内')
  assert.equal(await deny(failed),'域名解析失败')
  assert.equal(await deny(dns),'域名解析没有返回地址')
  assert.equal(await deny(resolver('2001:2::bc')),'代理 IPv6 地址缺少对应的代理 IPv4 地址')
  assert.equal(await deny(resolver('2001:2::bc','127.0.0.1')),'解析结果包含受限的 IPv4 地址')
  assert.equal(await deny(resolver('198.18.0.35','fd00::1')),'解析结果包含受限的 IPv6 地址')
  assert.equal(await deny(resolver('198.18.0.35','2001:2::bc')),undefined)
})

test('拼多多专用会话识别同一次代理解析中的 IPv4 与 IPv6 虚拟地址',async()=>{
  const paired=resolver('198.18.0.35','2001:2::bc')
  assert.equal(await allowRequest(paired,home,true,'pdd'),true)
  assert.equal(await allowRequest(paired,'https://passport.pinduoduo.com/',true,'pdd'),true)
  assert.equal(await allowRequest(paired,'https://static.pddpic.com/a.js',false,'pdd'),true)
  assert.equal(await allowRequest(paired,home,true),false)
  assert.equal(await allowRequest(paired,'https://example.org/',false,'pdd'),false)
  assert.equal(await allowRequest(resolver('2001:2::bc'),home,true,'pdd'),false)
  for (const ip of ['::1','fd00::42','fe80::1','2001:2:1::1','2001:db8::1','::ffff:127.0.0.1','192.168.0.2']) {
    assert.equal(await allowRequest(resolver('198.18.0.1','2001:2::1',ip),home,true,'pdd'),false)
  }
})

test('独立浏览保留内网限制，拼多多专用页兼容代理虚拟地址',async()=>{
  const proxy=resolver('198.18.1.24','198.19.0.8')
  assert.equal(await allowRequest(proxy,home,true),false)
  assert.equal(await allowRequest(proxy,home,true,'pdd'),true)
  assert.equal(await allowRequest(proxy,'https://static.pddpic.com/a.js',false,'pdd'),true)
  assert.equal(await allowRequest(proxy,'https://static.pddpic.com/a.js',true,'pdd'),false)
  assert.equal(await allowRequest(proxy,'https://mms.pinduoduo.com.example.org/',false,'pdd'),false)
  assert.equal(await allowRequest(resolver('8.8.8.8'),'https://example.org/',true,'pdd'),false)
  for (const url of ['http://mms.pinduoduo.com','https://mms.pinduoduo.com:8080','https://198.18.1.24','https://user@mms.pinduoduo.com/']) {
    assert.equal(await allowRequest(proxy,url,true,'pdd'),false)
  }
  for (const ip of ['127.0.0.1','192.168.0.2','10.0.0.2','169.254.169.254','::1','fd00::1','::ffff:127.0.0.1']) {
    assert.equal(await allowRequest(resolver(ip,'198.18.1.24'),home,true,'pdd'),false)
  }
  assert.equal(await allowRequest(resolver(),home,true,'pdd'),false)
})
