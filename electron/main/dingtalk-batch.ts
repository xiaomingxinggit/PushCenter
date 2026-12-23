import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Contact, StudioGroup } from '../../src/runtime.ts'
import type { DingTalkStage } from '../../src/center/dingtalk-status.ts'
import { parseContact, parseStudioGroup } from './delivery.ts'
import { deliveryError, DeliveryUncertain } from './dingtalk.ts'

type Recipient = Contact | StudioGroup

function fields(target:Recipient) {
  if ('nickname' in target) {
    const {nickname,realName,role,department}=parseContact(target)
    if (!department) throw new Error('直接发送图片前请补充完整部门。')
    return [nickname,realName,role,department]
  }
  const {name,organization,members,confidential}=parseStudioGroup(target)
  return [name,organization,String(members),confidential===false?'internal':'confidential']
}

// 只把本次图片编号和固定文件名放在命令行。下一位收件人要等上一项完整确认并通过防重检查。
export function openDingTalkBatch(executable:string,id:string,filename:string,
  stage:(value:DingTalkStage)=>void,guard:()=>void,timeout=45000) {
  if (process.platform!=='win32') throw new Error('钉钉推送需要 Windows 桌面端。')
  if (!/^[0-9a-f]{32}$/.test(id) || !/^(?:直播间|抖店|抖音数据|视频组|拼多多)-[日周月]报\.png$/.test(filename))
    throw new Error('推送图片名称无效。')
  const child=spawn(executable,['send-batch',id,filename],{
    windowsHide:true,stdio:['pipe','pipe','ignore'],
    env:{...process.env,PUSHCENTER_DINGTALK_TIMEOUT_MS:String(timeout)},
  })
  const output=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  let fault:Error|undefined
  let ended=false,busy=false,index=0
  const closed=new Promise<number|null>(resolve=>{
    child.once('error',()=>{fault=new Error('无法启动钉钉推送组件。')})
    child.stdin.on('error',()=>{fault??=new Error('钉钉推送组件连接已中断。')})
    child.once('close',code=>{ended=true;resolve(code)})
  })

  async function send(target:Recipient) {
    if (ended) throw new Error('本次钉钉推送已结束。')
    if (busy) throw new Error('正在处理上一位收件人。')
    const contact='nickname' in target
    const values=fields(target)
    busy=true
    const number=++index
    const timer=setTimeout(()=>{
      fault=new Error('钉钉操作超时，已停止。')
      child.kill()
    },timeout)
    const lines:string[]=[]
    const verified=()=>contact ? !lines.length : lines.length===1 && lines[0]==='STUDIO_GROUP_VERIFIED'
    const gates=['prepare','paste','submit'] as const
    let next=0
    let denied:unknown
    try {
      child.stdin.write([(contact?'CONTACT ':'GROUP ')+number,...values,''].join('\n'))
      for (;;) {
        const item=await output.next()
        if (item.done) break
        const line=item.value
        if (line==='SUBMITTING' || line==='PICTURE_SUBMITTED') {
          if (next!==gates.length || lines.includes(line) || (line==='PICTURE_SUBMITTED' && lines.at(-1)!=='SUBMITTING'))
            throw new DeliveryUncertain()
          lines.push(line)
          continue
        }
        if (denied) continue
        if (line.startsWith('STAGE ')) {
          const step=line.slice(6)
          if (step==='launch'||step==='search'||step==='ocr'||step==='verify') stage(step)
        } else if (line.startsWith('GATE ')) {
          const step=gates[next]
          if (!step || line!=='GATE '+number+' '+step || !verified() || fault)
            throw new Error('钉钉推送步骤异常，已停止。')
          stage(step)
          try {guard()} catch(error) {
            denied=error
            child.stdin.end('STOP\n')
            continue
          }
          child.stdin.write('CONTINUE '+number+' '+step+'\n')
          next++
        } else if (line.startsWith('DONE ')) {
          if (fault || line!=='DONE '+number || next!==gates.length || lines.length!==(contact?2:3) || lines.at(-2)!=='SUBMITTING' ||
            lines.at(-1)!=='PICTURE_SUBMITTED') throw new Error('未收到完整的图片提交确认。')
          return
        } else if (line==='STUDIO_GROUP_BLOCKED'||line==='STUDIO_GROUP_VERIFIED'||line==='TIMEOUT'||line.startsWith('ERROR ')) {
          lines.push(line)
        }
      }
      const code=await closed
      if (denied) throw denied
      if (fault) throw fault
      throw deliveryError(contact?'send-picture':'send-report-group',code,lines)
    } catch (error) {
      ended=true
      child.stdin.end()
      // 一旦助手进入点击阶段，超时、管道中断、确认丢失都不能作为可重试的明确失败。
      if (lines.includes('SUBMITTING') || lines.includes('PICTURE_SUBMITTED') ||
        (next===gates.length && !lines.some(line=>line.startsWith('ERROR ')))) throw new DeliveryUncertain()
      throw error
    } finally {
      clearTimeout(timer)
      busy=false
    }
  }

  async function close() {
    ended=true
    child.stdin.end()
    const timer=setTimeout(()=>child.kill(),3000)
    try {await closed} finally {clearTimeout(timer)}
  }
  return {send,close}
}
