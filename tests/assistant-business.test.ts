import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {createBusinessTools,type BusinessActions} from '../electron/main/browser/business-tools.ts'
import type {AgentContext} from '../electron/main/browser/agent-types.ts'
import {shopNames} from '../src/center/shops.ts'
import {tradeSource} from '../src/modules/operations/model.ts'
import {videoSource} from '../src/modules/video/model.ts'

const date='2025-01-15'
const day={date,period:'day'}
const range={start:date,end:date}
const material={title:'素材测试',materialId:'material-private',spendFen:168}
const source={...range,collectedAt:'2025-01-16T00:00:00Z'}
function fixture() {
  const stop=new AbortController()
  const confirmed:string[]=[]
  const ctx:AgentContext={message:'检查日报',signal:stop.signal,progress(){},async checkpoint(){stop.signal.throwIfAborted()},
    async confirm(title,detail){confirmed.push(title+detail)}}
  const actions:BusinessActions=new Map()
  const tools=createBusinessTools(actions)
  const run=(kind:string,tool='query_report',input:Record<string,unknown>=day)=>tools.find(t=>t.name===tool)!.run({kind,...input},ctx)
  return {ctx,stop,confirmed,actions,run}
}

test('报告工具沿用四类统计口径，不传排班原件、素材编号、账号或其他日期',async()=>{
  const {actions,run,confirmed}=fixture()
  const shop=shopNames[0]
  actions.set('roi:saved',async()=>({shifts:[{store:shop,role:'主播',person:'示例',date,startMinute:0,endMinute:60}],bytes:'private'}))
  actions.set('roi:hours',async()=>({hours:[{store:shop,date,hour:0,gmv:123,cost:10}]}))
  const metrics={current:{income_amt:120,net_income_amt:96,ad_cost:30},previous:{}}
  const segments={allLive:metrics,allVideo:metrics,allCard:metrics,live:metrics,video:metrics,card:metrics,partnerLive:metrics,partnerVideo:metrics,partnerCard:metrics}
  actions.set('operations:list',async()=>({batches:[{...source,source:tradeSource,shops:shopNames.map(shop=>({shop,...metrics,segments}))}]}))
  actions.set('video:list',async()=>({batches:[
    {...source,start:'2024-11-04',source:videoSource,accounts:[{name:'other-date'}]},
    {...source,source:videoSource,accounts:[{shop,name:'样例店',accountId:'id-private',materials:[material],liveMaterials:[]}]},
  ]}))
  const results=await Promise.all(['studio','shop','douyin','video'].map(kind=>run(kind)))
  assert.deepEqual(Object.keys(results[2] as object).sort(),['collectedAt','end','groups','start'])
  const data=JSON.stringify(results)
  assert.match(data,/12\.3/)
  assert.match(data,/"afterRoi":3\.2/)
  assert.match(data,/"live"/)
  for (const key of ['allLive','allVideo','allCard','partnerLive','partnerVideo','partnerCard']) assert.ok(data.includes('"'+key+'"'))
  assert.match(data,/1\.68/)
  assert.doesNotMatch(data,/private|other-date|materialId|accountId|bytes|startMinute/)
  assert.equal(confirmed.length,4)
})

test('无效日期、错误来源、任意动作和拒绝确认都不能执行采集或分享报告',async()=>{
  const {run,actions,ctx}=fixture()
  let starts=0
  actions.set('operations:collect',async()=>{starts++})
  actions.set('operations:status',async()=>({id:'',state:'idle'}))
  actions.set('operations:list',async()=>({batches:[{...source,source:'wrong',shops:[{shop:'private'}]}]}))
  for (const input of [{...day,date:'2025-02-29'},{...day,date:'9999-01-01'},{...day,period:'all'}])
    await assert.rejects(run('shop','collect_report',input),/日期|周期/)
  await assert.rejects(run('center:send'),/类型/)
  assert.doesNotMatch(JSON.stringify(await run('shop')),/private/)
  ctx.confirm=async()=>{throw new Error('已拒绝')}
  await assert.rejects(run('shop','collect_report'),/已拒绝/)
  assert.equal(starts,0)
})

test('只用既有采集动作和匹配的任务编号，不涉及排班同步、推送或其他任务',async()=>{
  for (const kind of ['studio','douyin','shop','video']) {
    const {run,actions,confirmed}=fixture()
    const scope=kind==='studio'?'roi':kind==='video'?'video':'operations'
    let started=false
    actions.set(scope+':status',async()=>started?{id:'own',state:scope==='roi'?'completed':'done'}:{id:'',state:'idle'})
    actions.set(scope+':collect',async args=>{
      assert.deepEqual(args,scope==='roi'?{...range,boundary:'calendar'}:scope==='video'?day:{...day,source:kind})
      started=true
      return {id:'own',state:'running'}
    })
    assert.match(JSON.stringify(await run(kind,'collect_report')),/completed/)
    assert.equal(confirmed.length,1)
  }
  const {actions,run}=fixture()
  actions.set('video:status',async()=>({id:'other',state:'running'}))
  await assert.rejects(run('video','collect_report'),/进行|正在|已有/)
})

test('取消采集只停止本轮所属的任务，拒绝接管其他任务',async()=>{
  for (const owner of ['own','other']) {
    const {actions,run,stop}=fixture()
    const stopped:unknown[]=[]
    actions.set('video:status',async()=>stop.signal.aborted?{id:owner,state:'running'}:{id:'',state:'idle'})
    actions.set('video:stop',async id=>stopped.push(id))
    actions.set('video:collect',async()=>{
      stop.abort()
      return {id:'own',state:'running'}
    })
    await assert.rejects(run('video','collect_report'))
    assert.deepEqual(stopped,owner==='own'?['own']:[])
  }
})
