import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ScheduleResult } from '../src/modules/host-performance/runtime.ts'

type Actions = Map<string, (arg: unknown) => Promise<unknown>>

function reply(res: ServerResponse, code: number, result: unknown) {
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'})
  res.end(JSON.stringify(result))
}

async function readBody(req: IncomingMessage, limit: number) {
  if (Number(req.headers['content-length']) > limit) { req.resume(); return undefined }
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length
    if (size > limit) { req.resume(); return undefined }
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

export function webApi(actions: Actions) {
  const token = randomBytes(32).toString('hex')
  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const host = '127.0.0.1:' + req.socket.localPort
    const { headers } = req
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    const url = req.url ?? ''
    if (headers.host !== host || (headers.origin && headers.origin !== 'http://' + host)) {
      return reply(res,403,{error:'只允许本机页面访问。'})
    }
    if (!url.startsWith('/api/')) return next()
    if (req.method !== 'POST') return reply(res,405,{error:'本机接口只接受 POST。'})
    if (headers.origin !== 'http://' + host || headers['x-pushcenter'] !== token ||
      (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin')) {
      return reply(res,403,{error:'本机连接已失效，请刷新页面。'})
    }
    if (headers['content-type']?.split(';')[0] !== 'application/json') return reply(res,415,{error:'请求格式不支持。'})
    const route = /^\/api\/([a-z]+)\/([a-z-]+)$/.exec(url)
    const key = route && route[1] + ':' + route[2]
    const run = key && actions.get(key)
    if (!run) return reply(res,404,{error:'未知操作。'})
    const preview = key === 'center:save-pictures' || key === 'center:preview-picture' || key === 'center:prepare-dingtalk' ||
      key === 'center:send-dingtalk' || key === 'center:send-studio-group'
    const screenshot = key === 'center:recognize-screenshot'
    let input: unknown
    try {
      input = await readBody(req,preview ? 16 * 1024 * 1024 : screenshot ? 12 * 1024 * 1024 : key==='pdd:import' ? 2 * 1024 * 1024 : 64 * 1024)
      if (input === undefined) return reply(res,413,{error:'请求过大。'})
      if (screenshot) {
        if (typeof input !== 'string' || !input) throw new Error()
        const png = Buffer.from(input,'base64')
        if (png.length > 8 * 1024 * 1024 || png.toString('base64') !== input) throw new Error()
        input = png
      }
      if (preview) {
        const { html, ...rest } = input as { html: string }
        if (typeof html !== 'string') throw new Error()
        input = { ...rest, bytes: Buffer.from(html) }
      }
    } catch { return reply(res,400,{error:'请求内容无效。'}) }
    try {
      let data = await run(input)
      if (key==='center:preview-picture' && data instanceof Uint8Array) data=Buffer.from(data).toString('base64')
      if (data && (key === 'roi:saved' || key === 'roi:sync')) {
        const { bytes, shifts, downloadedAt, sameContent } = data as ScheduleResult
        data = { bytes: Buffer.from(bytes).toString('base64'), shifts, downloadedAt, sameContent }
      }
      reply(res,200,{data})
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const safe = /^[\u4e00-\u9fff]/.test(message) && !/https?:|[\\\r\n]/i.test(message)
      reply(res,409,{error:safe ? message : '操作失败，请检查本机服务与数据目录。'})
    }
  }
  return { token, handle }
}
