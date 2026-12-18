const { test } = require('node:test')
const assert = require('node:assert/strict')
const { shopIds, checkedShop, queries, readCard, combine, checkPeriod } = require('../electron/collector/compass.cjs')

test('专用窗口的罗盘店名和编号必须一致', () => {
  const [name, other] = Object.keys(shopIds)
  const shop = {account_name:name, account_id:shopIds[name]}
  assert.equal(checkedShop(shop), name)
  assert.throws(() => checkedShop({...shop,account_id:shopIds[other]}), /店铺/)
})

test('同一天全店两条只读查询，不附带动态参数，含指定的剔除退款费比', () => {
  const [a,b] = queries({ start:'2026-02-01', end:'2026-02-02' }).map(path => new URL(path,'https://compass.jinritemai.com'))
  for (const url of [a,b]) {
    assert.equal(url.searchParams.get('operate_type'), '0')
    assert.equal(url.searchParams.get('begin_date'), '2026/02/01 00:00:00')
    assert.equal(url.searchParams.get('end_date'), '2026/02/02 00:00:00')
    assert.equal(url.searchParams.get('date_type'), '999')
    assert.equal(url.searchParams.has('token'), false)
  }
  assert.ok(a.searchParams.get('index_selected').split(',').includes('pay_cnt'))
  assert.ok(a.searchParams.get('index_selected').split(',').includes('per_usr_pay_amt'))
  assert.equal(b.searchParams.get('select_ad_expense_ratio'),'ad_costed_expense_ratio_without_refund,overall_ad_costed_expense_ratio_without_refund')
})

test('指标按分、比例、单量识别，上期和 0 保留，未出数不补零', () => {
  const cell = (unit,value) => ({index_value:{value:{unit,value},last_value:{unit,value}}})
  const fields = {gmv:3,rate:4,count:5,missing:3}
  const row = {gmv:cell(3,1234),rate:cell(4,0.104),count:cell(5,0),missing:cell(6)}
  const input = {st:0, data:{module_data:{homepage_core_index:{compass_general_multi_index_card_value:{data:[row]}}}}}
  const output = readCard(input,fields)
  assert.deepEqual(output.current,{gmv:12.34,rate:.104,count:0,missing:null})
  assert.deepEqual(output.previous,output.current)
  assert.throws(() => readCard({...input,st:2},fields),/罗盘/)
  assert.throws(() => readCard(input,{...fields,absent:5}),/缺少/)
  assert.throws(() => readCard(input,{...fields,rate:3}),/单位/)
})

test('每店独立使用本机专用 Chrome 资料，缺少旧资料时使用 PushCenter 目录', async () => {
  const { dedicatedProfile } = require('../electron/collector/compass.cjs')
  const { join } = require('node:path')
  const [name] = Object.keys(shopIds)
  const own = join('local','PushCenter','live-chrome',name)
  const previous = join('local','w-assistant','live-chrome',name)
  assert.equal(await dedicatedProfile('local',name,async p=>p===previous), previous)
  assert.equal(await dedicatedProfile('local',name,async ()=>false), own)
  assert.equal(await dedicatedProfile('local',name,async ()=>true), own)
  await assert.rejects(dedicatedProfile('local','..',async ()=>true), /店铺/)
})

test('独立采集并行执行，保持店铺顺序，任一店失败时释放其它专用窗口', async () => {
  const { collectShops } = require('../electron/collector/compass.cjs')
  const shops = Object.keys(shopIds), opened = [], finished = []
  const controller = new AbortController()
  const read = async (shop,signal) => {
    opened.push(shop)
    await Promise.resolve()
    assert.equal(opened.length,3)
    assert.equal(signal.aborted,false)
    return { shop }
  }
  const rows = await collectShops(controller.signal, read, (name,count)=>finished.push([name,count]))
  assert.deepEqual(rows.map(r=>r.shop), shops)
  assert.deepEqual(finished.map(r=>r[1]), [1,2,3])
  let canceled = 0
  await assert.rejects(collectShops(controller.signal,async (shop,signal)=>{
    if(shop === shops[1]) throw new Error('身份不符')
    await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
    canceled++
  },()=>{}),/身份不符/)
  assert.equal(canceled,2)
  assert.equal(controller.signal.aborted,false)
})

test('查询日期与回显日期要匹配，上期指标不一致也禁止保存', () => {
  const range={start:'2026-05-01',end:'2026-05-02'}
  checkPeriod({begin_date:'2026/05/01 00:00:00',end_date:'2026-05-02'},range)
  assert.throws(()=>checkPeriod({begin_date:'2026/05/02 00:00:00'},range),/日期/)
  const rows = (prior) => new Proxy({}, {get:(_,key) => {
    const unit=key.includes('ratio')||key.endsWith('rate')?4:key.includes('cnt')?5:3
    return {index_value:{value:{value:100,unit},last_value:{value:prior,unit}}}
  }})
  const body = n => ({st:0,data:{module_data:{homepage_core_index:{compass_general_multi_index_card_value:{data:[rows(n)]}}}}})
  assert.throws(()=>combine(body(32),body(64)),/上期/)
  assert.equal(combine(body(32),body(32)).previous.income_amt,.32)
})

test('罗盘日期校验失败单独提示，诊断中不展示网页返回的任意文本', () => {
  assert.throws(()=>readCard({st:100008,msg:'日期校验失败'},{}),/罗盘.*日期校验失败.*100008/)
  assert.throws(()=>readCard({httpStatus:503},{}),/HTTP 503/)
  assert.throws(()=>readCard({st:777,msg:'未披露内容'},{}),error=>error.message.includes('777') && !error.message.includes('未披露内容'))
})

test('三店等待各自完成人工验证再开始读取，停止采集会释放已经等待的店铺', async () => {
  const {collectShops}=require('../electron/collector/compass.cjs')
  const controller=new AbortController()
  const lastShop=Promise.withResolvers(), started=Promise.withResolvers()
  let reads=0
  const collecting=collectShops(controller.signal,async (shop,_signal,i,ready)=>{
    if (i===2) {started.resolve();await lastShop.promise}
    await ready()
    reads++
    return shop
  },()=>{})
  await started.promise
  assert.equal(reads,0)
  lastShop.resolve()
  assert.deepEqual(await collecting,Object.keys(shopIds))
  assert.equal(reads,3)
  const paused=collectShops(controller.signal,async (_shop,_signal,i,ready)=>{
    if(i===2) controller.abort()
    await ready()
    reads++
  },()=>{})
  await assert.rejects(paused,/abort/i)
  assert.equal(reads,3)
})

test('罗盘读取期间弹出验证，保留窗口直到人工完成并只在原查询中断时重新核对', async () => {
  const {readWithVerification}=require('../electron/collector/compass.cjs')
  const signal=new AbortController().signal
  const shown=Promise.withResolvers(), verified=Promise.withResolvers()
  const first=Promise.withResolvers(), events=[]
  const read=readWithVerification({
    signal,interval:1,
    query:async()=>{events.push('query');return events.length===1 ? first.promise : ['ok']},
    guard:async()=>{
      if (events.length!==1) return false
      events.push('waiting')
      shown.resolve()
      await verified.promise
      return true
    },
    confirm:async()=>{events.push('identity')},
  })
  await shown.promise
  assert.deepEqual(events,['query','waiting'])
  first.reject(new Error('首次读取超时'))
  verified.resolve()
  assert.deepEqual(await read,['ok'])
  assert.deepEqual(events,['query','waiting','identity','query'])
})

test('未触发验证的请求不重复调用，成功完成的查询不重新发起，人工取消后停止',async()=>{
  const {readWithVerification}=require('../electron/collector/compass.cjs')
  const controller = new AbortController()
  const shared={signal:controller.signal, interval:1, confirm:async()=>assert.fail('不应重新核对')}
  let queries=0
  const fail=async()=>{queries++;throw new Error('连接中断')}
  await assert.rejects(readWithVerification({...shared,query:fail,guard:async()=>false}),/连接中断/)
  const result=await readWithVerification({...shared,query:async()=>{queries++;return ['ok']},guard:async()=>true})
  assert.deepEqual(result,['ok'])
  await assert.rejects(readWithVerification({...shared,query:fail,guard:async()=>{controller.abort();return true}}),/abort/i)
  assert.equal(queries,3)
})

test('验证码晚于读取中断出现时等待处理，日期校验失败不会当成验证中断重试',async()=>{
  const {readWithVerification}=require('../electron/collector/compass.cjs')
  const signal=new AbortController().signal
  let calls=0, checks=0, confirmations=0
  const options={signal,interval:1,guard:async()=>++checks===2,confirm:async()=>{confirmations++}}
  const result=await readWithVerification({...options,query:async()=>{
    if (++calls===1) throw new Error('请求中断')
    return ['ok']
  }})
  assert.deepEqual(result,['ok'])
  assert.equal(confirmations,1)
  const denied=[{st:100008}]
  const failed=await readWithVerification({...options,guard:async()=>true,query:async()=>denied})
  assert.equal(failed,denied)
  assert.equal(confirmations,1)
})

test('出现验证码的专用窗口在成功、失败和中止后均保留，手动关闭前复用原窗口',async()=>{
  const {shopWindows}=require('../electron/collector/compass.cjs')
  const {EventEmitter}=require('node:events')
  const [first,second]=Object.keys(shopIds)
  let starts=0,closed=0
  const windows=shopWindows(async()=>{
    starts++
    const ctx=new EventEmitter()
    const page=new EventEmitter()
    page.isClosed=()=>false
    page.url=()=> 'about:blank'
    ctx.pages=()=>[page]
    ctx.close=async()=>{closed++;ctx.emit('close')}
    return ctx
  })
  const active=await windows.open(first,0)
  active.page.emit('framenavigated',{url:()=> 'https://rmc.bytedance.com/verifycenter/captcha/v2'})
  assert.equal(active.keep,true)
  await windows.release(active)
  assert.equal(closed,0)
  const next=await windows.open(first,0)
  assert.equal(next.page,active.page)
  assert.equal(starts,1)
  const normal=await windows.open(second,1)
  await windows.release(normal)
  assert.equal(closed,1)
  await windows.release(next)
  assert.equal(closed,1)
  next.context.emit('close')
  const fresh=await windows.open(first,0)
  assert.notEqual(fresh.page,next.page)
  assert.equal(starts,3)
  fresh.keep=true
  await windows.release(fresh)
  assert.equal(closed,1)
})

test('某家店读取失败不打断已经进入人工验证的其他店，结束后仍需三店完整才能归档',async()=>{
  const {collectShops}=require('../electron/collector/compass.cjs')
  const check=Promise.withResolvers(), gate=Promise.withResolvers()
  const completed=[]
  let finished=false
  const task=collectShops(new AbortController().signal,async (shop,signal,i,ready)=>{
    await ready()
    if (i===0) throw new Error('日期校验失败')
    if (i===1) {check.resolve(signal);await gate.promise}
    return shop
  },s=>completed.push(s)).finally(()=>{finished=true})
  const signal=await check.promise
  await new Promise(resolve=>setImmediate(resolve))
  const state=[signal.aborted,finished]
  gate.resolve()
  await assert.rejects(task,/日期校验失败/)
  assert.deepEqual(state,[false,false])
  assert.equal(completed.length,2)
})

test('预检发现其他店登录错误时，仍等人工验证结束，且不发起不完整的三店读取',async()=>{
  const {collectShops}=require('../electron/collector/compass.cjs')
  const gate=Promise.withResolvers()
  let interrupted, queries=0
  const task=collectShops(new AbortController().signal,async (_shop,signal,i,ready)=>{
    if (i===0) throw new Error('店铺错误')
    if (i===1) {
      await gate.promise
      interrupted=signal.aborted
    }
    await ready()
    queries++
  },()=>{},shop=>shop===Object.keys(shopIds)[1])
  await new Promise(resolve=>setImmediate(resolve))
  gate.resolve()
  await assert.rejects(task,/店铺错误/)
  assert.equal(interrupted,false)
  assert.equal(queries,0)
})
