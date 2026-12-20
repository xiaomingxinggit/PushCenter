import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openPreferences} from '../electron/main/preferences.ts'
import {defaultPreferences} from '../src/center/preferences.ts'

async function fixture(t:TestContext) {
  const directory=await mkdtemp(join(tmpdir(),'pc-preferences-'))
  t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:3}))
  return {directory,file:join(directory,'preferences.json')}
}

test('新设备默认跟随、最大化和自动检查更新，快速连续修改按顺序合并，重启后保留',async t=>{
  const {directory}=await fixture(t)
  const store=await openPreferences(directory)
  assert.deepEqual(store.value,{followAutomation:true,maximizeOnAutomation:true,autoCheckUpdates:true,assistantModel:'deepseek-flash'})
  const first=store.save({followAutomation:false})
  const patch={maximizeOnAutomation:false,autoCheckUpdates:false}
  const second=store.save(patch)
  patch.autoCheckUpdates=true
  const third=store.save({assistantModel:'deepseek-v4-pro'})
  assert.deepEqual(await first,{...defaultPreferences,followAutomation:false})
  assert.deepEqual(await second,{...defaultPreferences,followAutomation:false,maximizeOnAutomation:false,autoCheckUpdates:false})
  const saved=await third
  assert.deepEqual(saved,{followAutomation:false,maximizeOnAutomation:false,autoCheckUpdates:false,assistantModel:'deepseek-v4-pro'})
  assert.deepEqual((await openPreferences(directory)).value,saved)
  saved.followAutomation=true
  assert.equal(store.value.followAutomation,false)
  assert.deepEqual(await readdir(directory),['preferences.json'])
})

test('设置只接收受支持的布尔值和模型，非法字段不会随正常字段一起写入',async t=>{
  const {directory,file}=await fixture(t)
  const store=await openPreferences(directory)
  const initial=await store.save({followAutomation:false})
  for (const bad of [null,[],{},1,'true',{followAutomation:'true'},{maximizeOnAutomation:0},{autoCheckUpdates:null},
    {assistantModel:'custom'},{assistantModel:1},{followAutomation:true,key:'test'},JSON.parse('{"__proto__":true}')]) {
    await assert.rejects(store.save(bad),/设置/)
  }
  assert.deepEqual(store.value,initial)
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),initial)
})

test('损坏设置不阻止启动，部分有效时仅恢复已知字段，保存不会带出未知资料',async t=>{
  const {directory,file}=await fixture(t)
  for (const raw of ['{','[]','false','null']) {
    await writeFile(file,raw)
    assert.deepEqual((await openPreferences(directory)).value,defaultPreferences)
    assert.equal(await readFile(file,'utf8'),raw)
  }
  await writeFile(file,JSON.stringify({followAutomation:false,autoCheckUpdates:'true',assistantModel:'invalid',secret:'test'}))
  const store=await openPreferences(directory)
  assert.deepEqual(store.value,{...defaultPreferences,followAutomation:false})
  await store.save({autoCheckUpdates:false})
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{...defaultPreferences,followAutomation:false,autoCheckUpdates:false})
})

test('替换设置失败不更新内存，不残留临时文件，解除占用后可再次保存',async t=>{
  const {directory,file}=await fixture(t)
  const store=await openPreferences(directory)
  await mkdir(file)
  await assert.rejects(store.save({followAutomation:false}),/设置/)
  assert.deepEqual(store.value,defaultPreferences)
  assert.deepEqual(await readdir(directory),['preferences.json'])
  await rmdir(file)
  await store.save({maximizeOnAutomation:false})
  assert.deepEqual((await openPreferences(directory)).value,{...defaultPreferences,maximizeOnAutomation:false})
})
