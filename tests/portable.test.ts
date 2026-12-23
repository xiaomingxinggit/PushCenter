import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { loadProfile, parseProfile, runtimePaths, installProfile, exportProfile, importProfile } from '../electron/main/profile.ts'
import { shopLabels, shortStore } from '../src/center/shops.ts'
import { stores, storeOf } from '../src/modules/host-performance/roi.ts'
import { shopNames } from '../src/modules/operations/model.ts'
import { LocalStore } from '../electron/main/local-store.ts'

const shops=['云朵一店','云朵二店','云朵三店'].map((name,i)=>({
  name, label:name.slice(2), compassId:String(7001+i), liveName:i===1 ? name+'-7' : name,
}))
const person={nickname:'小林',realName:'林测试',role:'运营经理',department:'测试公司-测试运营部'}
const profile={version:1,shops,time:'08:55',contacts:[person]}

test('删除导入的联系人后重启和导出均不恢复，保留同名不同职务的联系人',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-recipient-profile-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const other={...person,role:'店铺主管'}
  const data={...profile,contacts:[person,other]}
  await writeFile(join(dir,'profile.local.json'),JSON.stringify(data))
  const db=await LocalStore.open(dir)
  try {
    db.seedProfile(data)
    assert.deepEqual(db.deleteRecipient(person),{contacts:[other],groups:[]})
  } finally {db.close()}
  const fresh=await LocalStore.open(dir)
  try {
    fresh.seedProfile(data)
    assert.deepEqual(fresh.contacts(),[other])
    const out=join(dir,'export.json')
    assert.equal(await exportProfile(dir,out),1)
    assert.deepEqual(JSON.parse(await readFile(out,'utf8')),{...profile,contacts:[other]})
    assert.deepEqual(await loadProfile(dir),data)
  } finally {fresh.close()}
})

test('首次导入选择稍后重启，导入后删除优先于待生效名单，导入前删除不影响主动导入',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pending-profile-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const another={...person,nickname:'测试同事'}
  const keep={...person,role:'店铺主管'}
  const data={...profile,contacts:[person,another,keep]}
  const source=join(dir,'迁移.private.json')
  await writeFile(source,JSON.stringify(data))
  const db=await LocalStore.open(dir)
  try {
    db.saveContact(keep)
    db.deleteRecipient(keep)
    db.saveContact(person)
    await importProfile(dir,source)
    db.saveContact(another)
    db.deleteRecipient(person)
    assert.deepEqual(db.deleteRecipient(another),{contacts:[],groups:[]})
    assert.deepEqual(await loadProfile(dir),data)
  } finally {db.close()}
  const fresh=await LocalStore.open(dir)
  try {
    fresh.seedProfile((await loadProfile(dir))!)
    assert.deepEqual(fresh.contacts(),[keep])
    const out=join(dir,'export.json')
    assert.equal(await exportProfile(dir,out),1)
    assert.deepEqual(JSON.parse(await readFile(out,'utf8')),{...profile,contacts:[keep]})
    assert.deepEqual(await loadProfile(dir),data)
  } finally {fresh.close()}
})

test('旧配置导出可回读旧计划的时间和已选联系人，升级后不恢复任务或携带启用状态',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-profile-old-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const selected={...person,nickname:'迁移联系人'}
  const old={time:'09:45',contacts:[selected],revision:2,enabled:true,savedAt:1234}
  await writeFile(join(dir,'profile.local.json'),JSON.stringify(profile))
  const legacy=new DatabaseSync(join(dir,'pushcenter.sqlite'))
  legacy.exec(`CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE contacts(id INTEGER PRIMARY KEY,nickname TEXT,realName TEXT,role TEXT,department TEXT, UNIQUE(nickname,realName,role));`)
  legacy.prepare('INSERT INTO contacts VALUES(1,?,?,?,?)').run(selected.nickname,selected.realName,selected.role,selected.department)
  legacy.prepare("INSERT INTO state VALUES('daily',?)").run(JSON.stringify(old))
  legacy.close()
  const verify=async (name:string)=>{
    const target=join(dir,name)
    assert.equal(await exportProfile(dir,target),1)
    assert.deepEqual(JSON.parse(await readFile(target,'utf8')),{...profile,time:'09:45',contacts:[selected]})
  }
  await verify('before.json')
  const db=await LocalStore.open(dir)
  try {
    db.seedProfile(profile)
    assert.deepEqual(db.dailyTasks(),[])
    assert.deepEqual(db.contacts(),[selected,person])
    await verify('after.json')
  } finally {db.close()}
})

test('导入后重启前新增的部门冲突不阻止启动，也不误选同名联系人',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-profile-race-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const known={...person,department:'测试公司-另一组'}
  const store=await LocalStore.open(dir)
  try {
    store.saveContact(known)
    store.seedProfile(profile)
    assert.deepEqual(store.contacts(),[known])
    assert.deepEqual(store.dailyTasks(),[])
  } finally {store.close()}
})

test('迁移前核对本机已有联系人，部门冲突时仍可重启并重新导入',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-contacts-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}))
  const source=join(dir,'迁移.private.json')
  const known={...person,department:'测试公司-其他部门'}
  const db=await LocalStore.open(dir)
  try {
    db.saveContact(known)
    await writeFile(source,JSON.stringify(profile))
    await assert.rejects(importProfile(dir,source),/部门/)
    assert.equal(await loadProfile(dir),null)
    assert.deepEqual(db.contacts(),[known])
  } finally {db.close()}
  await writeFile(source,JSON.stringify({...profile,contacts:[known]}))
  assert.equal(await importProfile(dir,source),1)
  const reopened=await LocalStore.open(dir)
  try {
    reopened.seedProfile((await loadProfile(dir))!)
    assert.deepEqual(reopened.contacts(),[known])
    assert.deepEqual(reopened.dailyTasks(),[])
  } finally {reopened.close()}
})

test('桌面选择迁移文件时校验内容，不导入凭据、启用状态或覆盖已有配置',async t=>{
  const base=await mkdtemp(join(tmpdir(),'pc-transfer-'))
  t.after(()=>rm(base,{recursive:true,force:true,maxRetries:5}))
  const source=join(base,'三店配置.private.json')
  const target=join(base,'PushCenter')
  await writeFile(source,JSON.stringify({...profile,enabled:true,cookie:'test'}))
  await assert.rejects(importProfile(target,source),/版本/)
  assert.equal(await loadProfile(target),null)
  await writeFile(source,'\uFEFF'+JSON.stringify(profile))
  assert.equal(await importProfile(target,source),1)
  assert.deepEqual(await loadProfile(target),profile)
  await writeFile(source,JSON.stringify({...profile,time:'09:30'}))
  await assert.rejects(importProfile(target,source),/已有/)
  assert.deepEqual(await loadProfile(target),profile)
})

test('排班默认保存在本机数据目录，独立环境不会从个人桌面导入排班',()=>{
  const base=join(tmpdir(),'本机排班')
  const paths=runtimePaths({LOCALAPPDATA:base})
  assert.equal(paths.scheduleDir,join(base,'PushCenter','schedule'))
  assert.ok(paths.legacyScheduleDir?.endsWith(join('Desktop','pushcenter')))
  assert.equal(runtimePaths({PUSHCENTER_HOME:base}).legacyScheduleDir,undefined)
})

test('独立数据根目录支持中文、空格和跨盘符，不依赖安装位置',()=>{
  const base=join(tmpdir(),'便携测试 外置盘')
  const paths=runtimePaths({PUSHCENTER_HOME:base})
  assert.equal(paths.appData,base)
  assert.equal(paths.scheduleDir,join(base,'schedule'))
  assert.equal(paths.downloads,join(base,'exports'))
  assert.equal(paths.local,base)
  assert.throws(()=>runtimePaths({PUSHCENTER_HOME:'../data'}),/绝对路径/)
  assert.throws(()=>runtimePaths({PUSHCENTER_HOME:resolve('data')}),/项目目录外/)
})

test('迁移仅允许三家唯一的店铺和指定联系人，拒绝路径、重名、无效编号与未知字段',()=>{
  assert.deepEqual(parseProfile(profile),profile)
  for(const patch of [{version:2},{enabled:true},{token:'example'},{time:'99:55'},{contacts:[person,person]},
    {contacts:[person,{...person,department:'另一个部门'}]},
    {shops:shops.slice(1)},{shops:[shops[0],shops[1],shops[1]]},
    ...[{name:'..'},{name:'CON'},{name:'__proto__'},{name:'../目录'},{name:'A/B'},{name:shops[1].name+'分店'},
      {liveName:shops[1].liveName},{label:shops[1].label},{compassId:shops[1].compassId},
      {compassId:23},{compassId:'-1'},{cookie:'demo'}].map(value=>({shops:[{...shops[0],...value},...shops.slice(1)]}))]){
    assert.throws(()=>parseProfile({...profile,...patch}))
  }
})

test('迁移只录入联系人，重启不覆盖计划，导出多计划时只包含去重后勾选的联系人和首条时间',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-profile-'))
  let opened:LocalStore|undefined
  t.after(async()=>{opened?.close();await rm(dir,{recursive:true,force:true,maxRetries:5})})
  assert.equal(await loadProfile(dir),null)
  await writeFile(join(dir,'profile.local.json'),JSON.stringify(profile))
  const parsed=await loadProfile(dir)
  assert.ok(parsed)
  installProfile(parsed,process.cwd())
  assert.deepEqual(shopLabels(),shops.map(({name,label})=>({name,label})))
  assert.deepEqual(shopNames,shops.map(s=>s.name))
  assert.deepEqual(stores,[shops[1].name,shops[0].name,shops[2].name])
  assert.equal(shortStore(shops[1].name),'二店')
  assert.equal(storeOf(shops[1].name+' 直播间'),shops[1].name)
  const require=createRequire(import.meta.url)
  const compass=require('../electron/collector/compass.cjs')
  const live=require('../electron/collector/shop.cjs')
  assert.equal(live.shopName(shops[1].name,'performance'),shops[1].liveName)
  assert.equal(compass.checkedShop({account_name:shops[1].name,account_id:shops[1].compassId}),shops[1].name)
  const db=opened=await LocalStore.open(dir)
  db.seedProfile(parsed)
  assert.deepEqual(db.contacts(),[person])
  assert.deepEqual(db.dailyTasks(),[])
  const backup=join(dir,'initial.private.json')
  await exportProfile(dir,backup)
  assert.deepEqual(JSON.parse(await readFile(backup,'utf8')),profile)
  db.saveContact({...person,nickname:'其他联系人'})
  const second={...person,nickname:'第二位'}
  db.saveContact(second)
  const task={id:'first',name:'主播日报',kind:'studio' as const,enabled:true,time:'09:30',contacts:[person],groups:[],revision:2}
  db.saveDaily(task,1234)
  db.saveDaily({...task,id:'second',time:'09:50',kind:'shop',contacts:[person,second]},1235)
  db.seedProfile(parsed)
  assert.equal(db.dailyTasks()[0].time,'10:00','旧计划按十点执行，导出仍保留原配置')
  assert.equal(db.dailyTasks()[0].enabled,true)
  const out=join(dir,'backup.private.json')
  assert.equal(await exportProfile(dir,out),2)
  const exported=JSON.parse(await readFile(out,'utf8'))
  assert.deepEqual(exported,{...profile,time:'09:30',contacts:[person,second]})
  await assert.rejects(exportProfile(dir,out),/已有|EEXIST/)
  db.saveDaily({...task,id:'second',kind:'pdd',enabled:false,contacts:[second]},1236)
  const withPdd=join(dir,'pdd.private.json')
  assert.equal(await exportProfile(dir,withPdd),2)
  assert.deepEqual(JSON.parse(await readFile(withPdd,'utf8')),exported)
})
