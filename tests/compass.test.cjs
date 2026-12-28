const { test } = require('node:test')
const assert = require('node:assert/strict')
const { shopIds, checkedShop, configPath, tradeQuery, configuredIndicators, readCard, checkPeriod } = require('../electron/collector/compass.cjs')
const {config,card,indicators,summary}=require('./trade-fixture.cjs')
const {commissionQuery,readCommission}=require('../electron/collector/trade.cjs')

test('收支概况仅取同店全店当期预估达人佣金，核对区间和成交金额，保留零',()=>{
  const range={start:'2026-02-01',end:'2026-02-01'}
  const url=new URL(commissionQuery(range),'https://compass.jinritemai.com')
  assert.equal(url.pathname,'/compass_api/shop/common/homepage/summary_core_index_v3')
  assert.equal(url.searchParams.get('date_type'),'999')
  const read=(body)=>readCommission(body,range,'123',150.02)
  assert.equal(read(summary(15002,0)),0)
  assert.equal(read(summary(15002,333)),3.33)
  for(const patch of [{shop_id:'321'},{date_type:2},{end_date:'2026-02-02'},{operate_type:2},{terminal_code:'pc'}]){
    const bad=summary(15002)
    bad.data.module_data.homepage_core_index.compass_general_multi_index_card_value.meta=patch
    assert.throws(()=>read(bad),/店铺|日期|筛选/)
  }
  assert.throws(()=>read(summary(15001)),/成交金额/)
  for(const value of [null,undefined,{}, {unit:4,value:888},{unit:3,value:'123'},{unit:3,value:-1},{unit:3,value:0.01}]){
    const bad=summary(15002)
    const row=bad.data.module_data.homepage_core_index.compass_general_multi_index_card_value.data[0]
    row.real_commission={index_value:{value}}
    assert.throws(()=>read(bad),/佣金/)
  }
})

test('专用窗口的罗盘店名和编号必须一致', () => {
  const [name, other] = Object.keys(shopIds)
  const shop = {account_name:name, account_id:shopIds[name]}
  assert.equal(checkedShop(shop), name)
  assert.throws(() => checkedShop({...shop,account_id:shopIds[other]}), /店铺/)
})

test('多日区间查询全店成交概览，忽略展示勾选并请求全部指标', () => {
  assert.equal(configPath,'/compass_api/config_center/shop/index_config?scene_identity=trade_shop_trade_overview')
  const fields=configuredIndicators(config())
  assert.equal(fields.length,58)
  assert.deepEqual(fields,indicators)
  const url=new URL(tradeQuery({start:'2026-02-01',end:'2026-02-02'},fields),'https://compass.jinritemai.com')
  assert.equal(url.pathname,'/compass_api/shop/common/trade/core_index_v3')
  assert.deepEqual(Object.fromEntries(url.searchParams),{
    begin_date:'2026/02/01 00:00:00',end_date:'2026/02/02 00:00:00',date_type:'999',activity_id:'',is_activity:'false',
    operate_type:'0',content_type:'0',traffic_channel:'1',terminal_code:'all',index_selected:indicators.map(m=>m.key).join(','),
  })
})

test('单日按所选自然日请求十组完整指标，核对每组筛选与日期回显', () => {
  const scopes={all:['0','0'],allLive:['0','1'],allVideo:['0','2'],allCard:['0','3'],
    live:['1','1'],video:['1','2'],card:['1','3'],
    partnerLive:['2','1'],partnerVideo:['2','2'],partnerCard:['2','3']}
  for (const date of ['2024-02-29','2026-12-19']) {
    const range={start:date,end:date}
    const day=date.replaceAll('-','/')+' 00:00:00'
    for (const [key,[operate_type,content_type]] of Object.entries(scopes)) {
      const url=new URL(tradeQuery(range,indicators,key),'https://compass.jinritemai.com')
      assert.deepEqual(Object.fromEntries(url.searchParams),{
        begin_date:day,end_date:day,date_type:'2',activity_id:'',is_activity:'false',
        operate_type,content_type,traffic_channel:'1',terminal_code:'all',index_selected:indicators.map(m=>m.key).join(','),
      })
      const body=card()
      const meta={operate_type:+operate_type,content_type:+content_type,date_type:2,traffic_channel:1}
      body.data.module_data.homepage_core_index.compass_general_multi_index_card_value.meta=meta
      assert.equal(readCard(body,indicators,range,'',key).current.ad_cost,3)
      meta.date_type=999
      assert.throws(()=>readCard(body,indicators,range,'',key),/日期/)
      meta.date_type=2
      meta.content_type=content_type==='0'?1:0
      assert.throws(()=>readCard(body,indicators,range,'',key),/筛选/)
      meta.content_type=+content_type
      meta.operate_type=operate_type==='1'?2:1
      assert.throws(()=>readCard(body,indicators,range,'',key),/筛选/)
    }
    for (const invalid of ['partner','other','constructor','__proto__']) assert.throws(()=>tradeQuery(range,indicators,invalid),/筛选/)
  }
})

test('每次按店解析多级指标配置，去重、排除不可选项，缺失配置不退回首页',()=>{
  const body=config()
  const items=body.data.index_group_list[0].index_group_list[0].index_list
  const added={index_code:'future_price',index_unit:'price',index_name:'新指标',is_selected:false}
  items.push(added,{...added},{...added,index_code:'not_available',disabled:true})
  const fields=configuredIndicators(body)
  assert.equal(fields.length,59)
  assert.deepEqual(fields.find(v=>v.key==='future_price'),{key:'future_price',unit:'price',group:'交易指标',label:'新指标'})
  assert.throws(()=>configuredIndicators({st:0,data:{selected_index_list:['income_amt']}}),/配置/)
  items.push({...added,index_code:'bad,ad_cost'})
  assert.throws(()=>configuredIndicators(body),/配置/)
})

test('成交概览逐项校验，保留上期、零值、空值和带小数的效率，禁止部分响应落库', () => {
  const input=card()
  const row=input.data.module_data.homepage_core_index.compass_general_multi_index_card_value.data[0]
  row.gpm.index_value.value={unit:3}
  const output=readCard(input,indicators)
  assert.equal(Object.keys(output.current).length,58)
  assert.equal(output.current.ad_cost,3)
  assert.equal(output.current.ad_costed_amt,1)
  assert.equal(output.current.gpm,null)
  assert.equal(output.previous.gpm,0)
  assert.equal(output.current.ad_cost_efficiency_ratio_without_refund,2.75)
  assert.equal(output.current.refund_amt_rate,.1)
  row.pay_cnt.index_value.value.value=1.2
  assert.throws(()=>readCard(input,indicators),/单位|数值/)
  row.pay_cnt.index_value.value.value=1
  row.ad_cost.index_value.value.unit=4
  assert.throws(()=>readCard(input,indicators),/单位/)
  row.ad_cost.index_value.value.unit=3
  delete row.product_show_cnt
  assert.throws(()=>readCard(input,indicators),/缺少/)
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

test('查询日期、店铺和范围与成交概览回显必须匹配', () => {
  const range={start:'2026-05-01',end:'2026-05-02'}
  checkPeriod({begin_date:'2026/05/01 00:00:00',end_date:'2026-05-02'},range)
  assert.throws(()=>checkPeriod({begin_date:'2026/05/02 00:00:00'},range),/日期/)
  const input=card()
  input.data.shop_id='unknown'
  assert.throws(()=>readCard(input,indicators,range,Object.keys(shopIds)[0]),/店铺/)
  delete input.data.shop_id
  input.data.module_data.homepage_core_index.content_type=1
  assert.throws(()=>readCard(input,indicators,range),/筛选/)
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
