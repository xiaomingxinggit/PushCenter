import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import type { Contact, StudioGroup } from '../../src/runtime.ts'
import { clean } from '../../src/center/common.ts'
import { DeliveryBlocked, parseStudioGroup } from './delivery.ts'
import { syncSchedule } from './fresh.ts'

const phases: Record<string, string> = {
  FOCUS: '等待钉钉进入前台，请点一下钉钉主窗口',
  READY: '正在搜索全新直播间排班表',
  OPENED: '已打开排班表，正在刷新',
  REFRESH: '正在等待文档刷新',
  DOWNLOAD: '正在下载 Excel 原件',
  SAVED: '正在校验排班表',
}

function dingTalkOptions(timeout:number) {
  return {windowsHide:true,timeout,env:{...process.env,PUSHCENTER_DINGTALK_TIMEOUT_MS:String(timeout)}}
}

export async function recognizeScreenshot(executable:string, bytes:Uint8Array):Promise<string[]> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength<45 || bytes.byteLength>8*1024*1024)
    throw new Error('请提供不超过 8 MB 的 PNG 截图。')
  const png=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const width=png.readUInt32BE(16), height=png.readUInt32BE(20)
  if (png.subarray(0,16).toString('hex')!=='89504e470d0a1a0a0000000d49484452' ||
      png.subarray(-12).toString('hex')!=='0000000049454e44ae426082' ||
      !width || !height || Math.max(width,height)>10000 || width*height>16_000_000)
    throw new Error('PNG 截图无效或尺寸过大，请裁剪到资料区域。')
  if (process.platform!=='win32') throw new Error('截图识别需要 Windows 简体中文 OCR。')
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,['ocr-screenshot'],{windowsHide:true,timeout:20000,stdio:['pipe','pipe','ignore']})
    let output=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(chunk:string)=>{ output+=chunk })
    child.once('error',()=>reject(new Error('无法启动本机截图识别组件，请重新安装。')))
    child.stdin.on('error',()=>reject(new Error('无法读取截图，请重新选择。')))
    child.once('close',code=>{
      const lines=output.trim().split(/\r?\n/)
      if (code===0 && lines.at(-1)==='OCR_DONE') {
        resolve(lines.filter(line=>line.startsWith('OCR ')).map(line=>clean(line.slice(4))).filter(Boolean))
      } else {
        reject(new Error(lines.find(line=>line.startsWith('ERROR '))?.slice(6) || '截图识别未完成，请裁剪后重试。'))
      }
    })
    child.stdin.end(png)
  })
}

export async function downloadRoster(executable: string, dir: string, progress: (text: string) => void) {
  if (process.platform !== 'win32') throw new Error('自动同步需要 Windows 桌面端，请手动导入排班表。')
  return syncSchedule(dir, path => new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [basename(path)], { ...dingTalkOptions(55000), stdio: ['ignore', 'pipe', 'ignore'] })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output += chunk
      const last = output.trim().split(/\r?\n/).at(-1) ?? ''
      if (phases[last]) progress(phases[last])
    })
    child.once('error', () => reject(new Error('无法启动钉钉同步组件，请重新安装桌面版。')))
    child.once('close', code => {
      const lines = output.trim().split(/\r?\n/)
      if (code === 0 && lines.includes('SAVED')) return resolve()
      const error = lines.find(line => line.startsWith('ERROR '))?.slice(6)
      reject(new Error(error || '等待钉钉下载超时，请确认已登录并重新同步。'))
    })
  }))
}

export async function locateContact(executable: string, id: string, name: string, contact: Contact, mode: 'contact' | 'send-picture' = 'contact') {
  return runDelivery(executable,[mode,id,name],[contact.nickname,contact.realName,contact.role,contact.department ?? ''],
    mode==='contact' ? 'ATTACHMENT_READY' : 'PICTURE_SUBMITTED')
}

type GroupFile = { id:string; filename:string }

export async function studioGroup(executable:string, group:StudioGroup, file?:GroupFile) {
  if (group.confidential === false || !/^[\p{L}\p{N}]{2,24}$/u.test(group.name))
    throw new Error('原主播日报任务仅支持已核对的内部保密群。')
  return runGroup(executable,'studio-group',group,file)
}

export async function reportGroup(executable:string, group:StudioGroup, file?:GroupFile) {
  return runGroup(executable,'report-group',group,file)
}

function runGroup(executable:string, mode:'studio-group'|'report-group', group:StudioGroup, file?:GroupFile) {
  const {name,organization,members,confidential}=parseStudioGroup(group)
  if (file && (!/^[0-9a-f]{32}$/.test(file.id) || (file.filename!=='直播间-日报.png' &&
    !(mode==='report-group' && /^(?:直播间|抖店|抖音数据|视频组|拼多多)-[日周月]报\.png$/.test(file.filename))))) {
    throw new Error('群聊仅支持指定的日报、周报或月报图片。')
  }
  const args=file ? ['send-'+mode,file.id,file.filename] : ['check-'+mode]
  const fields=[name,organization,String(members)]
  if (mode==='report-group') fields.push(confidential===false ? 'internal' : 'confidential')
  return runDelivery(executable,args,fields,
    file ? 'PICTURE_SUBMITTED' : 'STUDIO_GROUP_VERIFIED')
}

export class StudioGroupBlocked extends DeliveryBlocked {}
export class DeliveryUncertain extends Error {
  constructor() { super('已请求发送，结果待核实。请先查看钉钉会话，避免重复发送。') }
}

export function deliveryError(mode:string,code:number|null,lines:string[]) {
  if (lines.includes('SUBMITTING') || lines.includes('PICTURE_SUBMITTED')) {
    return new DeliveryUncertain()
  }
  const message=lines.find(line=>line.startsWith('ERROR '))?.slice(6)
  if (lines.includes('TIMEOUT')) return new Error('钉钉操作超时，请核对窗口和当前批次。')
  if ((mode==='send-studio-group' || mode==='send-report-group') && code===1 && message && lines.includes('STUDIO_GROUP_BLOCKED') &&
    !lines.includes('STUDIO_GROUP_VERIFIED')) return new StudioGroupBlocked(message)
  if (code===1 && message) return new DeliveryBlocked(message)
  return new Error(message || '未完成钉钉会话核对，请检查登录与窗口。')
}

async function runDelivery(executable:string, args:string[], fields:string[], success:string) {
  if (process.platform !== 'win32') throw new Error('钉钉推送需要 Windows 桌面端。')
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      ...dingTalkOptions(45000), stdio: ['pipe', 'pipe', 'ignore'],
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { output += chunk })
    child.once('error', () => reject(new Error('无法启动钉钉搜索组件。')))
    child.stdin.on('error', () => reject(new Error('推送对象信息未能传递。')))
    child.stdin.end([...fields, ''].join('\n'), 'utf8')
    child.once('close', code => {
      const lines = output.trim().split(/\r?\n/)
      if (code === 0 && lines.includes(success)) return resolve()
      reject(deliveryError(args[0],code,lines))
    })
  })
}
