import { BlockList, isIP } from 'node:net'
import type { Session } from 'electron'

const denied=new BlockList()
for (const [network,prefix] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3],
] as const) denied.addSubnet(network,prefix)
for (const [network,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const) {
  denied.addSubnet(network,prefix,'ipv6')
}

function publicAddress(address:string) {
  if (isIP(address)===4) return !denied.check(address)
  return isIP(address)===6 && /^[23]/.test(address) && !denied.check(address,'ipv6')
}

// 只接受 HTTPS 域名，拒绝直接 IP、内网主机、用户信息和自定义端口。
export function publicUrl(value:unknown,allowBare=false) {
  if (typeof value!=='string' || value.length>4096) return
  const input=value.trim()
  if (!input || /[\\\x00-\x1f\x7f]/.test(input)) return
  const raw=allowBare && !/^[a-z][a-z0-9+.-]*:/i.test(input) ? 'https://'+input : input
  if (!/^https:\/\/[^/]/i.test(raw)) return
  const url=URL.parse(raw)
  if (!url || url.protocol!=='https:' || url.username || url.password || url.port) return
  const name=url.hostname
  if (name.length>253 || !name.includes('.') || isIP(name) ||
    /\.(?:local|localhost|internal|intranet|home|lan|arpa|onion)$/i.test(name) ||
    !name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return
  return url
}

export function displayUrl(href:string) {
  const url=URL.parse(href)
  return url?.protocol==='https:' ? url.origin+url.pathname : ''
}

// 店铺的网页、子框架和网络资源均不需要唤起本机应用或连接回环服务。
export function isLocalBridge(href:string) {
  const url=URL.parse(href)
  if (!url) return false
  if (url.protocol==='bytedance:') return true
  if (!/^(?:https?|wss?):$/.test(url.protocol)) return false
  const host=url.hostname.replace(/\.$/,'')
  return /(^|\.)localhost$/.test(host) || /^127\./.test(host) && isIP(host)===4 ||
    host==='0.0.0.0' || host==='[::]' || host==='[::1]' || /^\[::ffff:7f[\da-f]{2}:/.test(host)
}

export const pddHome='https://mms.pinduoduo.com/home/'
export function merchantPage(url:URL) {
  return url.origin==='https://mms.pinduoduo.com' || url.origin==='https://passport.pinduoduo.com' ||
    url.origin==='https://yingxiao.pinduoduo.com'
}

// 代理的虚拟地址仅在隔离的拼多多会话、指定域名及 HTTPS 校验均成立时可用。
// 普通浏览仍拒绝该网段。混有本机或内网解析结果时整次拒绝。
const virtualAddresses=new BlockList()
virtualAddresses.addSubnet('198.18.0.0',15)
virtualAddresses.addSubnet('2001:2::',48,'ipv6')
// 仅返回固定原因，避免把原网址、解析结果或会话信息带到错误提示里。
export async function requestBlockReason(store:Session,href:string,main:boolean,site?:'pdd') {
  if (href==='about:blank' || (!main && /^(?:data|blob):/.test(href))) return
  const url=publicUrl(main ? href : href.replace(/^wss:/,'https:'))
  if (!url) return '网址不符合 HTTPS 要求'
  if (site==='pdd' && main && !merchantPage(url)) return '目标不在商家后台域名范围内'
  const virtual=site==='pdd' && (merchantPage(url) || (!main &&
    /(^|\.)(pinduoduo\.com|pddpic\.com|pddstatic\.com|yangkeduo\.com)$/.test(url.hostname)))
  try {
    const {endpoints}=await store.resolveHost(url.hostname)
    if (!endpoints.length) return '域名解析没有返回地址'
    let proxy4=false,proxy6=false
    for (const {address} of endpoints) {
      if (publicAddress(address)) continue
      const family=isIP(address)
      if (virtual && family===4 && virtualAddresses.check(address)) proxy4=true
      else if (virtual && family===6 && /^2001:/i.test(address) && !address.includes('%') &&
        virtualAddresses.check(address,'ipv6')) proxy6=true
      else if (family===4) return '解析结果包含受限的 IPv4 地址'
      else if (family===6) return '解析结果包含受限的 IPv6 地址'
      else return '域名解析返回了无效地址'
    }
    // 同次解析的地址顺序不固定。仅在代理 IPv4 也存在时接受配套的 IPv6。
    if (proxy6 && !proxy4) return '代理 IPv6 地址缺少对应的代理 IPv4 地址'
  } catch {return '域名解析失败'}
}

export async function allowRequest(store:Session,href:string,main:boolean,site?:'pdd') {
  return (await requestBlockReason(store,href,main,site))===undefined
}
