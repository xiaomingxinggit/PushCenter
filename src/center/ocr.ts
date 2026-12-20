import type { Contact, StudioGroup } from '../runtime.ts'
import { clean } from './common.ts'

type Fields = Partial<Contact & StudioGroup>
const labels:Record<string,keyof Fields> = {
  钉钉昵称:'nickname', 昵称:'nickname', 真实姓名:'realName', 姓名:'realName', 实名:'realName',
  职务:'role', 职位:'role', 岗位:'role', 完整部门:'department', 所属部门:'department', 部门路径:'department', 部门:'department',
  群聊名称:'name', 群名称:'name', 群名:'name', 所属企业:'organization', 归属企业:'organization', 企业名称:'organization',
  企业:'organization', 所属公司:'organization', 归属于:'organization',
  群人数:'members', 群成员:'members', 群成员数:'members', 成员数:'members', 人数:'members',
  群标识:'confidential', 群类型:'confidential', 是否保密:'confidential', 保密标记:'confidential',
}
const keys=Object.keys(labels).join('|')
const label=new RegExp('^('+keys+')(?:\\s*:\\s*|\\s+|$)(.*)$')
const moreLabels=new RegExp('\\s+(?=(?:'+keys+')\\s*:)')
const shortText=/^[\p{L}\p{N}]{2,24}$/u
const path=/^[\p{L}\p{N}（）()]+(?:-[\p{L}\p{N}（）()]+)*$/u
const groupName=/^[\u3400-\u9fffA-Za-z0-9（）() _-]{2,48}$/
const badge=/^(?:外部群|内部群(?:保密)?|内部保密群|保密群?|普通内部群|普通群|非保密群?)$/
const compact=(value:string)=>value.replace(/\s+/g,'')
const department=(value:string)=>compact(value).replace(/[／/＞>›－—–]/g,'-')

function normalize(raw:string) {
  const line=clean(raw).replaceAll('：',':').replace(/[｜丨]/g,'|')
  const words=line.split(' ')
  return words.length>2 && words.every(word=>word.length===1) ? words.join('') : line
}

function splitLabels(line:string) {
  return label.test(line) ? line.split(moreLabels) : [line]
}

function groupRows(line:string) {
  return line.replace(/^保密\s*:/,'是否保密:').split(/ (?=(?:内部群(?:[，, ]?保密)?|内部保密群|普通内部群|外部群)$)/)
}

export function parseScreenshot(lines:string[], kind:'person'|'group'):Fields {
  const normalized=lines.map(normalize).filter(Boolean).flatMap(splitLabels)
  const rows=kind==='group' ? normalized.flatMap(groupRows) : normalized
  const found:Fields={}
  let ambiguous=false
  // 截图可能包含两条搜索结果。出现相互矛盾的身份时不拼接两人的资料。
  function put<K extends keyof Fields>(key:K, value:Required<Fields>[K]) {
    if (found[key]!==undefined && found[key]!==value) ambiguous=true
    else found[key]=value
  }
  function count(text:string) {
    const match=/^[（(]?(\d{1,6})人?[）)]?$/.exec(compact(text))
    if (match && +match[1]>=2 && +match[1]<=100000) put('members',+match[1])
  }
  function tag(text:string) {
    const value=compact(text).replace(/[，,]/g,'')
    if (value==='外部群') ambiguous=true
    else if (/^(?:内部群保密|内部保密群|保密群?|是)$/.test(value)) put('confidential',true)
    else if (/^(?:普通内部群|普通群|非保密群?|否)$/.test(value)) put('confidential',false)
    // 只拍到“内部群”时保密标识可能在裁剪区域以外。
  }
  for (const [i,row] of rows.entries()) {
    const match=label.exec(row)
    const key=match && labels[match[1]]
    const next=rows[i+1] ?? ''
    const separate=!label.test(next) && !badge.test(compact(next)) ? next : ''
    const value=match ? (match[2] || separate) : row
    const text=compact(value)
    if (kind==='person') {
      if (key==='nickname' || key==='realName' || key==='role') {
        if (shortText.test(text)) put(key,text)
      } else if (key==='department') {
        const dept=department(value)
        if (dept.length<=140 && path.test(dept)) put(key,dept)
      } else if (!key) {
        const subtitle=/^(?:([\p{L}\p{N}]{2,24}) )?([\p{L}\p{N}]{2,24})\s*[（(]([^|]+)\|([^|]+)[）)]$/u.exec(row)
        if (subtitle) {
          const nick=subtitle[1] || (i===1 ? rows[0] : '')
          if (shortText.test(nick)) put('nickname',nick)
          put('realName',subtitle[2])
          const dept=department(subtitle[3]), role=compact(subtitle[4])
          if (dept.length<=140 && path.test(dept)) put('department',dept)
          if (shortText.test(role)) put('role',role)
        }
        const card=/^([\p{L}\p{N}]{2,24})[（(]?姓名:?([\p{L}\p{N}]{2,24})[）)]?$/u.exec(text)
        const repeated=/^([\p{L}\p{N}]{2,24}) \1$/u.exec(row)
        if (card || repeated) {
          const nick=card?.[1] ?? repeated![1]
          const dept=department(rows[i+2] ?? '')
          const details=shortText.test(next) && !label.test(next) && dept.includes('-') && dept.length<=140 && path.test(dept)
          if (card || details) {
            put('nickname',nick)
            put('realName',card?.[2] ?? nick)
          }
          if (details) {
            put('role',next)
            put('department',dept)
          }
        }
      }
    } else if (key==='organization' || row.startsWith('归属于')) {
      const owner=text.replace(/^归属于:?/,'')
      if (/^[\p{L}\p{N}（）()_-]{2,80}$/u.test(owner)) put('organization',owner)
    } else if (key==='members' || /^群成员[（(]/.test(row) || /^\d{1,6}人$/.test(text)) {
      count(text.replace(/^群成员/,''))
    } else if (key==='confidential' || (!key && badge.test(text.replace(/[，,]/g,'')))) {
      tag(text)
    } else if (key==='name' || !key) {
      const title=/^(.{2,48}?)\s*[（(]\s*(\d{1,6}\s*人?)\s*[）)]\s*((?:内部群|外部群|保密|[，, ])*)$/.exec(value)
      // 明确标为群名时保留数字括号，除非同时展示了人数单位或群标识。
      if (title && (!key || title[2].endsWith('人') || title[3])) {
        if (groupName.test(title[1])) put('name',title[1])
        count(title[2])
        tag(title[3])
      } else if ((key==='name' || (i===0 && /^(?:内部群|内部保密群|普通内部群|归属于)/.test(next))) && groupName.test(value)) {
        put('name',value)
      }
    }
  }
  return ambiguous ? {} : found
}
