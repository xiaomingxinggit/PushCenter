const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createEmbeddedDriver } = require('../electron/collector/index.cjs')
const { createCompass, shopIds } = require('../electron/collector/compass.cjs')
const { config, card, summary } = require('./trade-fixture.cjs')

const signal = () => AbortSignal.timeout(5000)
const noop = () => {}
const range = { start:'2026-02-03', end:'2026-02-04' }

function compassFixture(respond=()=>card()) {
  const events = new Map()
  const browser = {
    async open(shop) {
      const trace = []
      let allParams,allIncome
      events.set(shop,trace)
      const page = new EventEmitter()
      const identity = () => {
        const request={url:()=> 'https://compass.jinritemai.com/ecomauth/loginv1/get_account_info',method:()=> 'GET'}
        page.emit('request',request)
        page.emit('response',{
          url:request.url, request:()=>request,
          json:async()=>({st:0,data:{account_name:shop,account_id:shopIds[shop]}}),
        })
      }
      Object.assign(page,{
        url:()=> 'https://compass.jinritemai.com/shop/business-part',
        isClosed:()=>false, goto:identity,reload:identity,waitForLoadState:async()=>{},
        locator:()=>({ count:async()=>0, getByText:()=>({isVisible:async()=>true}) }),
        async evaluate(_fn,{path}) {
          trace.push('request')
          const {pathname,searchParams:params}=new URL(path,'https://compass.jinritemai.com')
          if (pathname.endsWith('/index_config')) return config()
          if (pathname==='/compass_api/shop/common/homepage/summary_core_index_v3') {
            assert.equal(params.get('date_type'),'999')
            assert.equal(params.get('operate_type'),'0')
            assert.equal(params.has('content_type'),false)
            for (const key of ['begin_date','end_date']) assert.equal(params.get(key),allParams.get(key))
            return summary(allIncome)
          }
          const body=respond(shop,params)
          if (params.get('operate_type')==='0' && params.get('content_type')==='0') {
            allParams=params
            allIncome=body.data.module_data.homepage_core_index.compass_general_multi_index_card_value.data[0].income_amt.index_value.value.value
          }
          return body
        },
      })
      return {page,close:noop,activity:(target,info)=>trace.push({same:target===page,...info})}
    },
  }
  return {events,collect:createCompass('',browser)}
}

test('罗盘在各自的页面上报告请求开始与校验完成，三店进度独立', async () => {
  const {events,collect}=compassFixture()
  const result=await collect(range,signal(),noop)
  assert.equal(result.shops.length,3)
  assert.ok(result.shops.every(row=>!row.segments))
  assert.deepEqual(result.shops.map(row=>row.estimatedCommission),[.17,.17,.17])
  for (const [shop,trace] of events) {
    const steps=trace.filter(event=>typeof event==='object')
    assert.ok(steps.some(e=>/核对/.test(e.message)))
    assert.equal(steps.filter(e=>e.http && !e.total).length,4)
    assert.ok(steps.every(e=>e.same && !e.message.includes(shop)))
    assert.deepEqual(trace.filter(e=>e==='request'||e.total).map(e=>
      e==='request' ? e : [e.http,e.completed,e.total,e.unit]),[
      [true,0,3,'项'],'request',[true,1,3,'项'],[true,1,3,'项'],'request',[true,2,3,'项'],
      [true,2,3,'项'],'request',[true,3,3,'项'],
    ])
  }
})

test('罗盘日采集每店读取一次配置、十组本期和上期及一次全店预估达人佣金，进度为十二项',async()=>{
  const seen=new Map()
  const {events,collect}=compassFixture((shop,params)=>{
    if (!seen.has(shop)) seen.set(shop,[])
    const pair=params.get('operate_type')+'/'+params.get('content_type')
    const i=seen.get(shop).push(pair)
    const body=card(i)
    body.data.module_data.homepage_core_index.compass_general_multi_index_card_value.data[0].ad_cost.index_value.last_value.value=10*i
    Object.assign(body.data,Object.fromEntries(params))
    return body
  })
  const result=await collect({...range,end:range.start},signal(),noop)
  assert.equal(result.shops.length,3)
  for (const row of result.shops) {
    assert.deepEqual(seen.get(row.shop),['0/0','0/1','0/2','0/3','1/1','1/2','1/3','2/1','2/2','2/3'])
    const trace=events.get(row.shop)
    assert.equal(trace.filter(e=>e==='request').length,12)
    assert.deepEqual(trace.filter(e=>e.total).map(e=>[e.completed,e.total]),
      Array.from({length:12},(_,i)=>[[i,12],[i+1,12]]).flat())
    assert.equal(row.estimatedCommission,.17)
    const {allLive,allVideo,allCard,live,video,card:product,partnerLive,partnerVideo,partnerCard}=row.segments
    for (const [i,group] of [row,allLive,allVideo,allCard,live,video,product,partnerLive,partnerVideo,partnerCard].entries()) {
      assert.equal(Object.keys(group.current).length,row.indicators.length)
      assert.equal(group.current.ad_cost,(301+i)/100)
      assert.equal(group.previous.ad_cost,(1+i)/10)
      if(i) {
        assert.equal(group.indicators,undefined)
        assert.equal(group.estimatedCommission,undefined)
      }
    }
  }
})

test('全店各载体若返回不限或自营数据，整轮失败且不使用自营加合作替代',async()=>{
  for (const [type,label] of [['1','直播'],['2','短视频'],['3','商品卡']]) {
    const {collect}=compassFixture((_shop,params)=>{
      const body=card()
      if (params.get('operate_type')==='0' && params.get('content_type')===type) {
        Object.assign(body.data,type==='2' ? {operate_type:1} : {content_type:0})
      }
      return body
    })
    await assert.rejects(collect({...range,end:range.start},signal(),noop),new RegExp('全店'+label+'.*筛选'))
  }
})

test('合作商品卡误返回合作不限时整轮失败，不将汇总当分项',async()=>{
  const {collect}=compassFixture((shop,params)=>{
    const body=card()
    if (shop===Object.keys(shopIds)[2] && params.get('operate_type')==='2' && params.get('content_type')==='3') {
      body.data.content_type=0
    }
    return body
  })
  await assert.rejects(collect({...range,end:range.start},signal(),noop),/合作商品卡.*筛选/)
})

test('某店自营短视频不完整时日采集失败，不退回仅全店结果',async()=>{
  const {collect}=compassFixture((shop,params)=>{
    const body=card()
    if (shop===Object.keys(shopIds)[0] && params.get('operate_type')==='1' && params.get('content_type')==='2') {
      delete body.data.module_data.homepage_core_index.compass_general_multi_index_card_value.data[0].ad_cost
    }
    return body
  })
  await assert.rejects(collect({...range,end:range.start},signal(),noop),/自营短视频.*缺少/)
})

// 只替代浏览器边界。登录、计划选择、HTTP 请求识别、重试与逐日校验均走真实采集器。
function liveFixture({invalid=false, notify}={}) {
  const shop='示例女鞋旗舰店'
  const origin='https://qianchuan.jinritemai.com'
  const events=[]
  const entry={
    filter(){return this},or(){return this},first(){return this},nth(){return this},
    isVisible:async()=>false,count:async()=>1,waitFor:noop,click:noop,boundingBox:()=>({y:10}),
  }
  const home={
    url:()=> 'https://fxg.jinritemai.com/ffa/mshop/homepage/index',
    addInitScript:noop,goto:noop,waitForLoadState:noop,waitForEvent:async()=>list,getByText:()=>entry,locator:()=>entry,
  }
  const response = day => ({ status_code:0,data:{StatsData:{Rows:[{
    Dimensions:{stat_time_hour:{ValueStr:day+' 09:00:00'}},
    Metrics:{stat_cost_for_overall_roi2:{ValueStr:'20'},total_pay_order_gmv_include_coupon_for_roi2:{ValueStr:'80'},
      total_refund_order_gmv_for_roi2_1h_rate:{ValueStr:'1%'}},
  }]}} })
  let retry=true
  function createPage(path) {
    let url=origin+path
    const page=new EventEmitter()
    return Object.assign(page,{
      url:()=>url,isClosed:()=>false,mainFrame:()=>page,addInitScript:noop,
      goto:async next=>{url=next},waitForURL:noop,bringToFront:noop,
      getByText:name=>name,
      locator:()=>({
        and(name){this.target=name;return this},filter(){return this},
        hover:noop,waitFor:noop,click(){
          if (!this.target) return
          assert.equal(this.target,shop)
          url=origin+'/home?aavid=12344'
        },
      }),
      async evaluate(fn,arg) {
        if (arg?.action==='list') return 'ready'
        if (arg?.action==='open') {
          page.emit('popup',detail)
          // 同页可能同时请求别的计划。只有当前计划应出现在活动提示中。
          for (const plan of ['11223','98765']) detail.emit('request',{
            frame:()=>detail,method:()=> 'POST',headers:()=>({}),
            url:()=>origin+'/ad/api/data/v1/common/statQuery?reqFrom=compareTrend&aavid=12345&adId='+plan,
            postDataJSON:()=>({StartTime:'2026-02-01',EndTime:'2026-02-01'}),
            response:async()=>({status:()=>200,json:async()=>response('2026-02-01')}),
          })
          return {planId:'98765'}
        }
        if (arg?.action==='title') return true
        if (fn.name==='pageQuery') {
          events.push('request')
          const day=JSON.parse(arg.body).StartTime.slice(0,10)
          if (retry) {retry=false;return {status:503}}
          return {status:200,response:response(invalid?'2026-01-01':day)}
        }
        return url.endsWith('aavid=12344')?{name:shop,account:'12344'}:{name:shop+'-6',account:'12345'}
      },
    })
  }
  const list=createPage('/home?aavid=12345')
  const detail=createPage('/overall-prom/detail?aavid=12345&adId=98765')
  const tab={page:home,show:noop,resume:noop,close:noop,activity:(page,info)=>{
    events.push({page,info})
    notify?.()
  }}
  const driver=createEmbeddedDriver({open:async()=>tab})
  const run=()=>driver.collect({startDate:range.start,endDate:range.end},[shop],signal(),noop,noop)
  return {run,events,home,list,detail}
}

test('内置采集跟随抖店、千川和计划弹窗，重试不增加已核验天数',async()=>{
  const {run,events,home,list,detail}=liveFixture()
  await run()
  assert.equal(new URL(list.url()).searchParams.get('aavid'),'12344')
  const steps=events.filter(e=>e.info)
  assert.equal(steps[0]?.page,home)
  assert.ok(steps.some(e=>e.page===list && /核对/.test(e.info.message)))
  assert.ok(steps.some(e=>e.page===detail && /详情/.test(e.info.message)))
  assert.equal(steps.filter(e=>e.page===detail && e.info.http && !e.info.total).length,2)
  assert.doesNotMatch(JSON.stringify(steps.map(e=>e.info)),/示例|12345|98765|https?:|aavid|adId/)
  const http=steps.filter(e=>e.info.http && e.info.total)
  assert.ok(http.every(e=>e.page===detail && e.info.total===2 && e.info.unit==='天'))
  const trace=events.filter(e=>e==='request'||e.info.total).map(e=>e==='request'?e:e.info.completed)
  assert.equal(trace.filter(e=>e==='request').length,3)
  assert.equal(trace[0],0)
  assert.equal(trace.at(-1),2)
  assert.equal(trace.filter(e=>e===2).length,1)
  assert.ok(trace.includes(1))
  for (const [i,value] of trace.entries()) if (value==='request') assert.equal(typeof trace[i-1],'number')
})

test('千川返回错误日期时不计完成',async()=>{
  const {run,events,list}=liveFixture({invalid:true})
  await assert.rejects(run(),/有效的直播小时明细/)
  assert.equal(new URL(list.url()).searchParams.get('aavid'),'12344')
  const steps=events.filter(e=>e.info?.total)
  assert.ok(steps.length>0)
  assert.ok(steps.every(e=>e.info.completed===0))
})

test('活动提示异常不会打断采集或重复发起查询',async()=>{
  const {run,events}=liveFixture({notify(){throw new Error('页面面板已关闭')}})
  await run()
  assert.equal(events.filter(e=>e==='request').length,3)
  assert.ok(events.some(e=>e.info?.completed===2))
})
