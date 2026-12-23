import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {parsePddBatch} from '../src/modules/pdd/model.ts'
import {PddArchive, PddError, PddJobs, readPddSettings} from '../electron/main/pdd.ts'

const range={start:'2026-05-01',end:'2026-05-31'}
const row={shop:'示例店',trade:[{label:'实付金额',value:'1,234.50'},{label:'人数',value:'0'}],
  afterSale:[{label:'退款率',value:'--',change:'持平'}]}
const batch={source:'pdd-overview-v1',...range,collectedAt:'2026-06-01T08:00:00Z',shops:[row]}

test('拼多多只接受完整自然周期、两组非空指标和精确的店铺清单',()=>{
  assert.deepEqual(parsePddBatch({...batch,token:'不保留',shops:[{...row,password:'不保留'}]},range,['示例店']),batch)
  for (const input of [{source:'other'},{shops:[]},{start:'2026-05-02'},{collectedAt:'invalid'},
    {shops:[row,row]},{shops:[{...row,trade:[]}]},{shops:[{...row,afterSale:[]}]},
    {shops:[{...row,trade:[...row.trade,row.trade[0]]}]},{shops:[{...row,trade:[{label:'人数',value:null}]}]}]) {
    assert.throws(()=>parsePddBatch({...batch,...input}))
  }
  assert.throws(()=>parsePddBatch(batch,{...range,start:range.end}))
  assert.throws(()=>parsePddBatch(batch,range,['示例店','新店']))
  assert.throws(()=>parsePddBatch(batch,range,['其他店']))
  const other={...row,shop:'乙店'}
  assert.deepEqual(parsePddBatch({...batch,shops:[row,other]},range,['乙店','示例店']).shops,[other,row])
})

test('拼多多按北京时间核对采集时刻，仅接受统计周期结束后的完整数据',()=>{
  for (const collectedAt of ['2026-05-31T16:00:00Z','2026-06-01T00:00:00+08:00']) {
    assert.equal(parsePddBatch({...batch,collectedAt}).collectedAt,collectedAt)
  }
  for (const collectedAt of ['2026-05-31T15:59:59.999Z','2026-05-31T23:59:59+08:00','2026-06-31T16:00:00Z',
    new Date(Date.now()+600000).toISOString()]) {
    assert.throws(()=>parsePddBatch({...batch,collectedAt}),/时间/)
  }
})

test('拼多多店铺名单隔离，多个凭据没有选择时不猜测，未选店不参与任务',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'pdd_up.json')
  const account={username:'user',password:'secret'}
  await writeFile(file,JSON.stringify({甲店:account,乙店:{}}))
  await mkdir(join(dir,'settings'))
  assert.deepEqual((await readPddSettings(dir)).shops,[])
  assert.deepEqual((await readPddSettings(dir,dir)).shops,[])
  await writeFile(join(dir,'settings','pdd-shops.local.json'),JSON.stringify(['甲店']))
  const settings=await readPddSettings(dir,dir)
  assert.deepEqual(settings.shops,['甲店'])
  assert.equal(JSON.stringify(settings).includes('secret'),false)
  assert.deepEqual(await settings.credentials(),[{shop:'甲店',...account}])
  await writeFile(file,'invalid secret')
  await assert.rejects(settings.credentials(),e=>!String(e).includes('secret'))
})

test('拼多多配置仅在单一账户时默认选店，本机文件优先，损坏时不回退或泄露内容',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pc-pdd-config-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const settings=join(dir,'settings')
  const local=join(settings,'pdd_up.json')
  const names=join(settings,'pdd-shops.local.json')
  const first={username:'one',password:'secret'}
  const second={username:'two',password:'hidden'}
  await mkdir(settings)
  await writeFile(join(dir,'pdd_up.json'),JSON.stringify({甲店:first}))
  assert.deepEqual((await readPddSettings(dir,dir)).shops,['甲店'])
  await writeFile(local,'\uFEFF'+JSON.stringify({乙店:second}))
  const config=await readPddSettings(dir,dir)
  assert.deepEqual(config.shops,['乙店'])
  assert.deepEqual(await config.credentials(),[{shop:'乙店',...second}])
  await writeFile(local,'secret: invalid')
  assert.deepEqual((await readPddSettings(dir,dir)).shops,[])
  await assert.rejects(config.credentials(),e=>e instanceof PddError&&!String(e).includes('secret'))
  await writeFile(names,'["甲店"]')
  const explicit=await readPddSettings(dir,dir)
  assert.deepEqual(explicit.shops,['甲店'])
  await assert.rejects(explicit.credentials(),PddError)
  await writeFile(local,JSON.stringify({甲店:first}))
  assert.deepEqual(await explicit.credentials(),[{shop:'甲店',...first}])
  await writeFile(names,'["甲店","甲店"]')
  assert.deepEqual((await readPddSettings(dir,dir)).shops,[])
  await writeFile(names,'invalid')
  assert.deepEqual((await readPddSettings(dir,dir)).shops,[])
})

test('商家后台只允许本机已选店，未配置时只允许匿名打开，停止或打开都不会写入归档',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const opened:string[]=[]
  const open=async(shop:string,signal:AbortSignal)=>{
    opened.push(shop)
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))
  }
  for (const shops of [[],['甲店','乙店']]) {
    const jobs=new PddJobs(new PddArchive(db,shops),async()=>batch,open)
    const task=jobs.open()
    assert.equal(task.range,undefined)
    assert.ok(jobs.busy)
    assert.throws(()=>jobs.start({period:'month',date:range.end}))
    assert.throws(()=>jobs.open())
    assert.throws(()=>jobs.stop('wrong'))
    jobs.stop(task.id)
    await jobs.finished
    assert.equal(jobs.view().state,'stopped')
    assert.throws(()=>jobs.open('非指定店'))
    if (!shops.length) {
      assert.throws(()=>jobs.start({period:'month',date:range.end}),/店铺/)
      assert.throws(()=>jobs.importBatch(batch),/店铺/)
    }
    assert.deepEqual(jobs.archive.list(),{batches:[],unreadable:[]})
  }
  assert.deepEqual(opened,['','甲店'])
})

test('拼多多按选店顺序读取，整批采集完成才写入，异常归档隔离',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const archive=new PddArchive(db,['另店','示例店'])
  const jobs=new PddJobs(archive,async(_range,_signal,progress)=>{
    progress('已采集首店',1)
    return {...batch,token:'secret',shops:[row,{...row,shop:'另店'}]}
  },async()=>{throw new PddError('请完成登录验证。')})
  assert.throws(()=>jobs.start({date:range.end,period:'other'}))
  jobs.start({date:range.end,period:'month'})
  await jobs.finished
  assert.equal(jobs.view().state,'done')
  assert.equal(jobs.view().completed,2)
  assert.deepEqual(jobs.usable(range)?.shops.map(item=>item.shop),archive.shops)
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM pdd_reports').get()),/secret/)
  jobs.open('示例店')
  await jobs.finished
  assert.equal(jobs.view().message,'请完成登录验证。')
  assert.equal(jobs.view().state,'failed')
  db.exec("UPDATE pdd_reports SET payload='{}'")
  assert.deepEqual(archive.list(),{batches:[],unreadable:[range.start+'_'+range.end]})
  assert.equal(jobs.usable(range),undefined)
})

test('拼多多按店和周期隔离，缺失、取消、过期或失败均不覆盖归档，手动导入恢复状态',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const archive=new PddArchive(db,['示例店'])
  archive.save(batch,range)
  assert.throws(()=>archive.save(batch,range))
  assert.equal(new PddArchive(db,['其他店']).read(range),undefined)
  const requests:unknown[]=[]
  const jobs=new PddJobs(archive,async r=>{requests.push(r);throw new Error('密码 secret')})
  const req={date:'2026-05-04',period:'month'}
  jobs.start(req)
  await jobs.finished
  assert.deepEqual(requests,[range])
  assert.equal(jobs.view().state,'failed')
  assert.doesNotMatch(jobs.view().message,/secret/)
  assert.equal(jobs.usable(range),undefined)
  assert.deepEqual(archive.read(range),batch)
  const latest={...batch,collectedAt:'2026-06-02T01:00:00Z'}
  jobs.importBatch(latest)
  assert.deepEqual(jobs.usable(range),latest)
  assert.equal(jobs.view().state,'done')
  const stopped=new PddJobs(archive,async()=>({...batch,collectedAt:'2026-06-03T01:00:00Z'}))
  const job=stopped.start(req)
  assert.throws(()=>stopped.start(req))
  assert.throws(()=>stopped.importBatch(latest))
  stopped.stop(job.id)
  await stopped.finished
  assert.equal(stopped.view().state,'stopped')
  assert.deepEqual(archive.list(),{batches:[latest],unreadable:[]})
})
