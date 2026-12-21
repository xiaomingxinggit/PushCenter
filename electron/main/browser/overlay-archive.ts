import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {mkdirSync} from 'node:fs'
import {open,unlink} from 'node:fs/promises'
import type {OverlayAction, OverlayList, OverlaySample} from '../../../src/center/assistant.ts'

type Meta=Pick<OverlaySample,'site'|'source'>
type Evidence=Pick<OverlaySample,'kind'|'guard'|'width'|'height'|'hasMask'|'text'|'buttons'> & {
  safeClose:number[];removable:boolean
}
type Analysis=Pick<OverlaySample,'analysis'|'action'|'reason'|'button'>
export type OverlayAnalyzer=(input:Evidence,signal:AbortSignal)=>Promise<unknown>
export type OverlayDecision={sampleId:number;action:OverlayAction;button?:number}

const categories={notice:'通知公告',promotion:'活动推荐',guide:'使用引导',mask:'残留遮罩',business:'业务操作',auth:'身份验证',unknown:'无法确认'}
const protectedText=/验证|滑块|拼图|滑动解锁|登录|登陆|扫码|授权|密码|密钥|身份认证|隐私|协议|口令|令牌|凭据|风控|captcha|verify|verification|slider|puzzle|log[ -]?in|sign[ -]?in|passw(?:or)?d|authorization|bearer|token|cookie|session[-_ ]?id|access[-_ ]?key|api[-_ ]?key|secret|sk-[a-z0-9_-]{8,}/i
const important=/确认|确定|支付|付款|下单|退款|同意|签署|充值|转账|提现|提交|发布|发送|保存更改|修改预算|开始投放|停止投放|立即投放|切换(?:账户|账号|店铺)|删除(?:计划|订单|账户)|是否|delete|publish|submit|confirm|checkout/i
const dismiss=/^(?:关闭(?:弹窗|窗口|引导|提示)?|我?知道了|跳过(?:引导)?|暂不(?:需要|使用)?|以后再说|稍后再说|下次再说|明白了|不感兴趣|忽略|关闭按钮|[x×✕✖]|close|dismiss|skip|got it|not now)$/i

function cleanText(value:string) {
  return value.replace(/[\u0000-\u001f\u007f\u00b7]+/g,' ').replace(/\s+/g,' ')
    .replace(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+\.\w+|[a-z\d+/_-]{28,}|(?:\d[ -]?){7,}/gi,'[已隐藏]').trim()
}

function evidence(raw:unknown):{id:string;data:Evidence} {
  const o=raw as Evidence & {id:string}
  if (!o || typeof o.id!=='string' || !/^[a-f\d-]{36}$/i.test(o.id) || !['dialog','floating','mask'].includes(o.kind) ||
    !['none','auth','business','form','loading','unknown'].includes(o.guard) ||
    ![o.width,o.height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1_000_000) ||
    typeof o.hasMask!=='boolean' || typeof o.removable!=='boolean' ||
    typeof o.text!=='string'||o.text.length>500 || !Array.isArray(o.buttons)||o.buttons.length>12||
    !o.buttons.every(s=>typeof s==='string'&&s.length<=60) || !Array.isArray(o.safeClose)||o.safeClose.length>12 ||
    !o.safeClose.every(n=>Number.isInteger(n)&&n>=0&&n<o.buttons.length))
    throw new Error('遮罩样本格式有误。')
  const content=[o.text,...o.buttons].join(' ')
  let guard=o.guard
  if (guard==='auth'||protectedText.test(content)||/私钥|助记词|银行卡|身份证|[?#&][^\s=]+\s*=/.test(content)) guard='auth'
  else if (important.test(content)) guard='business'
  const safe=guard==='none'||guard==='unknown'
  const buttons=safe?o.buttons.map(cleanText):[]
  const safeClose=o.safeClose.filter(i=>dismiss.test(buttons[i]??''))
  return {id:o.id,data:{guard,kind:o.kind,width:o.width,height:o.height,hasMask:o.hasMask,
    text:safe?cleanText(o.text):'',buttons,safeClose,removable:safe&&o.removable}}
}

function decide(data:Evidence,analysis:Analysis['analysis'],answer:unknown):Analysis {
  const {guard,removable,safeClose}=data
  const keep={analysis,action:'keep'} as const
  if (guard!=='none' && guard!=='unknown') return {...keep,reason:'保留验证、输入或业务操作'}
  if (analysis!=='ai') {
    if (guard!=='none') return {...keep,reason:'无法核实此弹窗'}
    const reason='本机规则识别为'+(data.kind==='mask'?'残留遮罩':'普通提示')
    if (safeClose.length) return {analysis,action:'click',button:safeClose[0],reason}
    return removable?{analysis,action:'remove',reason}:{...keep,reason:'未找到安全的关闭方式'}
  }
  const a=answer as {action:OverlayAction;category:keyof typeof categories;button?:number}
  if (!a || typeof a!=='object' || !Object.keys(a).every(k=>['action','category','button'].includes(k)) ||
    typeof a.category!=='string' || !Object.hasOwn(categories,a.category) || !['keep','click','remove'].includes(a.action))
    return {...keep,analysis:'error',reason:'模型结果无效，已保留'}
  const reason=categories[a.category]
  if (a.action==='keep' || ['business','auth','unknown'].includes(a.category)) return {...keep,reason}
  if (a.action==='click' && a.button!==undefined && safeClose.includes(a.button))
    return {analysis,reason,action:'click',button:a.button}
  if (a.action==='remove' && removable) return {analysis,reason,action:'remove'}
  return {...keep,reason:'操作未通过本机安全检查'}
}

// 每次出现生成新的主键。插入语句提交后才能请求分析，模型无权操作页面或直接写入归档。
export class OverlayArchive {
  private db:DatabaseSync
  private analyze:OverlayAnalyzer
  private timeout:number
  private stopped=new AbortController()
  private active=0
  private pending=new Set<()=>void>()
  private recent:number[]=[]

  constructor(directory:string,analyze:OverlayAnalyzer,timeout=3000) {
    mkdirSync(directory,{recursive:true})
    this.db=new DatabaseSync(join(directory,'overlay-samples.sqlite'))
    this.analyze=analyze
    this.timeout=timeout
    this.db.exec(`
      PRAGMA busy_timeout=1000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS overlay_samples(
        id INTEGER PRIMARY KEY, event TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, site TEXT NOT NULL, source TEXT NOT NULL,
        kind TEXT NOT NULL, guard TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, mask INTEGER NOT NULL,
        text TEXT NOT NULL, buttons TEXT NOT NULL, safeClose TEXT NOT NULL, removable INTEGER NOT NULL,
        analysis TEXT NOT NULL DEFAULT 'pending', reason TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT 'keep',
        button INTEGER, outcome TEXT NOT NULL DEFAULT 'pending', finished INTEGER
      ) STRICT;
      UPDATE overlay_samples SET analysis='interrupted' WHERE analysis='pending';
      UPDATE overlay_samples SET outcome='interrupted' WHERE outcome='pending';
    `)
  }

  private async classify(data:Evidence,signal:AbortSignal) {
    // 多店同时弹出时，所有样本都已在库中，按到达顺序分配空闲位置。
    if (this.active>=6) {
      await new Promise<void>((resolve,reject)=>{
        const run=()=>{
          this.pending.delete(run)
          signal.removeEventListener('abort',cancel)
          resolve()
        }
        const cancel=()=>{
          this.pending.delete(run)
          reject(signal.reason)
        }
        this.pending.add(run)
        signal.addEventListener('abort',cancel,{once:true})
      })
    } else this.active++
    let cancel!:()=>void
    try {
      signal.throwIfAborted()
      const interrupted=new Promise<never>((_,reject)=>{
        cancel=()=>reject(signal.reason)
        signal.addEventListener('abort',cancel,{once:true})
      })
      return await Promise.race([this.analyze(structuredClone(data),signal),interrupted])
    } finally {
      if (cancel) signal.removeEventListener('abort',cancel)
      const next=this.pending.values().next().value
      if (next) next()
      else this.active--
    }
  }

  async detect(meta:Meta,raw:unknown,signal?:AbortSignal):Promise<OverlayDecision> {
    const {id,data}=evidence(raw)
    const site=/^[a-z0-9.-]{1,253}$/i.test(meta.site)?meta.site:''
    const stamp=Date.now()
    const row=this.db.prepare(`INSERT INTO overlay_samples(event,created,site,source,kind,guard,width,height,mask,text,buttons,safeClose,removable)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event) DO NOTHING`).run(id,stamp,site,meta.source,data.kind,data.guard,
        data.width,data.height,Number(data.hasMask),data.text,JSON.stringify(data.buttons),JSON.stringify(data.safeClose),Number(data.removable))
    if (!row.changes) throw new Error('重复的遮罩事件。')
    const sampleId=Number(row.lastInsertRowid)
    const stop=this.stopped.signal
    const gone=()=>stop.aborted||signal?.aborted
    let analysis:Analysis['analysis']='interrupted',answer:unknown
    this.recent=this.recent.filter(t=>stamp-t<60000)
    if (!gone()) {
      // 防止异常网页连续重建节点造成无限调用。仍逐个归档、逐个判断，不复用上次的模型决定。
      if (this.recent.length>=60) analysis='limited'
      else {
        this.recent.push(stamp)
        const deadline=new AbortController()
        const timer=setTimeout(()=>deadline.abort(),this.timeout)
        const combined=AbortSignal.any([stop,deadline.signal,...(signal?[signal]:[])])
        try {
          answer=await this.classify(data,combined)
          analysis=answer===null?'offline':'ai'
        } catch {analysis=gone()?'interrupted':deadline.signal.aborted?'timeout':'error'}
        finally {clearTimeout(timer)}
      }
    }
    if (stop.aborted) return {sampleId,action:'keep'}
    const result=gone()?{analysis:'interrupted',action:'keep',reason:'原页面已变化'} as Analysis:decide(data,analysis,answer)
    this.db.prepare('UPDATE overlay_samples SET analysis=?,reason=?,action=?,button=? WHERE id=?')
      .run(result.analysis,result.reason,result.action,result.button??null,sampleId)
    if (gone()) this.finish({sampleId,id,outcome:'gone'})
    return {sampleId,action:result.action,...(result.button===undefined?{}:{button:result.button})}
  }

  finish(input:unknown) {
    const {id,sampleId,outcome}=(input??{}) as {id:string;sampleId:number;outcome:OverlaySample['outcome']}
    if (this.stopped.signal.aborted || typeof id!=='string' || !Number.isSafeInteger(sampleId) ||
      !['closed','removed','kept','gone','changed','blocked','failed'].includes(outcome)) return false
    return !!this.db.prepare(`UPDATE overlay_samples SET outcome=?, finished=? WHERE id=? AND event=?
      AND outcome='pending' AND analysis!='pending'`).run(outcome,Date.now(),sampleId,id).changes
  }

  private rows(before:number,count:number) {
    const rows=this.db.prepare('SELECT id AS sampleId,created,site,source,kind,guard,width,height,mask AS hasMask,'+
      'text,buttons,safeClose,removable,analysis,reason,action,button,outcome,finished FROM overlay_samples WHERE id<? ORDER BY id DESC LIMIT ?')
      .all(before,count)
    return rows.map(row=>({...row,hasMask:!!row.hasMask,removable:!!row.removable,
      buttons:JSON.parse(String(row.buttons)),safeClose:JSON.parse(String(row.safeClose)),button:row.button??undefined})) as OverlaySample[]
  }

  list(before?:number):OverlayList {
    if (before!==undefined && (!Number.isSafeInteger(before)||before<=0)) throw new Error('样本页码无效。')
    const rows=this.rows(before??Number.MAX_SAFE_INTEGER,31)
    const samples=rows.slice(0,30)
    return {samples,more:rows.length>30,total:Number(this.db.prepare('SELECT COUNT(*) AS total FROM overlay_samples').get()!.total)}
  }

  async exportSamples(path:string) {
    const file=await open(path,'wx',0o600).catch((error:NodeJS.ErrnoException)=>{
      throw new Error(error.code==='EEXIST'?'文件已存在，请换一个名称。':'无法创建样本文件，请检查目录权限。')
    })
    let count=0,before=Number.MAX_SAFE_INTEGER
    try {
      for (;;) {
        const batch=this.rows(before,250)
        if (!batch.length) break
        await file.writeFile(batch.map(row=>JSON.stringify(row)+'\n').join(''))
        before=batch.at(-1)!.sampleId
        count+=batch.length
      }
      await file.close()
      return count
    } catch {
      await file.close().catch(()=>{})
      await unlink(path).catch(()=>{})
      throw new Error('样本导出失败，请检查本机存储。')
    }
  }

  close() {
    if (this.stopped.signal.aborted) return
    this.stopped.abort()
    this.db.close()
  }
}
