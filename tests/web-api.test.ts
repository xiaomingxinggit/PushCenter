import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { webApi } from '../web/api.ts'

test('本机接口只执行同源带会话的固定操作，拒绝跨站、重放旧会话和错误输入', async t => {
  let runs = 0
  const methods = new Map<string, (arg: unknown) => Promise<unknown>>([
    ['roi:status', async () => ({ state:'idle' })],
    ['roi:collect', async () => { runs++; return true }],
    ['roi:saved', async () => ({bytes:new Uint8Array([1,2,3])})],
    ['center:save-pictures', async (request: unknown) => Buffer.from((request as { bytes: Uint8Array }).bytes).toString()],
  ])
  const api = webApi(methods)
  const server = createServer((req,res)=>void api.handle(req,res,()=>{res.statusCode=404;res.end()}))
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(async()=>{server.close();await once(server,'close')})
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const headers = { origin, 'content-type':'application/json', 'x-pushcenter':api.token }
  const call = (name: string, extra = {}, body='null') => fetch(origin+'/api/'+name,{method:'POST', headers:{...headers,...extra},body})
  assert.equal((await fetch(origin+'/api/roi/collect')).status,405)
  assert.equal((await call('roi/collect',{origin:'https://foreign.example'})).status,403)
  assert.equal((await call('roi/collect',{'x-pushcenter':'old'})).status,403)
  assert.equal((await call('roi/collect',{'content-type':'text/plain'})).status,415)
  assert.equal((await call('roi/collect',{},'{')).status,400)
  assert.equal((await call('roi/collect',{},'x'.repeat(70000))).status,413)
  assert.equal((await call('roi/unknown')).status,404)
  assert.equal(runs,0)
  const result=await call('roi/collect')
  assert.equal(result.status,200)
  assert.equal(runs,1)
  assert.equal(result.headers.get('cache-control'),'no-store')
  assert.equal(result.headers.get('access-control-allow-origin'),null)
  assert.equal((await (await call('roi/saved')).json()).data.bytes,'AQID')
  const render=await call('center/save-pictures',{},JSON.stringify({html:'报告'}))
  assert.equal((await render.json()).data,'报告')
})
