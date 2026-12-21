import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir, utimes } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from '@e965/xlsx'
import { scheduleName } from '../src/modules/host-performance/workbooks.ts'
import { stores } from '../src/modules/host-performance/roi.ts'
import { syncSchedule, desktopSchedule } from '../electron/main/fresh.ts'
import { collectionRange, PerformanceCollection, type Driver } from '../electron/main/collection.ts'
import { Archive } from '../electron/main/archive.ts'
import { createLocalService, type LocalConfig } from '../electron/main/local-service.ts'
import { openScheduleLocation } from '../electron/main/schedule-location.ts'

test('进度文件和个别店铺归档损坏不阻止启动，健康数据可读，修复损坏的店铺后能正常更新', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-repair-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archive = new Archive(dir)
  await writeFile(join(dir, 'progress.json'), '{')
  const job = new PerformanceCollection(archive, { collect: async () => {} })
  await job.restore()
  assert.equal(job.view().state, 'idle')
  assert.match(job.view().warning, /进度/)
  const date = '2026-12-01'
  const sample = { shop: stores[0], collectedAt: '2026-12-02T00:00:00Z', data: {
    startDate: date, endDate: date, rows: [{ date, time: '12:00:00', cost: 5, gmv: 20 }],
  } }
  await archive.save(sample)
  const broken = join(dir, '1_2026-12-01_2026-12-01.json')
  await writeFile(broken, '{')
  const summary = await archive.summary()
  assert.equal(summary.hours.length, 1)
  assert.match(summary.warning, /1 份/)
  await archive.save({ ...sample, shop: stores[1] })
  assert.equal((await archive.summary()).hours.length, 2)
  assert.equal((await archive.summary()).warning, '')
})

function fixture(valid = true, date = '2026-12-17', modified?: string) {
  const book = XLSX.utils.book_new()
  if (modified) book.Props = { ModifiedDate: new Date(modified) }
  const rows = valid ? [[null, date], ['直播号', stores[0]], ['时间安排', '主播'], ['', '小林 10:00-11:00']] : [['无关表格']]
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '26年12月')
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer
}

test('只在首次启动复制有效桌面排班，保留原件及下载时间，重启不再读旧表', async t=>{
  const root=await mkdtemp(join(tmpdir(),'pc-schedule-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const old=join(root,'Desktop','pushcenter'), target=join(root,'Local','PushCenter','schedule')
  await mkdir(old,{recursive:true})
  const original=fixture()
  await writeFile(join(old,scheduleName),original)
  const at=new Date('2026-12-17T08:00:00Z')
  await utimes(join(old,scheduleName),at,at)
  const start=()=>createLocalService({appDir:process.cwd(),appData:root,local:join(root,'Local'),temp:root,
    native:'',scheduleDir:target,legacyScheduleDir:old,openFolder:async()=>{},capture:async()=>Buffer.alloc(0)})
  let service=await start()
  try {
    const saved=await service.actions.get('roi:saved')!(null) as {downloadedAt:string}
    assert.equal(saved?.downloadedAt,at.toISOString())
    assert.deepEqual(await readFile(join(target,scheduleName)),original)
    assert.deepEqual(await readFile(join(old,scheduleName)),original)
  } finally {await service.close()}
  await rm(join(target,scheduleName))
  service=await start()
  try {assert.equal(await service.actions.get('roi:saved')!(null),null)}
  finally {await service.close()}
})

test('损坏的桌面排班不迁移，默认目录已有排班时不覆盖，设置损坏也不会重新复制', async t=>{
  const root=await mkdtemp(join(tmpdir(),'pc-schedule-legacy-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const old=join(root,'Desktop'), target=join(root,'schedule')
  await Promise.all([mkdir(old),mkdir(target)])
  const broken=fixture(false), current=fixture(true,'2026-12-18')
  await writeFile(join(old,scheduleName),broken)
  const open=()=>openScheduleLocation(root,target,old)
  assert.match((await open()).value.warning ?? '',/未能迁移/)
  assert.deepEqual(await readdir(target),[])
  assert.deepEqual(await readFile(join(old,scheduleName)),broken)
  await writeFile(join(old,scheduleName),fixture())
  await writeFile(join(target,scheduleName),current)
  assert.deepEqual((await open()).value,{directory:target,isDefault:true})
  assert.deepEqual(await readFile(join(target,scheduleName)),current)
  await rm(join(target,scheduleName))
  await writeFile(join(root,'schedule-location.local.json'),JSON.stringify({directory:'../非法相对路径'}))
  const location=await open()
  assert.match(location.value.warning ?? '',/设置无法读取/)
  assert.equal(location.value.directory,target)
  assert.deepEqual(await readdir(target),[])
  await location.change(null,async()=>true)
  assert.deepEqual((await open()).value,{directory:target,isDefault:true})
})

test('更改排班目录后，本机读取、打开、同步和重启共用新路径，已有文件须确认且不可覆盖', async t=>{
  const root=await mkdtemp(join(tmpdir(),'pc-schedule-change-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const first=join(root,'schedule'), custom=join(root,'工作 排班'), broken=join(root,'损坏')
  await Promise.all([first,custom,broken].map(dir=>mkdir(dir)))
  const original=fixture(), next=fixture(true,'2026-12-18')
  await writeFile(join(first,scheduleName),original)
  await writeFile(join(broken,scheduleName),fixture(false))
  let opened=''
  const config:LocalConfig={appDir:process.cwd(),appData:root,local:root,temp:root,native:'',scheduleDir:first,
    openFolder:async dir=>{opened=dir},capture:async()=>Buffer.alloc(0),
    adapters:{download:async(_native,dir)=>syncSchedule(dir,path=>writeFile(path,next),{attempts:1,interval:1})}}
  let service=await createLocalService(config)
  const saved=async()=>Buffer.from(((await service.actions.get('roi:saved')!(null)) as {bytes:Uint8Array}).bytes)
  try {
    await service.changeScheduleDir(custom,async()=>false)
    assert.equal(service.scheduleLocation.directory,custom)
    assert.deepEqual(await saved(),original)
    await service.actions.get('roi:folder')!(null)
    assert.equal(opened,custom)
    const syncing=service.actions.get('roi:sync')!(null)
    await assert.rejects(service.changeScheduleDir(null,async()=>true),/排班|采集/)
    await syncing
    assert.deepEqual(await saved(),next)
    assert.deepEqual(await readFile(join(first,scheduleName)),original)
    await assert.rejects(service.changeScheduleDir(broken,async()=>true),/班次|排班/)
    assert.equal(service.scheduleLocation.directory,custom)
  } finally {await service.close()}
  service=await createLocalService(config)
  try {
    assert.deepEqual(await saved(),next)
    await service.changeScheduleDir(null,async()=>{
      await assert.rejects(service.actions.get('roi:sync')!(null),/正在更改排班目录/)
      await assert.rejects(service.changeScheduleDir(first,async()=>true),/排班/)
      return false
    })
    assert.equal(service.scheduleLocation.directory,custom)
    await service.changeScheduleDir(null,async()=>true)
    assert.equal(service.scheduleLocation.directory,first)
    assert.equal(service.scheduleLocation.isDefault,true)
    assert.deepEqual(await saved(),original)
    assert.deepEqual(await readFile(join(custom,scheduleName)),next)
  } finally {await service.close()}
})

test('排班目录只保留一份经过校验的排班表，必须是本次另存为的文件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.equal(await desktopSchedule(dir), null)
  const file = join(dir, scheduleName)
  const original = fixture()
  await writeFile(file, original)
  const retry = { attempts: 2, interval: 5 }
  await assert.rejects(syncSchedule(dir, async () => {}, retry), /本次下载/)
  await assert.rejects(syncSchedule(dir, async path => writeFile(path, fixture(false)), retry), /主播班次/)
  await assert.rejects(syncSchedule(dir, async path => writeFile(path, 'PK'), retry), /工作簿/)
  assert.deepEqual(await readFile(file), original)
  const updated = await syncSchedule(dir, async path => {
    assert.notEqual(path, file)
    assert.notEqual(dirname(path), dir, '钉钉异步下载的存放位置必须与排班原件分离')
    assert.match(path, /roster-[a-f0-9]{32}\.xlsx$/)
    await writeFile(path, original)
  }, retry)
  assert.equal(updated.shifts[0].person, '小林')
  assert.equal(updated.sameContent, true)
  assert.deepEqual(await readdir(dir), [scheduleName])
  const saved = await desktopSchedule(dir)
  assert.equal(saved?.downloadedAt, updated.downloadedAt)
})

test('同月缓存的工作簿修改时间早于现存版本时保留排班原件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, scheduleName)
  const bytes = fixture(true, '2026-12-17', '2026-12-17T08:00:00Z')
  await writeFile(file, bytes)
  await assert.rejects(syncSchedule(dir, path => writeFile(path, fixture(true, '2026-12-17', '2026-12-16T04:00:00Z')),
    { attempts: 1, interval: 2 }), /修改时间/)
  assert.deepEqual(await readFile(file), bytes)
})

test('不以旧月份覆盖本地新版，下载中的半份文件等待写入完成', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, scheduleName)
  const bytes = fixture()
  await writeFile(file, bytes)
  await assert.rejects(syncSchedule(dir, async path => writeFile(path, fixture(true, '2026-10-01')),
    { attempts: 2, interval: 10 }), /早于/)
  assert.deepEqual(await readFile(file), bytes)
  const complete = fixture(true, '2026-12-18')
  const updated = await syncSchedule(dir, async path => {
    await writeFile(path, complete.subarray(0, 40))
    setTimeout(() => { void writeFile(path, complete) }, 40)
  }, { attempts: 12, interval: 15 })
  assert.equal(updated.shifts[0].date, '2026-12-18')
  assert.equal(updated.sameContent, false)
  assert.deepEqual(await readdir(dir), [scheduleName])
})

test('采集覆盖跨月夜班的次日，今天封顶，拒绝非法区间', () => {
  const now = '2026-12-17'
  assert.deepEqual(collectionRange({ start: '2026-11-01', end: '2026-11-30' }, now),
    { type: 'performance', startDate: '2026-11-01', endDate: '2026-12-01' })
  assert.equal(collectionRange({ start: '2026-12-01', end: '2026-12-31' }, now).endDate, now)
  assert.throws(() => collectionRange({ start: '2026-12-18', end: '2026-12-18' }, now))
  assert.throws(() => collectionRange({ start: '2025-12-01', end: '2026-12-17' }, now))
})

test('三店分步归档，失败后重启只补剩余店铺，不调用总控', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-collection-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archive = new Archive(dir)
  const requested: string[] = []
  let paused = false
  const driver: Driver = {
    async collect(job, pending, signal, progress, save) {
      for (const shop of pending) {
        requested.push(shop)
        signal.throwIfAborted()
        progress('正在\u00b7采集', false, shop)
        if (shop === stores[1] && !paused) {
          paused = true
          throw new Error('未识别直播计划')
        }
        await save({ shop, collectedAt: '2026-12-17T12:10:00Z', data: {
          startDate: job.startDate, endDate: job.endDate,
          rows: [{ date: job.startDate, time: '10:00:00', gmv: 80, cost: 20, refundRate1h: 0.1 }],
        } })
      }
    },
  }
  const service = new PerformanceCollection(archive, driver)
  await service.restore()
  const initial = service.start({ start: '2026-12-01', end: '2026-12-01' })
  assert.equal(initial.state, 'running')
  assert.throws(() => service.start({ start: '2026-12-01', end: '2026-12-01' }), /任务/)
  await service.finished
  assert.equal(service.view().state, 'paused')
  assert.equal((await archive.summary()).hours.length, 1)
  const restarted = new PerformanceCollection(new Archive(dir), driver)
  await restarted.restore()
  assert.equal(restarted.view().state, 'paused')
  assert.throws(() => restarted.resume('another'), /任务/)
  restarted.resume(initial.id)
  await restarted.finished
  assert.equal(restarted.view().state, 'completed')
  assert.equal((await archive.summary()).hours.length, 3)
  assert.deepEqual(requested, [stores[0], stores[1], stores[1], stores[2]])
})

test('取消时如果切回千川失败，保留账号核对提示',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-cancel-restore-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const service=new PerformanceCollection(new Archive(dir),{async collect(_job,_shops,signal,progress) {
    progress('正在统计',true)
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))
    throw Object.assign(new Error('未能确认千川已切回原账户。'),{code:'QIANCHUAN_RESTORE_FAILED'})
  }})
  const {id}=service.start({start:'2026-12-16',end:'2026-12-16'})
  for(let i=0;i<80&&!service.view().waiting;i++) await new Promise(resolve=>setTimeout(resolve,5))
  service.stop(id)
  await service.finished
  assert.equal(service.view().state,'stopped')
  assert.match(service.view().warning,/切回/)
})

test('停止采集会取消等待，清理检查点，既有归档保留并拒绝过时覆盖', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pc-cancel-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const archive = new Archive(dir)
  const snapshot = { shop: stores[0], collectedAt: '2026-12-17T12:10:00Z', data: {
    startDate: '2026-12-16', endDate: '2026-12-17', rows: [
      { date: '2026-12-16', time: '12:00:00', cost: 8, gmv: 18, refundRate1h: 0 },
    ],
  } }
  await archive.save(snapshot)
  await archive.save({ ...snapshot, collectedAt: '2026-12-16T04:00:00Z', data: { ...snapshot.data, rows: [] } })
  const driver: Driver = { async collect(_job, _shops, signal, progress) {
    progress('请验证', true)
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  } }
  const service = new PerformanceCollection(archive, driver)
  await service.restore()
  const { id } = service.start({ start: '2026-12-16', end: '2026-12-16' })
  for (let n = 0; n < 40 && !service.view().waiting; n++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(service.view().waiting, true)
  service.stop(id)
  await service.finished
  assert.equal(service.view().state, 'stopped')
  assert.match(service.view().message, /0.*3.*旧归档/)
  const fresh = new PerformanceCollection(archive, driver)
  await fresh.restore()
  assert.equal(fresh.view().state, 'idle')
  assert.equal((await archive.summary()).hours[0].cost, 8)
})
