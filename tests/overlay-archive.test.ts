import {test,type TestContext} from 'node:test'
import {strict as assert} from 'node:assert'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {OverlayArchive, type OverlayAnalyzer} from '../electron/main/browser/overlay-archive.ts'

function fixture(t:TestContext,model:OverlayAnalyzer,timeout=4000) {
  const dir=mkdtempSync(join(tmpdir(),'pc-overlay-'))
  const archive=new OverlayArchive(dir,model,timeout)
  t.after(()=>{archive.close();rmSync(dir,{recursive:true,force:true,maxRetries:4})})
  return {dir,archive}
}
const page={site:'qianchuan.jinritemai.com',source:'live'} as const
function sample() {
  return {id:randomUUID(),kind:'dialog',guard:'none',text:'新功能上线',buttons:['关闭','查看详情'],
    safeClose:[0],removable:true,hasMask:true,width:380,height:270}
}
test('必须先持久归档再分析并回填结果，相同弹窗再次出现仍要独立留样',async t=>{
  const steps:string[]=[]
  const {dir,archive}=fixture(t,async input=>{
    const db=new DatabaseSync(join(dir,'overlay-samples.sqlite'),{readOnly:true})
    try {
      const row=db.prepare('select * from overlay_samples order by id desc limit 1').get()
      assert.equal(row?.analysis,'pending')
      assert.equal(row?.outcome,'pending')
      assert.equal(row?.text,'新功能上线')
      steps.push(input.kind)
      return {action:'click',button:0,category:'notice'}
    } finally {db.close()}
  })
  const first=sample()
  const a=await archive.detect(page,first)
  assert.equal(a.action,'click')
  assert.equal(a.button,0)
  assert.equal(archive.finish({...a,id:'other',outcome:'closed'}),false)
  assert.equal(archive.finish({...a,id:first.id,outcome:'closed'}),true)
  assert.equal(archive.finish({...a,id:first.id,outcome:'failed'}),false)
  await assert.rejects(archive.detect(page,first),/重复/)
  const b=await archive.detect(page,sample())
  assert.notEqual(a.sampleId,b.sampleId)
  assert.deepEqual(steps,['dialog','dialog'])
  assert.equal(archive.list().total,2)
  assert.equal(archive.list(b.sampleId).samples[0].outcome,'closed')
  archive.close()
  const next=new OverlayArchive(dir,async()=>null)
  try {
    const [incomplete,done]=next.list().samples
    assert.equal(incomplete.outcome,'interrupted')
    assert.equal(done.analysis,'ai')
    assert.equal(done.outcome,'closed')
  } finally {next.close()}
})

test('受保护页面只留类型和状态，分析和存档均不含敏感值，模型不能替用户确认',async t=>{
  const calls:unknown[]=[]
  const {archive}=fixture(t,async input=>{calls.push(input);return {action:'remove',category:'notice'}})
  for (const guard of ['auth','form','business','loading']) {
    assert.equal((await archive.detect(page,{...sample(),guard,text:'我的账号 13900000000',buttons:['确认删除订单']})).action,'keep')
  }
  for (const text of ['请完成授权登录','请输入验证码','确认删除订单','支付 100 元','请切换账户','token=abc-synthetic-secret',
    '公告 私钥 abcdefghijk','活动 /r?code=abcd']) {
    assert.equal((await archive.detect(page,{...sample(),text})).action,'keep')
  }
  assert.equal(calls.length,12)
  assert.doesNotMatch(JSON.stringify([archive.list(),calls]),/我的账号|13900000000|确认删除|授权登录|验证码|100 元|请切换|synthetic-secret|abcdefghijk|code=abcd/)
})

test('同时弹出多份遮罩也先全部写入，随后排队逐份独立分析',async t=>{
  let analyzed=0,active=0,peak=0
  const {archive}=fixture(t,async()=>{
    analyzed++;active++;peak=Math.max(peak,active)
    await new Promise(resolve=>setTimeout(resolve,25))
    active--
    return {action:'keep',category:'notice'}
  })
  const pending=Array.from({length:15},()=>archive.detect(page,sample()))
  assert.equal(archive.list().total,15)
  await Promise.all(pending)
  assert.equal(analyzed,15)
  assert.ok(peak<=6)
  assert.ok(archive.list().samples.every(s=>s.analysis==='ai'))
})

test('滑块与拼图独立保护，即使被误标为普通通知也不允许分析端点按或移除',async t=>{
  const seen:unknown[]=[]
  const {archive}=fixture(t,async input=>{
    seen.push(input)
    return {action:'remove',category:'notice'}
  })
  for (const text of ['拖动滑块完成拼图','请将拼图拖到对应位置','Slide to verify','Drag the slider to complete the puzzle']) {
    const raw={...sample(),text}
    const decision=await archive.detect(page,raw)
    assert.equal(decision.action,'keep')
    assert.equal(archive.list().samples[0].guard,'auth')
    assert.equal(archive.list().samples[0].text,'')
    assert.deepEqual(archive.list().samples[0].buttons,[])
  }
  assert.doesNotMatch(JSON.stringify(seen),/滑块|拼图|slider|verify|关闭|查看详情/)
})

test('模型不能通过伪造按钮、未知字段、非 JSON 或业务标签扩大权限',async t=>{
  for (const value of [{action:'click',button:1,category:'notice'},{action:'remove',category:'business'},
    {action:'click',button:0,category:'notice',script:'alert(1)'},'点击确定',{}]) {
    const {archive}=fixture(t,async()=>value)
    const decision=await archive.detect(page,{...sample(),removable:false,safeClose:[]})
    assert.equal(decision.action,'keep')
  }
  const {archive}=fixture(t,async()=>({action:'click',button:0,category:'notice'}))
  assert.equal((await archive.detect(page,{...sample(),buttons:['立即支付']})).action,'keep')
})

test('离线和限时回退只清理可确认的通知，AI 明确保留时不清理',async t=>{
  const {archive}=fixture(t,async()=>null)
  assert.equal((await archive.detect(page,sample())).action,'click')
  assert.equal((await archive.detect(page,{...sample(),guard:'unknown'})).action,'keep')
  assert.equal(archive.list().samples[0].analysis,'offline')
  const stuck=fixture(t,()=>new Promise(()=>{}),40).archive
  const mask=await stuck.detect(page,{...sample(),kind:'mask',text:'',buttons:[],safeClose:[]})
  assert.equal(mask.action,'remove')
  assert.equal(stuck.list().samples[0].analysis,'timeout')
  const keep=fixture(t,async()=>({action:'keep',category:'unknown'})).archive
  assert.equal((await keep.detect(page,sample())).action,'keep')
})

test('取消或无效入参不能在新页面执行，写入失败时不能调用模型',async t=>{
  let calls=0
  const {archive}=fixture(t,async()=>{calls++;return {action:'remove',category:'notice'}})
  const signal=AbortSignal.abort()
  await assert.rejects(archive.detect(page,{...sample(),kind:'invalid'}))
  await assert.rejects(archive.detect(page,{...sample(),id:''}))
  assert.equal((await archive.detect(page,sample(),signal)).action,'keep')
  assert.equal(calls,0)
  assert.equal(archive.list().samples[0].outcome,'gone')
  archive.close()
  await assert.rejects(archive.detect(page,sample()))
  assert.equal(calls,0)
})

test('本地样本导出包含每次决策和结果，不遗漏分页、验证内容不外泄、不覆盖已有文件',async t=>{
  const {archive,dir}=fixture(t,async()=>({category:'notice',action:'click',button:0}))
  for (let i=0;i<35;i++) {
    const input=i===0?{...sample(),text:'滑块验证 私有登录信息'}:sample()
    const result=await archive.detect(page,input)
    archive.finish({...result,id:input.id,outcome:i===0?'kept':'closed'})
  }
  assert.equal(archive.list().more,true)
  assert.equal(archive.list(6).samples.length,5)
  const file=join(dir,'samples.jsonl')
  assert.equal(await archive.exportSamples(file),35)
  const text=readFileSync(file,'utf8')
  const rows=text.trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(new Set(rows.map(r=>r.sampleId)).size,35)
  assert.deepEqual(rows[0].safeClose,[0])
  assert.equal(rows[0].removable,true)
  assert.equal(rows[0].outcome,'closed')
  assert.equal(rows.at(-1).guard,'auth')
  assert.equal(rows.at(-1).outcome,'kept')
  assert.doesNotMatch(text,/私有登录信息|滑块验证|"event"|cookie/)
  await assert.rejects(archive.exportSamples(file),/存在/)
  assert.equal(readFileSync(file,'utf8'),text)
})

test('高频页面达到模型限额后仍逐个归档，滑块保留并且不记录验证内容',async t=>{
  let calls=0
  const {archive}=fixture(t,async()=>{calls++;return {action:'remove',category:'notice'}})
  for (let i=0;i<60;i++) await archive.detect(page,sample())
  assert.equal((await archive.detect(page,sample())).action,'click')
  assert.equal((await archive.detect(page,{...sample(),text:'请完成滑块验证码'})).action,'keep')
  const {total,samples}=archive.list()
  assert.equal(total,62)
  assert.equal(calls,60)
  assert.deepEqual(samples.slice(0,2).map(s=>s.analysis),['limited','limited'])
  assert.equal(samples[0].guard,'auth')
  assert.equal(samples[0].text,'')
})
