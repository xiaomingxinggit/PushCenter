import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setShopLabels, type ShopLabel } from '../../src/center/shops.ts'
import { validTime, type DailySettings } from '../../src/center/schedule.ts'
import { parseContact, registeredContacts } from './delivery.ts'
import type { Contact } from '../../src/runtime.ts'

type ShopConfig=ShopLabel & { compassId:string; liveName:string }
export type Profile={version:1; shops:ShopConfig[]; time:string; contacts:Contact[]}

export function runtimePaths(env:NodeJS.ProcessEnv=process.env) {
  if (env.PUSHCENTER_HOME) {
    if (!isAbsolute(env.PUSHCENTER_HOME)) throw new Error('PUSHCENTER_HOME 需要使用绝对路径。')
    const root=resolve(env.PUSHCENTER_HOME)
    const path=relative(resolve(import.meta.dirname,'../..'),root)
    if (!isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep)) {
      throw new Error('请将 PUSHCENTER_HOME 放在项目目录外，避免公开本机资料。')
    }
    return {appData:root, local:root, scheduleDir:join(root,'schedule'), legacyScheduleDir:undefined, downloads:join(root,'exports')}
  }
  const local=env.LOCALAPPDATA || join(homedir(),'AppData','Local')
  return {
    appData:env.APPDATA || join(homedir(),'AppData','Roaming'),
    local, scheduleDir:join(local,'PushCenter','schedule'),
    legacyScheduleDir:join(homedir(),'Desktop','pushcenter'),
    downloads:join(homedir(),'Downloads','PushCenter'),
  }
}

function exact(input:unknown,keys:string[]) {
  return !!input && typeof input==='object' && Object.keys(input).length===keys.length && keys.every(key=>Object.hasOwn(input,key))
}

export function parseProfile(input:unknown):Profile {
  const invalid=new Error('请检查 profile.local.json 的版本、三店名称、编号、联系人和时间。')
  if (!exact(input,['version','shops','contacts','time'])) throw invalid
  const {version,shops,contacts,time}=input as Profile
  if (version!==1 || !validTime(time) || !Array.isArray(shops) || shops.length!==3 ||
    !Array.isArray(contacts) || contacts.length>100) throw invalid
  // 店名同时用于 Chrome 专用目录、排班前缀和 HTML 中的身份核对。
  const valid=(s:string)=>typeof s==='string' && /^[\p{L}\p{N}（）() _-]{1,64}$/u.test(s) &&
    s===s.trim() && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(s)
  for (const shop of shops) {
    if (!exact(shop,['name','label','compassId','liveName']) || !valid(shop.name) || Object.hasOwn(Object.prototype,shop.name) || !valid(shop.label) ||
      !valid(shop.liveName) || typeof shop.compassId!=='string' || !/^[1-9]\d{0,19}$/.test(shop.compassId)) throw invalid
  }
  for (const key of ['name','label','compassId','liveName'] as const) {
    if (new Set(shops.map(s=>s[key].toLowerCase())).size!==3) throw invalid
  }
  if (shops.some(s=>shops.some(t=>s!==t && (s.name.toLowerCase().startsWith(t.name.toLowerCase()) ||
    s.liveName.toLowerCase()===t.name.toLowerCase())))) throw invalid
  const people=contacts.map(c=>{
    if (!exact(c,['nickname','realName','role','department'])) throw invalid
    return parseContact(c)
  })
  if (new Set(people.map(p=>JSON.stringify([p.nickname,p.realName,p.role]))).size!==people.length) throw invalid
  return {version,shops,time,contacts:people.length ? registeredContacts(people,people) : []}
}

async function readProfile(file:string) {
  let raw:string
  try {
    const info=await stat(file)
    if (!info.isFile() || info.size>256*1024) throw new Error('请选择有效的三店配置文件。')
    raw=await readFile(file,'utf8')
  }
  catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return null; throw error }
  if (raw.length>65536) throw new Error('本机配置过大。')
  let data:unknown
  try { data=JSON.parse(raw.replace(/^\uFEFF/,'')) }
  catch { throw new Error('无法读取 profile.local.json，请确认是 UTF-8 JSON 文件。') }
  return parseProfile(data)
}

export function loadProfile(dir:string) {
  return readProfile(join(dir,'profile.local.json'))
}

export function transferableContacts(incoming:Contact[],saved:Contact[]) {
  return incoming.filter(p=>!saved.some(c=>c.nickname===p.nickname && c.realName===p.realName &&
    c.role===p.role && c.department && c.department!==p.department))
}

function savedContacts(db:DatabaseSync) {
  return db.prepare('SELECT nickname,realName,role,department FROM contacts').all().map(parseContact)
}

export async function importProfile(directory:string,file:string) {
  const profile=await readProfile(file)
  if (!profile) throw new Error('未找到迁移配置。')
  await mkdir(directory,{recursive:true})
  const database=join(directory,'pushcenter.sqlite')
  if (profile.contacts.length && existsSync(database)) {
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      // 未升级的旧数据库没有部门列，新设备也可能尚未创建联系人表。
      if (db.prepare('PRAGMA table_info(contacts)').all().some(col=>col.name==='department') &&
          transferableContacts(profile.contacts,savedContacts(db)).length!==profile.contacts.length) {
        throw new Error('迁移联系人与本机记录的部门不一致。请核对配置中的部门后重新导入。')
      }
    } finally { db.close() }
  }
  try {
    await writeFile(join(directory,'profile.local.json'),JSON.stringify(profile,null,2)+'\n',{mode:0o600,flag:'wx'})
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code==='EEXIST') throw new Error('本机已有三店配置，未覆盖。')
    throw error
  }
  return profile.contacts.length
}

// 运行进程启动时安装同一份三店映射，先于 SQLite 读取、采集和后台报表渲染。
export function installProfile(profile:Profile,appDir:string) {
  setShopLabels(profile.shops)
  const require=createRequire(import.meta.url)
  const dir=join(appDir,'electron','collector')
  require(join(dir,'compass.cjs')).configureShops(profile.shops)
  require(join(dir,'shop.cjs')).configureShops(profile.shops)
}

// 兼容 v1 迁移文件。只带走各计划勾选的联系人和首个计划时间，不迁移群、启用状态或运行记录。
export async function exportProfile(directory:string,out:string) {
  const profile=await loadProfile(directory)
  if (!profile) throw new Error('尚未配置本机店铺。')
  const db=new DatabaseSync(join(directory,'pushcenter.sqlite'),{readOnly:true})
  try {
    const plans:Pick<DailySettings,'time'|'contacts'>[]=[]
    for (const table of ['daily_tasks','pdd_tasks']) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue
      for (const row of db.prepare('SELECT payload FROM '+table+' ORDER BY rowid').all()) plans.push(JSON.parse(String(row.payload)))
    }
    if (!plans.length) {
      const row=db.prepare("SELECT value FROM state WHERE key IN ('daily','dailyDefaults') LIMIT 1").get()
      plans.push(row ? JSON.parse(String(row.value)) : {time:profile.time,contacts:[]})
    }
    const saved=savedContacts(db)
    const contacts=[...new Set(plans.flatMap(plan=>plan.contacts.length ? registeredContacts(plan.contacts,saved) : []))]
    const result=parseProfile({version:1,shops:profile.shops,time:plans[0].time,contacts})
    await writeFile(out,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'})
    return contacts.length
  } finally { db.close() }
}
