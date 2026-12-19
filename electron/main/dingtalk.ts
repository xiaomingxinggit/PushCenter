import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import type { Contact, StudioGroup } from '../../src/runtime.ts'
import { syncSchedule } from './fresh.ts'

const phases: Record<string, string> = {
  FOCUS: '等待钉钉进入前台，请点一下钉钉主窗口',
  READY: '正在搜索全新直播间排班表',
  OPENED: '已打开排班表，正在刷新',
  REFRESH: '正在等待文档刷新',
  DOWNLOAD: '正在下载 Excel 原件',
  SAVED: '正在校验排班表',
}

export async function downloadRoster(executable: string, dir: string, progress: (text: string) => void) {
  if (process.platform !== 'win32') throw new Error('自动同步需要 Windows 桌面端，请手动导入排班表。')
  return syncSchedule(dir, path => new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [basename(path)], { windowsHide: true, timeout: 55000, stdio: ['ignore', 'pipe', 'ignore'] })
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

export async function studioGroup(executable:string, group:StudioGroup, file?:{id:string;filename:string}) {
  const args=file ? ['send-studio-group',file.id,file.filename] : ['check-studio-group']
  return runDelivery(executable,args,[group.name,group.organization,String(group.members)],
    file ? 'PICTURE_SUBMITTED' : 'STUDIO_GROUP_VERIFIED')
}

export class StudioGroupBlocked extends Error {}

export function deliveryError(mode:string,code:number|null,lines:string[]) {
  if (lines.includes('SUBMITTING') || lines.includes('PICTURE_SUBMITTED')) {
    return new Error('已请求发送，结果待核实。请先查看钉钉会话，避免重复发送。')
  }
  const message=lines.find(line=>line.startsWith('ERROR '))?.slice(6)
  if (mode==='send-studio-group' && code===1 && message && lines.includes('STUDIO_GROUP_BLOCKED') &&
    !lines.includes('STUDIO_GROUP_VERIFIED')) return new StudioGroupBlocked(message)
  return new Error(message || '未完成钉钉会话核对，请检查登录与窗口。')
}

async function runDelivery(executable:string, args:string[], fields:string[], success:string) {
  if (process.platform !== 'win32') throw new Error('钉钉推送需要 Windows 桌面端。')
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true, timeout: 45000, stdio: ['pipe', 'pipe', 'ignore'],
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
