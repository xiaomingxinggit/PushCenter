const { test } = require('node:test')
const assert = require('node:assert/strict')
const { isMaterialList, topMaterials, checkIdentity } = require('../electron/collector/video-materials.cjs')
const { loginChoice, openShops } = require('../electron/collector/shop.cjs')
const { origin, paths } = require('../electron/collector/network.cjs')

const range = {start:'2026-03-01',end:'2026-03-31'}
const account = '1234567890123456789'
const target = {name:'测试店-6',shop:'测试店',shopId:'333'}
const dataset = 'roi2_video_material_analysis'
const from = 'roi2_material_list'
const metric = 'stat_cost_for_roi2'
function template(replay) {
  return {url:origin+paths.material+'?aavid='+account+'&reqFrom='+from,account,
    pageUrl:origin+'/dataV3/roi2-material-analysis?aavid='+account, replay,
    body:{DataSetKey:dataset,reqFrom:from,StartTime:'2026-01-01 00:00:00',EndTime:'2026-01-01 23:59:59',
      Metrics:['like_count'],PageParams:{Offset:20,Limit:20},Filters:{Conditions:[
        {Field:'material_type',Values:['3']},{Field:'marketing_goal',Values:[1]},
        {Field:'advertiser_id',Values:[account]},
      ]}}}
}
const row = (id,spend,title='素材 '+id)=>({
  Dimensions:{material_id:{Value:id},material_name_v2:{Value:title},advertiser_id:{Value:account}},
  Metrics:{[metric]:{Value:spend}},
})
const response = (rows,total=rows.length,more={})=>({status:200,response:{status_code:0,data:{
  StatsData:{TotalCount:String(total),Rows:rows,...more}}}})
const run = (replay,signal=new AbortController().signal)=>topMaterials(template(replay),'1',range,signal,async()=>{},()=>{})

function rank(goal,rows,meta={}) {
  const record=template(async query=>{
    assert.deepEqual(query.Filters.Conditions[1].Values,[goal])
    assert.deepEqual(query.OrderBy,[{Field:metric,Type:2}])
    return response(rows,rows.length,meta)
  })
  record.body.Filters.Conditions[1].Values=[goal]
  return topMaterials(record,goal,range,new AbortController().signal,async()=>{},()=>{})
}

test('同一账户、相同素材在两个推广目标下独立排名，不累加、不互相挤占名额',async()=>{
  const product=await rank('1',[row('21',300),row('22',400)])
  const live=await rank('2',[row('21',500),row('22',1),row('23',0),row('24',200),
    row('21',500),row('25',100),row('26',80),row('27',70)])
  assert.deepEqual(product.map(m=>[m.materialId,m.spendFen]),[['22',40000],['21',30000]])
  assert.deepEqual(live.map(m=>[m.materialId,m.spendFen]),[['21',50000],['24',20000],['25',10000],['26',8000],['27',7000]])
  assert.deepEqual(await rank('2',[]),[])
})

test('推直播间目标须与请求、分页元数据和素材行一致，混合目标或跨榜响应不可入榜',async()=>{
  const item=row('22',80)
  item.Dimensions.marketing_goal={Value:2}
  const filters=template().body.Filters
  filters.Conditions[1].Values=['2']
  assert.equal((await rank('2',[item],{Filters:filters}))[0].spendFen,8000)
  await assert.rejects(rank('1',[item]),/推广类型/)
  await assert.rejects(rank('2',[],{marketing_goal:1}),/范围/)
  await assert.rejects(rank('2',[item],{material_type:'1'}),/范围/)
  await assert.rejects(rank('2',[item],{Filters:template().body.Filters}),/范围/)
  filters.Conditions[1].Values=['1','2']
  await assert.rejects(rank('2',[item],{Filters:filters}),/范围/)
  item.Dimensions.marketing_goal.Value=1
  await assert.rejects(rank('2',[item]),/推广类型/)
  await assert.rejects(rank('3',[]),/推广目标|列表/)
})

test('两榜只接受当前账户和各自目标的视频素材列表，排除汇总、混合筛选和跨账户请求',()=>{
  assert.equal(isMaterialList(template(),'1'),true)
  assert.equal(isMaterialList(template(),'2'),false)
  const live=template()
  live.body.Filters.Conditions[1].Values=['2']
  assert.equal(isMaterialList(live,'2'),true)
  assert.equal(isMaterialList(live,'1'),false)
  for (const change of [
    t=>{t.body.Filters.Conditions[0].Values=['1']},
    t=>{t.body.Filters.Conditions[1].Values=['2']},
    t=>{t.body.Filters.Conditions[1].Values=[1,2]},
    t=>{t.body.Filters.Conditions.push(t.body.Filters.Conditions[0])},
    t=>{t.body.Filters.Conditions[2].Values=['999']},
    t=>{t.body.marketing_goal='2'},
    t=>{t.body.material_type=1},
    t=>{t.body.DataSetKey='roi2_live_analysis'},
    t=>{delete t.body.StartTime},
    t=>{t.body.EndTime='2025-03-09 23:59:59'},
    t=>{t.body.reqFrom='compareTrend'},
    t=>{t.body.advertiser_id='999'},
    t=>{t.url+='&advertiser_id=999'},
    t=>{t.url+='&aavid='+account},
    t=>{t.pageUrl=origin+'/home?aavid='+account},
    t=>{t.url=t.url.replace('roi2_material_list','summary')},
    t=>{t.url=t.url.replace(origin,'https://example.org')},
    t=>{t.url=t.url.replace(paths.material,'/other')},
    t=>{t.url=t.url.replace('aavid','not_aavid')},
  ]) {
    const record=template()
    change(record)
    assert.equal(isMaterialList(record,'1'),false,String(change))
  }
})

test('完整账户排名不继承页面残留的素材名、商品或消耗筛选，不改动页面原始请求',async()=>{
  const original=template()
  const selected=[{Field:'material_name_v2',Values:['仅此标题']},{Field:'product_id',Values:['888']},
    {Field:metric,Values:[5000]}]
  let query
  const record=template(async body=>{query=body;return response([row('82',1)])})
  record.body.Filters.Conditions.push(...selected)
  await topMaterials(record,'1',range,new AbortController().signal,async()=>{},()=>{})
  assert.deepEqual(query.Filters,original.body.Filters)
  assert.deepEqual(record.body.Filters.Conditions.slice(3),selected)
})

test('只按本期消耗排名，无展现门槛，同额稳定排序、按 ID 去重、保留分和长编号',async()=>{
  const calls=[]
  const rows=[row('79',2),row('78',2),row('15',3.71),row('15',3.71),row('72',0),row('17',0.01),
    row('77',2),row('43',800),row('9007199254740997',85.79)]
  const actual=await run(async payload=>{calls.push(payload);return response(rows)})
  assert.equal(calls.length,1)
  assert.equal(calls[0].StartTime,range.start+' 00:00:00')
  assert.equal(calls[0].EndTime,range.end+' 23:59:59')
  assert.deepEqual(calls[0].OrderBy,[{Field:metric,Type:2}])
  assert.ok(calls[0].Metrics.includes(metric))
  assert.deepEqual(calls[0].PageParams,{Offset:0,Limit:100})
  assert.deepEqual(calls[0].Filters,template().body.Filters)
  assert.deepEqual(actual.map(m=>[m.materialId,m.spendFen]),[['43',80000],['9007199254740997',8579],['15',371],['77',200],['78',200]])
  assert.equal(actual[1].title,'素材 9007199254740997')
})

test('不足五条不补零，空列表和分页遗漏不同，标题缺失可用 ID 辨认',async()=>{
  assert.deepEqual(await run(async()=>response(undefined,0)),[])
  assert.deepEqual(await run(async()=>response([row('10',0),row('11',0)])),[])
  assert.deepEqual(await run(async()=>response([row('10',0.01,'')])),[{materialId:'10',title:'未命名素材',spendFen:1}])
})

test('动态创意素材集合计入首页条数但不参与单条视频排名，保留千川页面的投放模式',async()=>{
  const group=row('-2',9999,'测试动态创意视频素材集合')
  group.Dimensions.material_id.ValueStr='-'
  const mode={Field:'adlab_mode_fork',Values:['1']}
  const offsets=[]
  const record=template(async body=>{
    assert.deepEqual(body.Filters.Conditions.at(-1),mode)
    const {Offset}=body.PageParams
    offsets.push(Offset)
    const first=[group,...Array.from({length:99},(_,i)=>row(String(300+i),99-i))]
    return response(first,101,{Offset})
  })
  record.body.Filters.Conditions.push(mode)
  const result=await topMaterials(record,'1',range,new AbortController().signal,async()=>{},()=>{})
  assert.deepEqual(offsets,[0])
  assert.deepEqual(result.map(v=>v.materialId),['300','301','302','303','304'])
  group.Dimensions.material_name_v2.Value='测试动态创意素材集合'
  assert.deepEqual(await run(async()=>response([group])),[])
  group.Dimensions.material_name_v2.Value='普通素材'
  await assert.rejects(run(async()=>response([group])),/编号/)
})

test('日周月双榜只查消耗降序的第一页，首页同额按素材编号取前五',async()=>{
  const same=Array.from({length:100},(_,i)=>row(String(199-i),9))
  for (const period of [{start:'2026-03-01',end:'2026-03-01'},{start:'2026-03-02',end:'2026-03-08'},range]) {
    for (const goal of ['1','2']) {
      const calls=[]
      const record=template(async body=>{
        calls.push(body)
        assert.equal(calls.length,1,'即使同额也不能读取后续分页')
        return response(same,20000,{Page:1,Offset:0,Limit:100})
      })
      record.body.Filters.Conditions[1].Values=[goal]
      record.body.PageParams.Page=2
      record.body.OrderBy=[{Field:'like_count',Type:1}]
      const result=await topMaterials(record,goal,period,new AbortController().signal,async()=>{},()=>{})
      assert.deepEqual(result.map(m=>m.materialId),['100','101','102','103','104'])
      assert.deepEqual(calls[0].PageParams,{Page:1,Offset:0,Limit:100})
      assert.deepEqual(calls[0].OrderBy,[{Field:metric,Type:2}])
      assert.equal(calls[0].StartTime,period.start+' 00:00:00')
      assert.equal(calls[0].EndTime,period.end+' 23:59:59')
      assert.equal(record.body.PageParams.Page,2)
    }
  }
})

test('首页去重后不足五条也不翻页补齐',async()=>{
  const rows=Array.from({length:100},()=>row('100',3))
  const offsets=[]
  const result=await run(async({PageParams:{Offset}})=>{
    offsets.push(Offset)
    return response(Offset?[row('101',2)]:rows,101,{Offset})
  })
  assert.deepEqual(offsets,[0])
  assert.deepEqual(result.map(m=>m.materialId),['100'])
})

test('多页结果只在首页完整且按消耗降序时出榜，校验范围包括前五以外的行',async()=>{
  const first=Array.from({length:100},(_,i)=>row(String(200+i),500-i))
  await assert.rejects(run(async()=>response(first.slice(0,99),101)),/首页|分页/)
  await assert.rejects(run(async()=>response(first,101,{Page:2})),/首页|分页/)
  await assert.rejects(run(async()=>response(first,101,{OrderBy:[{Field:metric,Type:1}]})),/排序|降序/)
  await assert.rejects(run(async()=>response(first,101,{OrderBy:[{Field:'like_count',Type:2}]})),/排序|降序/)
  first[99]=row('299',600)
  await assert.rejects(run(async()=>response(first,101)),/排序|降序/)
})

test('错账户、错误范围、遗漏和异常指标不出榜，禁止以异常响应当零消耗',async()=>{
  const valid=row('50',6)
  const wrong=row('51',5)
  wrong.Dimensions.advertiser_id.Value='1'
  const swapped=response([])
  swapped.response.data.aavid='123'
  for (const bad of [{status:403}, {status:429}, {status:200,response:{status_code:1}},
    response([wrong]),swapped,response([valid],2),response([valid],1,{Offset:100}),
    response([row('50',0),valid]),response([valid,row('50',0)]),
    response([valid],1,{Filters:{Conditions:[...template().body.Filters.Conditions,{Field:'material_id',Values:['50']}]}}),
    response([valid],1,{StartTime:'2026-03-02 00:00:00'}),response([valid],1,{Limit:10}),
    response([row('',6)]),response([row('51',null)]),response([row('52',-1)]),response([row('53',Infinity)])]) {
    await assert.rejects(run(async()=>bad),/账户|消耗|素材|登录|查询|分页|日期|限流/)
  }
  const stop=new AbortController()
  await assert.rejects(run(async()=>{stop.abort();return response([valid])},stop.signal),/abort/i)
})

test('千川账户、店铺名和店铺编号同时匹配才允许读榜',()=>{
  const info={status_code:0,data:{accountInfo:{advName:target.name,advId:account},shopInfo:{shopName:target.shop,shopId:target.shopId}}}
  checkIdentity(info,target,account)
  for(const changed of [{shop:'其他店'},{shopId:'22'},{name:'测试店'}]){
    assert.throws(()=>checkIdentity(info,{...target,...changed},account),/账户|店铺/)
  }
  assert.throws(()=>checkIdentity(info,target,'888'),/账户/)
})

test('视频组允许从已配置的后缀账户进入，也可从登录页选基础账户，不能串店',async()=>{
  const shop='示例女鞋旗舰店'
  const name=shop+'-6'
  assert.equal(loginChoice([name],'video',shop),name)
  assert.equal(loginChoice([shop,name],'video',shop),shop)
  const page={url:()=>origin+'/home?aavid='+account,isClosed:()=>false,evaluate:async()=>({name,account})}
  const shops=await openShops(page,'video',new AbortController().signal,()=>{},shop)
  assert.equal((await shops.select(name)).account,account)
  await assert.rejects(openShops(page,'video',new AbortController().signal,()=>{},'示例官方旗舰店'),/店铺|账户/)
})
