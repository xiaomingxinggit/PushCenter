import { test, before, after } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { createLocalService } from '../electron/main/local-service.ts'
import { LocalStore } from '../electron/main/local-store.ts'
import { DingTalkRun } from '../electron/main/dingtalk-run.ts'
import type { DingTalkStatus } from '../src/center/dingtalk-status.ts'
import { openDingTalkBatch } from '../electron/main/dingtalk-batch.ts'
import { DeliveryUncertain, StudioGroupBlocked } from '../electron/main/dingtalk.ts'

const win = {skip:process.platform!=='win32'}
let dir:string, exe:string
before(()=>{
  if (win.skip) return
  dir=mkdtempSync(join(tmpdir(),'pc-ding-batch-'))
  exe=join(dir,'mock.exe')
  execFileSync(join(process.env.SystemRoot!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
    ['/nologo','/platform:x64','/codepage:65001','/utf8output','/out:'+exe,
      join('native','ContactMatch.cs'),join('native','DeliveryBatch.cs'),join('tests','DeliveryBatchTests.cs')],{windowsHide:true,stdio:'inherit'})
})
after(()=>{if (dir) rmSync(dir,{recursive:true,force:true,maxRetries:4})})
const id='cc'.repeat(16), filename='抖店-日报.png'
const person = (nickname:string)=>({nickname,realName:'样本',role:'主管',department:'示例公司-运营'})
const group = (name:string)=>({name,organization:'示例公司',members:12,confidential:false})

test('停止请求未实际拦下发送时保留真实失败原因，还原阶段拒绝停止',()=>{
  const run=new DingTalkRun('one',2,'manual')
  assert.equal(run.stop('one'),true)
  const result={submitted:0,error:'身份不符'}
  run.finish(result)
  assert.deepEqual(result,{submitted:0,error:'身份不符'})
  assert.equal(run.view().state,'failed')
  const restoring=new DingTalkRun('two',1,'scheduled')
  restoring.stage('restore')
  assert.equal(restoring.stop('two'),false)
})

test('启动失败立即返回可读错误，禁止在同一批次中重启或降级发送',win,async t=>{
  const session=openDingTalkBatch(join(dir,'missing.exe'),id,filename,()=>{},()=>{},1200)
  t.after(()=>session.close())
  await assert.rejects(session.send(person('测试')),/启动/)
  await assert.rejects(session.send(person('测试')),/结束/)
})

test('完整服务逐项驱动原生协议，搜索时可停止，结果不明时防重保留至重启后',win,async t=>{
  const appData=mkdtempSync(join(dir,'local-'))
  const groups=[group('第二位'),group('中断'),group('异名群')]
  const contacts=[person('第一位'),{...person('慢速'),realName:'慢速样本'}]
  const db=await LocalStore.open(join(appData,'PushCenter'))
  for (const contact of contacts) db.saveContact(contact)
  for (const chat of groups) db.saveGroup(chat)
  db.close()
  let starts=0
  const config={appDir:process.cwd(),appData,temp:appData,scheduleDir:appData,native:exe,
    onAutomation:()=>{starts++},capture:async()=>Buffer.from('合成图片'),openFolder:async()=>{}}
  let service=await createLocalService(config)
  t.after(()=>service.close())
  const call=(key:string,arg:unknown=null)=>service.actions.get('center:'+key)!(arg)
  const status=()=>call('dingtalk-status') as Promise<DingTalkStatus>
  const html=`<!DOCTYPE html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/><title>主播业绩日报 2026-06-16</title></head><body><article class="pc-report"><h1>主播业绩日报</h1><time dateTime="2026-06-16">2026.06.16<span>周二</span></time><div class="pc-ratio"></div><div class="pc-bars"></div><section class="pc-section pc-people"><div class="pc-person">模拟</div></section></article></body></html>`
  function send(people:number[],chats:number[],batchId=randomUUID()) {
    return call('send-dingtalk',{kind:'studio',period:'day',date:'2026-06-16',name:'主播业绩日报_2026-06-16.html',
      bytes:Buffer.from(html),images:[{kind:'studio',html}],contacts:people.map(i=>contacts[i]),
      groups:chats.map(i=>groups[i]),formats:['studio'],batchId}) as Promise<import('../src/runtime.ts').BatchResult>
  }
  assert.deepEqual(await send([0],[0]),{submitted:2})
  const completed=await status()
  assert.equal(completed.state,'completed')
  assert.equal(starts,1)
  for(const step of ['search','verify','prepare','paste','submit','restore'] as const) assert.ok(step in completed.timings)
  const batchId=randomUUID()
  const slow=send([1],[1],batchId)
  for(let i=0;i<160;i++) {
    if ((await status()).stage==='search') break
    await pause(15)
  }
  assert.equal(await call('stop-dingtalk',batchId),true)
  assert.equal((await slow).stopped,true)
  assert.equal((await status()).submitted,0)
  assert.match((await send([],[1])).error!,/待核实/)
  assert.equal((await status()).state,'uncertain')
  for(let i=0;i<2;i++) {
    const blocked=await send([],[2])
    assert.match(blocked.error!,/同名/)
    assert.equal(blocked.blocked,true)
  }
  await service.close()
  service=await createLocalService(config)
  for(const i of [0,1]) assert.match((await send([],[i])).error!,/重复/)
  assert.equal(starts,5)
})

test('同一原生进程逐项处理个人和群，不预先发送后一个目标的字段，按门控顺序检查',win,async t=>{
  const events:string[]=[]
  const session=openDingTalkBatch(exe,id,filename,stage=>events.push(stage),()=>{events.push('检查')})
  t.after(()=>session.close())
  await session.send(person('第一位'))
  await session.send(group('第二位'))
  assert.deepEqual(events,['search','verify','prepare','检查','paste','检查','submit','检查',
    'search','verify','prepare','检查','paste','检查','submit','检查'])
  await session.close()
  await assert.rejects(session.send(person('第三位')),/结束/)
})

test('批次第一项成功后下一项同名阻断允许撤销群占位，前一项标记不干扰判断',win,async t=>{
  const session=openDingTalkBatch(exe,id,filename,()=>{},()=>{})
  t.after(()=>session.close())
  await session.send(person('第一位'))
  await assert.rejects(session.send(group('异名群')),StudioGroupBlocked)
  await assert.rejects(session.send(person('第三位')),/结束/)
})

test('提交后中断或缺少逐项确认均标成待核实，禁止继续和重试',win,async()=>{
  for (const name of ['中断','缺失确认','提前确认','重复回执','超时后回执']) {
    const session=openDingTalkBatch(exe,id,filename,()=>{},()=>{})
    try {
      await assert.rejects(session.send(group(name)),DeliveryUncertain)
      await assert.rejects(session.send(person('下一位')),/结束/)
    } finally {await session.close()}
  }
})

test('群核验出现互相矛盾的回执时不得允许复制或提交',win,async t=>{
  const session=openDingTalkBatch(exe,id,filename,()=>{},()=>assert.fail('不应放行'))
  t.after(()=>session.close())
  await assert.rejects(session.send(group('矛盾回执')),/步骤异常/)
})

test('原生软超时即使同时出现阻断标记也不能撤销群防重',win,async t=>{
  const session=openDingTalkBatch(exe,id,filename,()=>{},()=>{})
  t.after(()=>session.close())
  await assert.rejects(session.send(group('软超时')),error=>error instanceof Error &&
    !(error instanceof StudioGroupBlocked) && /超时/.test(error.message))
})

test('在复制、粘贴或点击之前均可停止，不会放行下一步，保留原停止原因',win,async()=>{
  for (const stop of ['prepare','paste','submit']) {
    let current=''
    const session=openDingTalkBatch(exe,id,filename,s=>{current=s},()=>{
      if(current===stop) throw new Error('已撤销本次授权')
    })
    try {
      await assert.rejects(session.send(person('小张')),/已撤销本次授权/)
      assert.equal(current,stop)
    } finally {await session.close()}
  }
})

test('助手卡住时单独限制本目标，超时后不允许继续，也不撤销群防重',win,async t=>{
  const session=openDingTalkBatch(exe,id,filename,()=>{},()=>{},600)
  t.after(()=>session.close())
  await assert.rejects(session.send(group('超时')),error=>error instanceof Error &&
    !(error instanceof StudioGroupBlocked) && /超时/.test(error.message))
  await assert.rejects(session.send(person('下一位')),/结束/)
})

test('原生助手拒绝序号跳跃、越过粘贴时机以及输入中断',win,()=>{
  const fields='CONTACT 1\n小张\n样本\n主管\n示例公司-运营\n'
  for(const input of [fields.replace('CONTACT 1','CONTACT 2'),fields,fields+'CONTINUE 1 submit\n',
    fields+'CONTINUE 1 prepare\nCONTINUE 2 paste\n']){
    const run=spawnSync(exe,['send-batch',id,filename],{windowsHide:true,input,encoding:'utf8',timeout:5000})
    assert.equal(run.status,1)
    assert.doesNotMatch(run.stdout,/SUBMITTING/)
  }
})
