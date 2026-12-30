import { randomUUID } from 'node:crypto'
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Contact, Delivery, Preview, PictureBatch, BatchResult, StudioGroup } from '../../src/runtime.ts'
import { calendarDays, clean, douyinRange, intervalLabel, periodRange, rangeFor, titles, validDay, type Period, type Range } from '../../src/center/common.ts'
import { attachmentName, douyinPage, reportTitles, type DouyinPictureScale, type PictureLayout, type Scope } from '../../src/center/attachments.ts'
import { segmentKeys, shopNames, tradeSource } from '../../src/modules/operations/model.ts'
import { shortStore } from '../../src/center/shops.ts'

type Selection = { date: string; period: Period; kind: Scope }
type Locate = (id: string, name: string, contact: Contact) => Promise<void>
export type Capture = (html: string, layout?: PictureLayout, pictureScale?: DouyinPictureScale) => Promise<Buffer>

export class DeliveryBlocked extends Error {}
export class DeliveryStopped extends Error {}

const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"/>'

export type ReportOriginal=(range:Range,period:Period,kind:'video'|'pdd')=>string|undefined

function validDouyin(body:string,range:Range,period:Period) {
  const page=douyinPage(body)
  const dates=calendarDays(range)
  if (!page || page.period!==period || page.days!==dates.length ||
      (page.layout!==period && !(period==='month' && page.layout==='split')) ||
      !body.includes('<article id="douyin-page" data-source="'+tradeSource+'"') ||
      !body.includes('<section class="goalSection" data-month="'+range.end.slice(0,7)+'"')) return false
  const labels=shopNames.map(name=>clean(shortStore(name)))
  const cards=Array.from(body.matchAll(/data-trend-shop="([^"]+)"/g),m=>m[1])
  if (cards.length!==labels.length || cards.some((name,i)=>name!==labels[i])) return false

  // 自然周分段时，各段保留月累计、周小计，最后一段另有全期汇总。
  const split=page.layout==='split'
  const sections:string[][]=[]
  for (const date of dates) {
    if (!sections.length || (split && new Date(date).getUTCDay()===1)) sections.push(['month'])
    sections.at(-1)!.push(date)
  }
  if (split) for (const columns of sections) columns.push('part')
  if (period==='week') sections[0].push('previous')
  if (period!=='day') sections.at(-1)!.push('total')
  const metrics=['gmv','gsv','ad','estimatedCommission','roi','netRoi']
  const blocks=Array.from(body.matchAll(/<tbody data-store="([^"]+)"[^>]*>([\s\S]*?)<\/tbody>/g))
  if (blocks.length!==sections.length*labels.length) return false
  for (const [i,[,name,rows]] of blocks.entries()) {
    const columns=sections[Math.floor(i/labels.length)]
    const cells=Array.from(rows.matchAll(/<td data-column="([^"]+)" data-value="(\w+)"/g))
    if (name!==labels[i%labels.length] || cells.length!==columns.length*metrics.length ||
        cells.some(([,column,metric],j)=>column!==columns[j%columns.length] || metric!==metrics[Math.floor(j/columns.length)])) return false
  }

  const tables=Array.from(body.matchAll(/<table class="channel" data-channel-shop="([^"]+)"[^>]*>([\s\S]*?)<\/table>/g))
  if (tables.length!==labels.length) return false
  return tables.every(([,name,rows],i)=>{
    const expected=new Set(segmentKeys.flatMap(key=>metrics.filter(id=>id!=='estimatedCommission').map(id=>key+':'+id)))
    const cells=rows.matchAll(/<td data-segment="(\w+)" data-metric="(\w+)"/g)
    for (const [,key,id] of cells) if (!expected.delete(key+':'+id)) return false
    return name===labels[i] && !expected.size
  })
}

function checkDocument(html: string, title: string, range: Range, kind: Scope, period:Period) {
  const interval=intervalLabel(range)
  const bad = new Error('报告内容与预览周期或模板不符，请重新生成。')
  // 视频标题可包含网址等普通文字。仅跳过模板内已经过 React 转义的纯文本，仍检查所有标签及属性。
  const markup=kind==='video' ? html.replace(/<span class="video-title">[^<>]*<\/span>/g,'') : html
  if (typeof html !== 'string' || html.length > 4 * 1024 * 1024 ||
    !html.startsWith('<!DOCTYPE html><html lang="zh-CN"><head>') || !html.endsWith('</body></html>')
    || !html.replaceAll('&#x27;', "'").includes(policy) || !html.includes('<title>' + title + ' ' + interval + '</title>')
    || !html.includes('<h1>' + title + '</h1>')
    || /<\s*(script|iframe|form|object|embed|link|a\b|svg|base\b)|\son\w+\s*=|https?:|javascript:|<meta\s+http-equiv=["']?refresh/i.test(markup)) throw bad
  const body = html.slice(html.indexOf('<body>'))
  const ops = body.includes('<article id="op-page"')
  const douyin = body.includes('<article id="douyin-page"')
  const video = body.includes('<article id="video-page"')
  const pdd = body.includes('<article id="pdd-page"')
  const hosts = body.includes('class="pc-section pc-people"') && body.includes('class="pc-person"')
  if (ops !== (kind === 'shop') || douyin !== (kind==='douyin') || hosts !== (kind === 'studio') ||
      video !== (kind==='video') || pdd !== (kind==='pdd')) throw bad
  if (douyin && (!body.includes(interval.replaceAll('-','.')) || !validDouyin(body,range,period))) throw bad
  if (ops && !body.includes('<article id="op-page" data-source="'+tradeSource+'"')) {
    throw new Error('请用全店成交分析的成交概览重新生成报告。')
  }
  if (ops && (body.split('class="op-store"').length !== 4 || ['refundRate', 'adRate', 'totalRate'].some(key =>
    body.split('class="op-rate" data-metric="' + key + '"').length !== 2) ||
    !body.includes(interval.replaceAll('-', '.')) || shopNames.some(shop => !body.includes('<h2>' + shop + '</h2>')))) throw bad
  if (body.includes('<input') || body.split('<article ').length !== 2 ||
    (kind === 'studio' && (!body.includes('class="pc-ratio"') || !body.includes('class="pc-bars"')))) throw bad
}

export function parsePreview(raw: unknown, original?:ReportOriginal) {
  const { name, bytes, date, period, kind, images, layout='phone' } = (raw ?? {}) as Preview & Selection
  if (layout!=='phone' && !(kind==='douyin' && ['desktop','wide'].includes(layout))) throw new Error('报告图片版式无效。')
  const range = typeof date === 'string' && validDay(date) && (kind === 'studio' && period === 'day'
    ? { start:date, end:date } : kind==='douyin' ? douyinRange(date, period) : rangeFor(date, period))
  if (!range || typeof kind!=='string' || !Object.hasOwn(reportTitles,kind) || !(bytes instanceof Uint8Array) || !bytes.length ||
    bytes.length > 4 * 1024 * 1024 || !Array.isArray(images)) throw new Error('请选择有效的报告。')
  const title = reportTitles[kind] + titles[period]
  if (name !== title + '_' + range.start + '.html') throw new Error('报告名称与周期不符。')
  const html = new TextDecoder('utf-8', { fatal:true }).decode(bytes)
  checkDocument(html,title,range,kind,period)
  // 按本机配置及本期归档重新渲染，逐字比对店铺、指标及日期。
  if ((kind==='video' || kind==='pdd') && original?.(range,period,kind)!==html) {
    const source=kind==='video' ? '视频组报告与本期千川归档' : '拼多多报告与本期经营归档'
    throw new Error(source+'不符，请重新读取后再预览。')
  }
  if (images.length !== 1 || images[0]?.kind !== kind || images[0].html !== html) {
    throw new Error('图片与原始报告不符。')
  }
  return { name, bytes, date, period, kind, images, range, ...(kind==='douyin' ? {layout:'desktop' as const} : {}) }
}

export function parseDelivery(raw: unknown, original?:ReportOriginal) {
  const {range:_range,...preview} = parsePreview(raw,original)
  const { contact, format } = raw as Delivery
  if (format !== 'html' && !preview.images.some(img => img.kind === format)) throw new Error('请选择附件类型。')
  return { ...preview, format, contact: parseContact(contact) }
}

export function parseContact(raw: unknown): Contact {
  const { nickname, realName, role, department = '' } = (raw ?? {}) as Contact
  if (![nickname, realName, role].every(v => typeof v === 'string' && /^[\p{L}\p{N}]{2,24}$/u.test(v))) {
    throw new Error('请填写准确的钉钉昵称、姓名和职务，每项 2 到 24 个中文、字母或数字。')
  }
  if (typeof department !== 'string' || department.length > 140 || (department && !/^[\p{L}\p{N}（）()]+(?:-[\p{L}\p{N}（）()]+)*$/u.test(department))) {
    throw new Error('部门请填写钉钉单聊标题下的完整组织路径，用短横线连接。')
  }
  return department ? { nickname, realName, role, department } : { nickname, realName, role }
}

export function parseStudioGroup(raw:unknown):StudioGroup {
  const {name,organization,members,confidential}=(raw ?? {}) as StudioGroup
  if (typeof name!=='string' || name.trim()!==name || !/^[\u3400-\u9fffA-Za-z0-9（）() _-]{2,48}$/.test(name) ||
    typeof organization!=='string' || !/^[\p{L}\p{N}（）()_-]{2,80}$/u.test(organization) ||
    !Number.isInteger(members) || members<2 || members>100000 ||
    (confidential!==undefined && typeof confidential!=='boolean')) {
    throw new Error('请核对钉钉群名、所属企业、群类型和群人数。')
  }
  return confidential===undefined ? {name,organization,members} : {name,organization,members,confidential}
}

// 人数变化或页面重载不允许自动重发。历史主播群的键保持不变。
export const reportGroupKey=(date:string,group:StudioGroup,kind:Scope,period:Period='day')=>{
  let key=date
  if (period!=='day') {
    const range=periodRange(date,period)
    key=period+':'+range.start
    // 抖音传入已核验的截止日。仅未结束的周、月另记，完整周期沿用历史键。
    if (kind==='douyin' && date!==range.end) key+=':through:'+date
  }
  return [kind+'-group',key,group.organization.replaceAll('（','(').replaceAll('）',')'),group.name.replaceAll('（','(').replaceAll('）',')')].join(':')
}
export const studioGroupKey=(date:string,group:StudioGroup)=>reportGroupKey(date,group,'studio')

export function registeredGroups(groups:unknown,saved:StudioGroup[]):StudioGroup[] {
  if (!Array.isArray(groups) || !groups.length || groups.length>saved.length) throw new Error('请选择已核验的群。')
  const selected=groups.map(raw=>{
    const g=parseStudioGroup(raw)
    const match=saved.find(item=>item.name===g.name && item.organization===g.organization &&
      item.members===g.members && (item.confidential??true)===(g.confidential??true))
    if (!match) throw new Error('群资料已变化，请重新核对。')
    return match
  })
  const keys=selected.map(g=>studioGroupKey('',g))
  if (new Set(keys).size!==keys.length) throw new Error('请勿重复选择同一个群。')
  return selected
}

function checkGroupReport(report:ReturnType<typeof parsePreview>) {
  const html=report.images[0].html
  if (html.includes('class="pc-warning"')) throw new Error('群聊仅支持无数据警告的独立报告。')
  const body=html.slice(html.indexOf('<body>'))
  const daily=report.period==='day'
  const day=intervalLabel(report.range).replaceAll('-','.')
  if (report.kind==='studio') {
    const heading=daily?'<time dateTime="'+report.date+'">'+day+'<span>':'<time>'+day+'</time>'
    if (body.match(/<time\b/gi)?.length!==1 || !body.includes(heading)) {
      throw new Error('主播报告正文日期与推送日期不符，请重新生成。')
    }
  } else {
    const header=body.match(/<header class="edition-head">([\s\S]*?)<\/header>/)?.[1]
    if (!header?.includes('<h1>'+reportTitles[report.kind]+titles[report.period]+'</h1>') ||
      !(header.includes('<span>'+day+'</span>') || (daily && header.includes('<span>'+day+'　周')))) {
      throw new Error('报告正文日期与推送日期不符，请重新生成。')
    }
  }
}

// 单次群任务独立于定时计划。只允许主播日报原稿，不能夹带单聊、运营图片或 HTML。
export async function sendStudioGroup(root:string, raw:unknown, saved:StudioGroup|null, capture:Capture,
  submit:(key:string,group:StudioGroup,file:{id:string;filename:string})=>Promise<void>):Promise<BatchResult> {
  const report=parsePreview(raw)
  const request=raw as {group:StudioGroup}
  const group=parseStudioGroup(request.group)
  if (!saved || group.confidential===false || saved.confidential===false || saved.name!==group.name || saved.organization!==group.organization || saved.members!==group.members) {
    throw new Error('主播日报群资料已变化，请重新核对。')
  }
  if (report.kind!=='studio' || report.period!=='day' || 'contacts' in request || 'groups' in request ||
    'contact' in request || 'formats' in request || 'format' in request) {
    throw new Error('群聊仅支持无数据警告的独立主播业绩日报。')
  }
  checkGroupReport(report)
  const html=report.images[0].html
  const id=randomUUID().replaceAll('-','')
  const directory=join(root,id)
  await mkdir(root,{recursive:true})
  await mkdir(directory,{mode:0o700})
  try {
    const filename=attachmentName(report.name,'studio')
    await writeFile(join(directory,filename),await capture(html),{flag:'wx',mode:0o600})
    await submit(studioGroupKey(report.date,group),group,{id,filename})
    return {submitted:1}
  } finally {
    await rm(directory,{recursive:true,force:true,maxRetries:2}).catch(()=>undefined)
  }
}

// 只在本次服务的手动导出和复制之间复用最后一张图。每次先核验原稿，定时和推送独立渲染。
export function sharePreviewCapture(capture: Capture): Capture {
  let last: { html: string; layout?: PictureLayout; pictureScale?: DouyinPictureScale; png: Promise<Buffer> } | undefined
  return (html,layout,pictureScale) => {
    if (last?.html === html && last.layout === layout && last.pictureScale === pictureScale) return last.png
    const png = capture(html,layout,pictureScale)
    last = { html, layout, pictureScale, png }
    void png.catch(() => { if (last?.png === png) last = undefined })
    return png
  }
}

// parsePreview 只接受与报告原稿相符的一张图。导出和剪贴板共用相同的模板核验及完整 PNG。
export async function renderPreviewPicture(raw: unknown, capture: Capture, original?:ReportOriginal) {
  const {name, images:[{kind,html}], layout} = parsePreview(raw,original)
  return {filename:attachmentName(name,kind), data:await capture(html,layout)}
}

export async function savePictures(directory: string, schedule: string, raw: unknown, capture: Capture, original?:ReportOriginal) {
  if (resolve(directory).toLowerCase() === resolve(schedule).toLowerCase()) throw new Error('排班文件夹仅存放排班表，请选择其他图片目录。')
  const {filename,data}=await renderPreviewPicture(raw,capture,original)
  try {
    await writeFile(join(directory, filename), data, { flag: 'wx', mode: 0o600 })
    return [filename]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('目录已有同名图片，请选择其他目录。')
    throw error
  }
}

export async function prepareAttachment(root: string, raw: unknown, locate: Locate, capture?: Capture, original?:ReportOriginal) {
  const { name, bytes, contact, format, images, layout } = parseDelivery(raw,original)
  const filename = attachmentName(name, format)
  let data = bytes
  if (format !== 'html') {
    const source = images.find(img => img.kind === format)
    if (!capture || !source) throw new Error('无法生成图片。')
    data = await capture(source.html,layout)
  }
  const id = randomUUID().replaceAll('-', '')
  const directory = join(root, id)
  await mkdir(root, { recursive: true })
  await mkdir(directory, { mode: 0o700 })
  const file = join(directory, filename)
  try {
    await writeFile(file, data, { mode: 0o600, flag: 'wx' })
    await locate(id, filename, contact)
  } catch (error) {
    await rm(file, { force: true })
    await rmdir(directory)
    throw error
  }
}

export function registeredContacts(contacts: unknown, saved: Contact[]) {
  if (!Array.isArray(contacts) || !contacts.length || contacts.length > saved.length) {
    throw new Error('请选择常用联系人。')
  }
  const people = contacts.map(rawPerson => {
    const p = parseContact(rawPerson)
    if (!p.department) throw new Error('直接发送图片前请补充完整部门。')
    const match = saved.find(c => c.nickname === p.nickname && c.realName === p.realName &&
      c.role === p.role && c.department === p.department)
    if (!match) throw new Error('联系人资料已变化，请重新核对。')
    return match
  })
  if (new Set(people).size !== people.length) throw new Error('请勿重复选择联系人。')
  return people
}

type BatchHandlers = {
  reportOriginal?:ReportOriginal
  contacts: Contact[]
  begin: (batchId:string,total:number) => void
  capture: Capture
  submit: Locate
  groups?: StudioGroup[]
  submitGroup?: (id:string,filename:string,group:StudioGroup,date:string,kind:Scope,period:Period)=>Promise<void>
  progress?: (submitted:number) => void
}

// 先核对全部目标，生成一份图片，再按界面的确认顺序逐一提交。状态不明时停止。
export async function sendPictures(root: string, raw: unknown, handlers: BatchHandlers): Promise<BatchResult> {
  const report = parsePreview(raw,handlers.reportOriginal)
  const { batchId, contacts, groups = [], formats } = raw as PictureBatch
  if (typeof batchId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(batchId)) {
    throw new Error('推送批次无效。')
  }
  if (!Array.isArray(contacts) || !Array.isArray(groups) || (!contacts.length && !groups.length)) {
    throw new Error('请选择联系人或群聊。')
  }
  const people = contacts.length ? registeredContacts(contacts, handlers.contacts) : []
  const chats = groups.length ? registeredGroups(groups, handlers.groups ?? []) : []
  if (chats.length) {
    if (!handlers.submitGroup) throw new Error('当前环境无法发送到群聊。')
    checkGroupReport(report)
  }
  if (!Array.isArray(formats) || formats.length !== 1 || formats[0] !== report.kind) {
    throw new Error('请选择当前预览的图片。')
  }
  handlers.begin(batchId,people.length+chats.length)
  const id = randomUUID().replaceAll('-', '')
  const directory = join(root, id)
  await mkdir(root, { recursive:true })
  await mkdir(directory, { mode:0o700 })
  let submitted = 0
  try {
    const filename = attachmentName(report.name,report.kind)
    await writeFile(join(directory,filename), await handlers.capture(report.images[0].html,report.layout), { flag:'wx', mode:0o600 })
    for (const target of [...people,...chats]) {
      try {
        if ('nickname' in target) await handlers.submit(id,filename,target)
        else await handlers.submitGroup!(id,filename,target,report.kind==='douyin'?report.range.end:report.range.start,report.kind,report.period)
        submitted++
        handlers.progress?.(submitted)
      } catch (e) {
        const message = e instanceof Error ? clean(e.message) : ''
        const safe = /^[\u4e00-\u9fff]/.test(message) && !/https?:|[\\/]/i.test(message)
        return { submitted, error: safe ? message : '未确认提交，请在钉钉核对。',
          ...(e instanceof DeliveryStopped ? {stopped:true} : e instanceof DeliveryBlocked ? {blocked:true} : {}) }
      }
    }
    return { submitted }
  } finally {
    // 文件夹由本次调用独占。清理失败不能改变已提交消息的状态。
    await rm(directory, { recursive:true, force:true, maxRetries:2 }).catch(() => undefined)
  }
}
