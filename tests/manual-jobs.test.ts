import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {LocalStore} from '../electron/main/local-store.ts'
import {OperationJobs} from '../electron/main/operations-jobs.ts'
import {PddJobs} from '../electron/main/pdd.ts'
import {VideoJobs} from '../electron/main/video-jobs.ts'
import {todayShanghai,type Range} from '../src/center/common.ts'
import {shopNames,tradeSource} from '../src/modules/operations/model.ts'
import {videoBatch,videoShops} from './video-fixture.ts'

const {indicators,segments}=createRequire(import.meta.url)('./trade-fixture.cjs')
const current=Object.fromEntries(indicators.map(({key}:{key:string})=>[key,1]))
const collectedAt='2024-03-02T08:00:00Z'
const batches={
  operations:(range:Range)=>({...range,source:tradeSource,collectedAt,
    shops:shopNames.map(shop=>({shop,current,previous:current,indicators,segments:segments(current)}))}),
  video:videoBatch,
  pdd:(range:Range)=>({...range,source:'pdd-overview-v1',collectedAt,
    shops:[{shop:'示例店',trade:[{label:'实付金额',value:'56'}],afterSale:[{label:'退款率',value:'0'}]}]}),
}

const request={date:'2024-02-28',period:'day',endDate:'2024-03-01'}
const days=['2024-02-28','2024-02-29','2024-03-01'].map(date=>({start:date,end:date}))
const unavailable=async()=>{throw new Error('不应访问其他服务')}

for (const kind of ['operations','video','pdd'] as const) {
  async function fixture(t:TestContext,mode:'success'|'fail'|'stop'='success') {
    const dir=await mkdtemp(join(tmpdir(),'pc-manual-'))
    const store=await LocalStore.open(dir,videoShops)
    t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
    const pdd=store.pddArchive(['示例店'])
    const calls:Range[]=[]
    const jobs:OperationJobs|VideoJobs|PddJobs=kind==='operations' ? new OperationJobs(store.operations,collect) :
      kind==='pdd' ? new PddJobs(pdd,collect) : new VideoJobs(store.video,{
        appData:dir,appDir:dir,temp:dir,scheduleDir:dir,native:'',capture:unavailable,openFolder:unavailable,
        adapters:{download:unavailable,video:collect},
      })
    async function collect(range:Range,_signal:AbortSignal,progress:(message:string,completed:number)=>void) {
      calls.push(range)
      progress('正在读取',0)
      if (calls.length===2) {
        if (mode==='fail') return batches[kind](days[0])
        if (mode==='stop') jobs.stop(jobs.view().id)
      }
      return batches[kind](range)
    }
    async function saved() {
      const result=kind==='operations'?await store.operations.summary():kind==='video'?store.video.list():pdd.list()
      return result.batches.map(({start,end})=>({start,end})).sort((a,b)=>a.start.localeCompare(b.start))
    }
    const settled=()=>jobs instanceof OperationJobs?jobs.settled():jobs.finished
    return {jobs,calls,saved,settled}
  }

  test(kind+' 手动采集按日串行归档，跨月含闰日，共用任务编号并保持互斥',async t=>{
    const {jobs,calls,saved,settled}=await fixture(t)
    const job=jobs.start({...request,...(kind==='operations'?{source:'douyin'}:{})})
    assert.deepEqual(job.manualRange,{start:'2024-02-28',end:'2024-03-01'})
    assert.deepEqual(job.range,days[0])
    assert.match(job.message,/1\/3.*2024-02-28/)
    assert.deepEqual(calls,[days[0]])
    assert.throws(()=>jobs.start(request))
    await settled()
    const end=jobs.view()
    assert.equal(end.id,job.id)
    assert.equal(end.state,'done',end.message)
    assert.deepEqual(end.range,days[2])
    assert.match(end.message,/3 天/)
    assert.deepEqual(calls,days)
    assert.deepEqual(await saved(),days)
  })

  test(kind+' 无效的手动区间不能退回单日或其他周期',async t=>{
    const {jobs,calls}=await fixture(t)
    for (const patch of [
      {period:'week'},{period:'month'},{period:undefined},{date:0},{date:'2024-02-30'},{date:'1999-12-31',endDate:'2000-01-01'},
      {endDate:0},{endDate:undefined},{endDate:null},{endDate:''},{endDate:'2024-02-27'},{endDate:'2024-03-30'},
      {date:todayShanghai(),endDate:todayShanghai()},
    ]) assert.throws(()=>jobs.start({...request,...patch}))
    assert.deepEqual(calls,[])
    assert.equal(jobs.view().state,'idle')
  })

  for (const mode of ['fail','stop'] as const) test(kind+' 手动采集中途'+(mode==='fail'?'日期不符':'停止')+'时保留已完成日期',async t=>{
    const {jobs,calls,saved,settled}=await fixture(t,mode)
    jobs.start(request)
    await settled()
    const end=jobs.view()
    assert.equal(end.state,mode==='fail'?'failed':'stopped')
    assert.deepEqual(end.range,days[1])
    assert.match(end.message,/2\/3.*2024-02-29/)
    assert.deepEqual(calls,days.slice(0,2))
    assert.deepEqual(await saved(),[days[0]])
  })
}
