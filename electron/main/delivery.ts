import { randomUUID } from 'node:crypto'
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Contact, Delivery, Preview, PictureBatch, BatchResult, StudioGroup } from '../../src/runtime.ts'
import { clean, intervalLabel, rangeFor, titles, validDay, type Period } from '../../src/center/common.ts'
import { attachmentName, type Picture, type Scope } from '../../src/center/attachments.ts'
import { shopNames, tradeSource } from '../../src/modules/operations/model.ts'

type Selection = { date: string; period: Period; kind: Scope }
type Locate = (id: string, name: string, contact: Contact) => Promise<void>
type Capture = (html: string) => Promise<Buffer>

const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"/>'

function checkDocument(html: string, title: string, interval: string, kind: Scope) {
  const bad = new Error('报告内容与预览周期或模板不符，请重新生成。')
  if (typeof html !== 'string' || html.length > 4 * 1024 * 1024 ||
    !html.startsWith('<!DOCTYPE html><html lang="zh-CN"><head>') || !html.endsWith('</body></html>')
    || !html.replaceAll('&#x27;', "'").includes(policy) || !html.includes('<title>' + title + ' ' + interval + '</title>')
    || !html.includes('<h1>' + title + '</h1>')
    || /<\s*(script|iframe|form|object|embed|link|a\b|svg|base\b)|\son\w+\s*=|https?:|javascript:|<meta\s+http-equiv=["']?refresh/i.test(html)) throw bad
  const body = html.slice(html.indexOf('<body>'))
  const ops = body.includes('<article id="op-page"')
  const hosts = body.includes('class="pc-section pc-people"') && body.includes('class="pc-person"')
  if (ops !== (kind !== 'studio') || hosts !== (kind !== 'shop')) throw bad
  if (ops && !body.includes('<article id="op-page" data-source="'+tradeSource+'"')) {
    throw new Error('请用全店成交分析的成交概览重新生成报告。')
  }
  if (ops && (body.split('class="op-store"').length !== 4 || ['refundRate', 'adRate', 'totalRate'].some(key =>
    body.split('class="op-rate" data-metric="' + key + '"').length !== 2) ||
    !body.includes(interval.replaceAll('-', '.')) || shopNames.some(shop => !body.includes('<h2>' + shop + '</h2>')))) throw bad
  if (kind === 'bundle') {
    if (body.split('<article ').length !== 3 || !body.includes('<article id="host-page"') ||
      !body.includes('id="show-ops"') || !body.includes('id="show-hosts"')) throw bad
  } else if (body.includes('<input') || body.split('<article ').length !== 2 ||
    (kind === 'studio' && (!body.includes('class="pc-ratio"') || !body.includes('class="pc-bars"')))) throw bad
}

const prefixes = {studio:'主播业绩', shop:'抖店运营', bundle:''}

export function parsePreview(raw: unknown) {
  const { name, bytes, date, period, kind, images } = (raw ?? {}) as Preview & Selection
  const range = typeof date === 'string' && validDay(date) && (kind === 'studio' && period === 'day'
    ? { start:date, end:date } : rangeFor(date, period))
  if (!range || !Object.hasOwn(prefixes,kind) || !(bytes instanceof Uint8Array) || !bytes.length ||
    bytes.length > 4 * 1024 * 1024 || !Array.isArray(images)) throw new Error('请选择有效的报告。')
  const interval = intervalLabel(range)
  const title = prefixes[kind] + titles[period]
  if (name !== title + (kind === 'bundle' ? '' : '_' + range.start) + '.html') throw new Error('报告名称与周期不符。')
  const html = new TextDecoder('utf-8', { fatal:true }).decode(bytes)
  checkDocument(html,title,interval,kind)
  const wanted: Picture[] = kind === 'bundle' ? ['studio','shop'] : [kind]
  if (images.length !== wanted.length) throw new Error('缺少独立报告。')
  for (const [i,key] of wanted.entries()) {
    const source = images[i]
    if (source?.kind !== key || (kind !== 'bundle' && source.html !== html)) throw new Error('图片与原始报告不符。')
    checkDocument(source.html,prefixes[key] + titles[period],interval,key)
    if (kind === 'bundle') {
      const marker = key === 'studio' ? '<section class="pc-section pc-people">' : '<article id="op-page"'
      const end = key === 'studio' ? '</section>' : '</article>'
      const start = source.html.indexOf(marker)
      const last = source.html.indexOf(end, start)
      if (start < 0 || last < start || !html.includes(source.html.slice(start, last + end.length))) {
        throw new Error('独立报告与组合预览数据不一致。')
      }
    }
  }
  return { name, bytes, date, period, kind, images }
}

export function parseDelivery(raw: unknown) {
  const preview = parsePreview(raw)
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
  const {name,organization,members}=(raw ?? {}) as StudioGroup
  if (typeof name!=='string' || !/^[\p{L}\p{N}]{2,24}$/u.test(name) ||
    typeof organization!=='string' || !/^[\p{L}\p{N}（）()_-]{2,80}$/u.test(organization) ||
    !Number.isInteger(members) || members<2 || members>100000) {
    throw new Error('请核对钉钉群名、所属企业和群人数。')
  }
  return {name,organization,members}
}

// 人数变化或页面重载不允许自动重发。
export const studioGroupKey=(date:string,group:StudioGroup)=>
  ['studio-group',date,group.organization.replaceAll('（','(').replaceAll('）',')'),group.name].join(':')

// 单次群任务独立于定时计划。只允许主播日报原稿，不能夹带单聊、运营图片或 HTML。
export async function sendStudioGroup(root:string, raw:unknown, saved:StudioGroup|null, capture:Capture,
  submit:(key:string,group:StudioGroup,file:{id:string;filename:string})=>Promise<void>):Promise<BatchResult> {
  const report=parsePreview(raw)
  const request=raw as {group:StudioGroup}
  const group=parseStudioGroup(request.group)
  if (!saved || saved.name!==group.name || saved.organization!==group.organization || saved.members!==group.members) {
    throw new Error('主播日报群资料已变化，请重新核对。')
  }
  if (report.kind!=='studio' || report.period!=='day' || report.images[0].html.includes('class="pc-warning"') ||
    'contacts' in request || 'contact' in request || 'formats' in request || 'format' in request) {
    throw new Error('群聊仅支持无数据警告的独立主播业绩日报。')
  }
  const html=report.images[0].html
  const body=html.slice(html.indexOf('<body>'))
  const heading='<time dateTime="'+report.date+'">'+report.date.replaceAll('-','.')+'<span>'
  if (body.match(/<time\b/gi)?.length!==1 || !body.includes(heading)) {
    throw new Error('主播日报正文日期与推送日期不符，请重新生成。')
  }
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

export async function savePictures(directory: string, schedule: string, raw: unknown, capture: Capture) {
  if (resolve(directory).toLowerCase() === resolve(schedule).toLowerCase()) throw new Error('桌面 pushcenter 仅存放排班表。')
  const {name, images} = parsePreview(raw)
  const written: string[] = []
  try {
    for (const {kind,html} of images) {
      const filename = attachmentName(name, kind)
      const data = await capture(html)
      await writeFile(join(directory, filename), data, { flag: 'wx', mode: 0o600 })
      written.push(filename)
    }
    return written
  } catch (error) {
    for (const file of written) await rm(join(directory, file), {force: true})
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('目录已有同名图片，请选择其他目录。')
    throw error
  }
}

export async function prepareAttachment(root: string, raw: unknown, locate: Locate, capture?: Capture) {
  const { name, bytes, contact, format, images } = parseDelivery(raw)
  const filename = attachmentName(name, format)
  let data = bytes
  if (format !== 'html') {
    const source = images.find(img => img.kind === format)
    if (!capture || !source) throw new Error('无法生成图片。')
    data = await capture(source.html)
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
  contacts: Contact[]
  begin: (batchId:string) => void
  capture: Capture
  submit: Locate
  progress?: (submitted:number) => void
}

// 全部校验、渲染完成才进入单聊。当前项状态不明时停止整个批次，禁止盲目重试。
export async function sendPictures(root: string, raw: unknown, handlers: BatchHandlers): Promise<BatchResult> {
  const { name, images } = parsePreview(raw)
  const { batchId, contacts, formats } = raw as PictureBatch
  if (typeof batchId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(batchId)) {
    throw new Error('推送批次无效。')
  }
  const people = registeredContacts(contacts, handlers.contacts)
  const pictures = images.filter(img => Array.isArray(formats) && formats.includes(img.kind))
  if (!pictures.length || pictures.length !== formats.length || pictures.some((img,i) => img.kind !== formats[i])) {
    throw new Error('请按预览顺序选择图片。')
  }
  handlers.begin(batchId)
  const id = randomUUID().replaceAll('-', '')
  const directory = join(root, id)
  await mkdir(root, { recursive:true })
  await mkdir(directory, { mode:0o700 })
  let submitted = 0
  try {
    const files: string[] = []
    for (const { kind, html } of pictures) {
      const filename = attachmentName(name, kind)
      await writeFile(join(directory,filename), await handlers.capture(html), { flag:'wx', mode:0o600 })
      files.push(filename)
    }
    for (const person of people) {
      for (const filename of files) {
        try {
          await handlers.submit(id, filename, person)
          submitted++
          handlers.progress?.(submitted)
        } catch (e) {
          const message = e instanceof Error ? clean(e.message) : ''
          const safe = /^[\u4e00-\u9fff]/.test(message) && !/https?:|[\\/]/i.test(message)
          return { submitted, error: safe ? message : '未确认提交，请在钉钉核对。' }
        }
      }
    }
    return { submitted }
  } finally {
    // 文件夹由本次调用独占。清理失败不能改变已提交消息的状态。
    await rm(directory, { recursive:true, force:true, maxRetries:2 }).catch(() => undefined)
  }
}
