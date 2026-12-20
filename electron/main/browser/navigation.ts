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

// URL 层检查无法拦截解析到内网的域名。用当前临时会话的解析器逐个检查跳转、嵌入资源和连接。
export async function allowRequest(store:Session,href:string,main:boolean) {
  if (href==='about:blank' || (!main && /^(?:data|blob):/.test(href))) return true
  const url=publicUrl(main ? href : href.replace(/^wss:/,'https:'))
  if (!url) return false
  try {
    const {endpoints}=await store.resolveHost(url.hostname)
    return endpoints.length>0 && endpoints.every(endpoint=>publicAddress(endpoint.address))
  } catch {return false}
}
