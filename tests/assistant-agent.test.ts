import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {AgentTask} from '../electron/main/browser/agent.ts'
import type {AgentTool} from '../electron/main/browser/agent-types.ts'

function call(id='a',params:unknown={n:1},name='step') {
  return {role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(params)}}]}
}
function fixture(run:AgentTool['run']) {
  const controller=new AbortController()
  const task=new AgentTask(randomUUID(),controller)
  const tools:AgentTool[]=[{name:'step',description:'执行步骤',properties:{n:{type:'integer',minimum:1}},required:['n'],run}]
  let index=0
  const records:unknown[][]=[]
  const start=(...messages:unknown[])=>task.execute('执行任务',tools,async history=>{
    records.push(structuredClone(history))
    return messages[index++]
  },controller.signal)
  return {task,start,records,id:task.view().id}
}

test('单任务多轮执行，调用参数、回执和历史严格配对', async()=>{
  const steps:unknown[]=[]
  const {task,start,records}=fixture(async args=>{steps.push(args.n);return {结果:args.n}})
  const answer=await start(call(),call('b',{n:2}),{content:'处理完毕'})
  assert.deepEqual(steps,[1,2])
  assert.equal(answer.text,'处理完毕')
  assert.deepEqual(records[2].at(-1),{role:'tool',tool_call_id:'b',content:JSON.stringify({结果:2})})
  assert.equal(task.view().state,'completed')
  assert.equal(task.view().step,2)
})

function gate() {
  let resolve!:()=>void
  const promise=new Promise<void>(done=>{resolve=done})
  return {promise,resolve}
}

test('暂停在下一操作前生效，拒绝过期确认，只有当前确认可放行一次',async()=>{
  const pending=gate()
  const ready=gate()
  let actions=0
  const {task,start,id}=fixture(async(_,ctx)=>{
    ready.resolve()
    await pending.promise
    await ctx.checkpoint()
    await ctx.confirm('确认操作','测试按钮')
    actions++
    return true
  })
  const answer=start(call(),{content:'成功'})
  await ready.promise
  assert.equal(task.control({id:'other',action:'pause'}),false)
  assert.ok(task.control({id,action:'pause'}))
  pending.resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(task.view().state,'paused')
  assert.ok(task.control({id,action:'resume'}))
  await new Promise(resolve=>setImmediate(resolve))
  const confirmationId=task.view().confirmation?.id
  assert.ok(confirmationId)
  assert.equal(task.control({id,action:'approve',confirmationId:'stale'}),false)
  assert.equal(actions,0)
  assert.ok(task.control({id,action:'approve',confirmationId}))
  assert.equal(task.control({id,action:'approve',confirmationId}),false)
  await answer
  assert.equal(actions,1)
})

for(const action of ['reject','cancel'] as const) test('等待用户确认时结束任务 '+action,async()=>{
  const {task,start,id}=fixture(async(_,ctx)=>{await ctx.confirm('确认','按钮');assert.fail()})
  const answer=start(call(),{content:'完成'})
  await new Promise(resolve=>setImmediate(resolve))
  const confirmationId=task.view().confirmation?.id
  assert.ok(confirmationId)
  assert.ok(task.control({id,action,confirmationId}))
  await assert.rejects(answer,/取消|拒绝|停止/)
  assert.equal(task.view().state,'cancelled')
  assert.equal(task.control({id,action:'approve',confirmationId}),false)
})

test('拒绝工具注入、多余参数、无效编号、重复调用编号和过多步骤',async()=>{
  for(const item of [call('',{}),call('a',{n:0}),call('a',{n:1,extra:'unsafe'}),call('a',{n:1},'__proto__'),call('a',{n:1},'browser_eval')]){
    const {task,start}=fixture(async()=>assert.fail('不能执行'))
    await assert.rejects(start(item),/工具|参数|指令/)
    assert.equal(task.view().state,'failed')
  }
  let count=0
  const {start}=fixture(async()=>++count)
  await assert.rejects(start(call(),call()),/重复|指令/)
  assert.equal(count,1)
  const limited=fixture(async args=>args)
  await assert.rejects(limited.start(...Array.from({length:60},(_,i)=>call('a'+i,{n:i+1}))),/上限/)
})

test('模型在同轮给出的多个操作要先整组核实再串行执行',async()=>{
  const invalid=fixture(async()=>assert.fail('不能提前执行第一项'))
  await assert.rejects(invalid.start({content:'',tool_calls:[...call().tool_calls,...call('b',{n:0}).tool_calls]}),/工具|参数/)
  const actions:unknown[]=[]
  const {start,records}=fixture(async args=>{actions.push(args.n);return true})
  await start({content:'',tool_calls:[...call().tool_calls,...call('b',{n:2}).tool_calls]},{content:'已处理'})
  assert.deepEqual(actions,[1,2])
  assert.equal(records[1].length,3)
})
