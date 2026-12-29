import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {addDays,clean,rangeFor,type Period,type Range} from '../../src/center/common.ts'
import {parsePddBatch,type PddBatch} from '../../src/modules/pdd/model.ts'
import {samePdd,type PddJob,type PddRequest} from '../../src/modules/pdd/runtime.ts'
import {collectionRanges,collectionView,manualRangeFor} from './manual-collection.ts'

export class PddError extends Error {}
export type PddAccount={shop:string;username:string;password:string}
type Progress=(message:string,completed:number)=>void
export type PddDriver=(range:Range,signal:AbortSignal,progress:Progress)=>Promise<unknown>
type OpenShop=(shop:string,signal:AbortSignal,progress:Progress)=>Promise<void>

async function readJson(path:string):Promise<unknown> {
  try {return JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''))}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return
    throw new PddError('无法读取拼多多配置，请检查文件格式和访问权限。')
  }
}

function shopNames(input:unknown):string[] {
  if (!Array.isArray(input) || input.length>32 ||
      input.some(name=>typeof name!=='string' || !clean(name) || name.length>128)) return []
  const names=input.map(clean)
  return new Set(names).size===names.length ? names : []
}

// 只将选店清单留在内存。登录前重新读取本机文件，凭据和解析异常均不返回界面。
export async function readPddSettings(dir:string,desktop?:string) {
  const settings=join(dir,'settings')
  async function accounts() {
    let record=await readJson(join(settings,'pdd_up.json'))
    if (record===undefined && desktop) record=await readJson(join(desktop,'pdd_up.json'))
    if (!record || typeof record!=='object' || Array.isArray(record)) throw new PddError('请检查本机拼多多账号配置。')
    const names=shopNames(Object.keys(record))
    const values=Object.values(record)
    return new Map(names.map((name,i)=>[name,values[i] as Partial<PddAccount>]))
  }
  let shops:string[]=[]
  try {
    const selected=await readJson(join(settings,'pdd-shops.local.json'))
    if (selected!==undefined) shops=shopNames(selected)
    else {
      const entries=await accounts()
      if (entries.size===1) shops=[...entries.keys()]
    }
  } catch { /* 配置缺失或损坏时只允许匿名打开后台，不阻断其他模块启动。 */ }
  return {shops,async credentials():Promise<PddAccount[]> {
    if (!shops.length) throw new PddError('请先配置要使用的拼多多店铺。')
    const entries=await accounts()
    return shops.map(shop=>{
      const {username,password}=entries.get(shop)??{}
      if (typeof username!=='string' || !username.trim() || typeof password!=='string' || !password) {
        throw new PddError('请核对已选拼多多店铺的账号和密码配置。')
      }
      return {shop,username,password}
    })
  }}
}

type Row=Range & {captured:number;payload:string}

export class PddArchive {
  private db:DatabaseSync
  private profile:string
  readonly shops:string[]

  constructor(db:DatabaseSync,shops:string[]) {
    this.db=db
    this.shops=shopNames(shops)
    this.profile=JSON.stringify([...this.shops].sort())
    db.exec(`CREATE TABLE IF NOT EXISTS pdd_reports (
      profile TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
      captured INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
      PRIMARY KEY(profile,start,end)
    ) STRICT`)
  }

  private parse(row:Row) {
    const batch=parsePddBatch(JSON.parse(row.payload),row,this.shops)
    if (Date.parse(batch.collectedAt)!==row.captured) throw new PddError('拼多多归档采集时间不符。')
    return batch
  }

  read({start,end}:Range) {
    const row=this.db.prepare('SELECT start,end,captured,payload FROM pdd_reports WHERE profile=? AND start=? AND end=?')
      .get(this.profile,start,end) as Row|undefined
    if (!row) return
    try {return this.parse(row)} catch {return}
  }

  // 原稿校验和定时渲染共用同一份对比数据，前一天只查当前店铺清单下的归档，不补采。
  reportData(batch:PddBatch,period:Period) {
    const current={batch,shops:this.shops}
    if (period!=='day') return current
    const day=addDays(batch.start,-1)
    return {...current,previous:this.read({start:day,end:day})}
  }

  list() {
    const rows=this.db.prepare('SELECT start,end,captured,payload FROM pdd_reports WHERE profile=? ORDER BY start DESC,end DESC')
      .all(this.profile) as Row[]
    const batches:PddBatch[]=[],unreadable:string[]=[]
    for (const row of rows) {
      try {batches.push(this.parse(row))} catch {unreadable.push(row.start+'_'+row.end)}
    }
    return {batches,unreadable}
  }

  save(raw:unknown,expected?:Range) {
    if (!this.shops.length) throw new PddError('请先配置要使用的拼多多店铺。')
    let batch:PddBatch
    try {batch=parsePddBatch(raw,expected,this.shops)}
    catch {throw new PddError('拼多多归档无效，请核对店铺、周期、交易数据和售后数据。')}
    const result=this.db.prepare(`INSERT INTO pdd_reports(profile,start,end,captured,payload) VALUES(?,?,?,?,?)
      ON CONFLICT(profile,start,end) DO UPDATE SET captured=excluded.captured,payload=excluded.payload
      WHERE excluded.captured>pdd_reports.captured`)
      .run(this.profile,batch.start,batch.end,Date.parse(batch.collectedAt),JSON.stringify(batch))
    if (!result.changes) throw new PddError('已有相同或较新的拼多多归档，未覆盖。')
    return batch
  }
}

export class PddJobs {
  readonly archive:PddArchive
  private collect:PddDriver
  private openShop?:OpenShop
  private controller?:AbortController
  private job:PddJob
  finished=Promise.resolve()

  constructor(archive:PddArchive,collect:PddDriver,open?:OpenShop) {
    this.archive=archive
    this.collect=collect
    this.openShop=open
    this.job={state:'idle',id:'',message:'',completed:0,total:archive.shops.length}
  }

  get busy() {return !!this.controller}
  view() {return collectionView(this.job)}

  usable(range:Range) {
    if (samePdd(this.job,range) && this.job.state!=='done') return
    return this.archive.read(range)
  }

  private requireIdle() {
    if (this.busy) throw new PddError('请先关闭拼多多后台或等待本次任务完成。')
  }

  importBatch(raw:unknown) {
    this.requireIdle()
    const {start,end,shops}=this.archive.save(raw)
    this.job={id:randomUUID(),state:'done',range:{start,end},completed:shops.length,total:shops.length,message:'已导入拼多多归档。'}
  }

  open(input?:unknown) {
    this.requireIdle()
    const shops=this.archive.shops
    const shop=input??shops[0]??''
    if (typeof shop!=='string' || (shops.length ? !shops.includes(shop) : shop!=='')) throw new PddError('请选择已配置的拼多多店铺。')
    if (!this.openShop) throw new PddError('当前环境无法打开拼多多后台。')
    return this.begin(shop)
  }

  start(input:unknown) {
    this.requireIdle()
    if (!this.archive.shops.length) throw new PddError('请先配置要使用的拼多多店铺。')
    const request=(input??{}) as PddRequest
    const {date,period}=request
    const manualRange=manualRangeFor(request,PddError)
    const range=typeof date==='string' && rangeFor(date,period)
    if (!range || range.start<'2000-01-01') throw new PddError('请选择已结束的报告日期和周期。')
    return this.begin(range,manualRange)
  }

  stop(id:unknown) {
    if (this.job.id!==id || this.job.state!=='running') throw new PddError('任务状态已变化，请刷新进度。')
    this.job.state='stopping'
    this.job.message=this.job.range?'正在停止拼多多采集':'正在关闭拼多多后台'
    this.controller?.abort()
    return this.view()
  }

  private begin(target:Range|string,manualRange?:Range) {
    const range=typeof target==='string'?undefined:target
    this.controller=new AbortController()
    this.job={id:randomUUID(),state:'running',range,total:range?this.archive.shops.length:1,completed:0,
      message:range?'正在读取拼多多经营数据':'正在打开拼多多商家后台'}
    if (manualRange) this.job.manualRange=manualRange
    this.finished=this.run(target,this.controller.signal)
    return this.view()
  }

  private async run(target:Range|string,signal:AbortSignal) {
    const job=this.job
    const progress:Progress=(message,completed)=>{
      if (!signal.aborted && job.state==='running') Object.assign(job,{message:clean(message),completed})
    }
    try {
      if (typeof target==='string') {
        await this.openShop!(target,signal,progress)
        signal.throwIfAborted()
        job.message='已关闭拼多多商家后台。'
      } else {
        for (const part of collectionRanges(target,job.manualRange)) {
          signal.throwIfAborted()
          Object.assign(job,{range:part,completed:0,message:'正在读取拼多多经营数据'})
          const raw=await this.collect(part,signal,progress)
          signal.throwIfAborted()
          this.archive.save(raw,part)
        }
        job.message='已更新拼多多经营数据。'
      }
      job.completed=job.total
      job.state='done'
    } catch (error) {
      job.state=signal.aborted?'stopped':'failed'
      job.message=signal.aborted ? (job.range?'拼多多采集已停止，保留上次归档。':'已关闭拼多多商家后台。')
        : error instanceof PddError ? clean(error.message) : '拼多多任务未完成，请检查登录、店铺权限和网络。'
    } finally {this.controller=undefined}
  }
}
