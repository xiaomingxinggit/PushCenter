import { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Archive, summarizeSnapshots } from './archive.ts'
import { OperationsArchive } from './operations-archive.ts'
import { VideoArchive } from './video-archive.ts'
import { videoTargets } from '../../src/modules/video/model.ts'
import { earliestTime, validTime, type DailyRun, type DailySettings } from '../../src/center/schedule.ts'
import { reportTitles } from '../../src/center/attachments.ts'
import { transferableContacts, type Profile } from './profile.ts'
import { parseContact, parseStudioGroup, studioGroupKey } from './delivery.ts'
import { mergeSnapshots, stores, type Snapshot, type Store } from '../../src/modules/host-performance/roi.ts'
import { dailyReport, requireRosterDate } from '../../src/modules/host-performance/daily.ts'
import type { Slot } from '../../src/modules/host-performance/workbooks.ts'
import { parseBatch, parseCollection, tradeSource, type Batch } from '../../src/modules/operations/model.ts'
import { addDays, clean, periods, todayShanghai, type Range } from '../../src/center/common.ts'

type Kind = 'host' | 'shop'
type Entry = { shop: string; start: string; end: string; payload: string; captured: number }
export type SavedTask = DailySettings & { savedAt:number }

function readTask(row:Record<string,unknown>):SavedTask {
  const task=JSON.parse(String(row.payload)) as SavedTask
  if (row.id!==task.id || !task.id || typeof task.kind!=='string' || !Object.hasOwn(reportTitles,task.kind) ||
      (task.period!==undefined && !periods.includes(task.period)) ||
      typeof task.enabled!=='boolean' || !validTime(task.time) || !Number.isSafeInteger(task.revision) ||
      !Number.isFinite(task.savedAt) || !Array.isArray(task.contacts) || !Array.isArray(task.groups)) {
    throw new Error('定时任务存档无效，请检查本机资料。')
  }
  return {...task,name:clean(task.name),period:task.period??'day',time:task.time<earliestTime?earliestTime:task.time}
}

function checkTime(value: string, lastDay: string) {
  const time = Date.parse(value)
  if (!Number.isFinite(time) || time > Date.now() || lastDay > todayShanghai(new Date(time))) {
    throw new Error('采集时间与业务日期不符，请核对系统时间。')
  }
}

function validateSnapshot(item: Snapshot) {
  if (!stores.includes(item?.shop as Store)) throw new Error('无法确认业绩所属店铺。')
  mergeSnapshots([item])
  checkTime(item.collectedAt, item.data.endDate)
  return item
}

// 一个业务区间只保留同一来源的最新有效快照。三店经营数据在同一行提交，千川按店保存断点。
export class LocalStore {
  private db: DatabaseSync
  private badHosts = 0
  private badShops: string[] = []

  readonly video: VideoArchive
  private constructor(db: DatabaseSync, shops?:Profile['shops']) {
    this.db = db
    this.video = new VideoArchive(db,videoTargets(shops))
  }

  static async open(dir: string, shops?:Profile['shops']) {
    await mkdir(dir, { recursive: true })
    const db = new DatabaseSync(join(dir, 'pushcenter.sqlite'))
    const store = new LocalStore(db,shops)
    try {
      db.exec(`
        PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS reports (
          source TEXT NOT NULL CHECK (source IN ('host','shop')),
          shop TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
          captured INTEGER NOT NULL, payload TEXT NOT NULL CHECK (json_valid(payload)),
          PRIMARY KEY (source,shop,start,end)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS video_reports (
          profile TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
          captured INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY(profile,start,end)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS contacts (
          id INTEGER PRIMARY KEY, nickname TEXT NOT NULL, realName TEXT NOT NULL, role TEXT NOT NULL,
          UNIQUE(nickname,realName,role)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS daily_tasks (
          id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS daily_rosters (
          day TEXT PRIMARY KEY, since INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS task_runs (
          taskId TEXT NOT NULL, day TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY (taskId,day)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS report_groups (
          identity TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS dispatches (
          batchId TEXT PRIMARY KEY, started INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      `)
      if (!db.prepare('PRAGMA table_info(contacts)').all().some(row => row.name === 'department')) {
        db.exec("ALTER TABLE contacts ADD COLUMN department TEXT NOT NULL DEFAULT ''")
      }
      store.retireLegacyPlan()
      await store.importArchives(dir)
      return store
    } catch (error) {
      db.close()
      throw error
    }
  }

  close() { this.db.close() }

  // 原组合不拆分为新计划。只保留迁移可用的时间和联系人，历史运行与防重表不变。
  private retireLegacyPlan() {
    const row=this.db.prepare("SELECT value FROM state WHERE key='daily'").get()
    if (!row) return
    const {contacts,time}=JSON.parse(String(row.value))
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.seedContacts({contacts,time})
      this.db.prepare("DELETE FROM state WHERE key='daily'").run()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private seedContacts({contacts,time}:Pick<Profile,'contacts'|'time'>) {
    const selected=transferableContacts(contacts.map(parseContact),this.contacts())
    for (const person of selected) this.saveContact(person)
    this.db.prepare("INSERT OR IGNORE INTO state(key,value) VALUES('dailyDefaults',?)")
      .run(JSON.stringify({time,contacts:selected}))
  }

  // 配置导入不创建、启用或覆盖任何定时计划。
  seedProfile({contacts,time}:Pick<Profile,'contacts'|'time'>) {
    if (this.db.prepare("SELECT 1 FROM state WHERE key='profileImported'").get()) return
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // 配置落盘到重启间也能新增联系人。保留本机部门，冲突者不预选。
      this.seedContacts({contacts,time})
      this.db.prepare("INSERT INTO state(key,value) VALUES('profileImported','true')").run()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // 只扫描千川档案和成交概览专用目录，不读取旧版运营目录，也不改写原文件。
  private async importArchives(dir: string) {
    const hosts = new Archive(join(dir,'records'))
    const [host, shop] = await Promise.all([hosts.records(), new OperationsArchive(join(dir,tradeSource)).summary()])
    this.badHosts = host.failures
    this.badShops = shop.unreadable
    const pending = await hosts.pending().catch(() => null)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of host.rows) {
        try { checkTime(row.collectedAt, row.data.endDate) }
        catch { this.badHosts++; continue }
        this.write('host', row.shop, row.data.startDate, row.data.endDate, row)
      }
      for (const row of shop.batches) {
        try { checkTime(row.collectedAt, row.end) }
        catch { this.badShops.push(row.start + '_' + row.end + '.json'); continue }
        this.write('shop', tradeSource, row.start, row.end, row)
      }
      this.db.prepare("INSERT OR IGNORE INTO state(key,value) VALUES('progress',?)").run(JSON.stringify(pending))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private write(source: Kind, shop: string, start: string, end: string, item: Snapshot | Batch) {
    return this.db.prepare(`INSERT INTO reports(source,shop,start,end,captured,payload) VALUES(?,?,?,?,?,?)
      ON CONFLICT(source,shop,start,end) DO UPDATE SET captured=excluded.captured,payload=excluded.payload
      WHERE excluded.captured > reports.captured`)
      .run(source,shop,start,end,Date.parse(item.collectedAt),JSON.stringify(item)).changes
  }

  private entries(source: Kind) {
    return this.db.prepare(`SELECT shop,start,end,captured,payload FROM reports
      WHERE source=? AND (source='host' OR shop=?) ORDER BY start DESC, end DESC, shop`)
      .all(source,tradeSource) as Entry[]
  }

  readonly performance = {
    summary: async () => {
      const rows: Snapshot[] = []
      let failures = this.badHosts
      for (const entry of this.entries('host')) {
        try {
          const item = validateSnapshot(JSON.parse(entry.payload))
          if (entry.shop !== item.shop || entry.start !== item.data.startDate || entry.end !== item.data.endDate
            || Date.parse(item.collectedAt) !== entry.captured) throw new Error('记录不符。')
          rows.push(item)
        } catch { failures++ }
      }
      return summarizeSnapshots(rows, failures)
    },
    save: async (snapshot: Snapshot) => {
      const row = validateSnapshot(snapshot)
      if (!this.write('host',row.shop,row.data.startDate,row.data.endDate,row)) {
        throw new Error('已有相同或较新的千川归档，未覆盖。')
      }
    },
    pending: async <T>(): Promise<T | null> => {
      const row = this.db.prepare("SELECT value FROM state WHERE key='progress'").get()
      return row ? JSON.parse(String(row.value)) : null
    },
    checkpoint: async <T>(data: T | null) => {
      this.db.prepare("UPDATE state SET value=? WHERE key='progress'").run(JSON.stringify(data))
    },
  }

  readonly operations = {
    summary: async () => {
      const batches: Batch[] = []
      const unreadable = [...this.badShops]
      for (const entry of this.entries('shop')) {
        try {
          const item = parseBatch(JSON.parse(entry.payload), entry)
          checkTime(item.collectedAt, item.end)
          if (Date.parse(item.collectedAt) !== entry.captured) throw new Error('采集时间不符。')
          batches.push(item)
        } catch { unreadable.push(entry.start + '_' + entry.end) }
      }
      return { batches, unreadable }
    },
    save: async (raw: unknown, expected?: Range) => {
      const item = parseCollection(raw, expected)
      checkTime(item.collectedAt, item.end)
      if (!this.write('shop',tradeSource,item.start,item.end,item)) throw new Error('已有相同或较新的三店归档，未覆盖。')
      return item
    },
  }

  // 定时日报按自然日读取本次成功的快照，不能混入旧的跨日归档或手动导入文件。
  private studioSnapshots(date:string, since:number) {
    const rows=this.db.prepare(`SELECT shop,captured,payload FROM reports
      WHERE source='host' AND start=? AND end=? AND captured>=?`).all(date,date,since)
    const bad=new Error('本轮三店数据不完整或日期不匹配，已停止推送。')
    return stores.map(shop=>{
      const row=rows.find(r=>r.shop===shop)
      if (!row) throw bad
      const snapshot=validateSnapshot(JSON.parse(String(row.payload)))
      if (snapshot.shop!==shop || snapshot.data.startDate!==date || snapshot.data.endDate!==date ||
          Date.parse(snapshot.collectedAt)!==row.captured) throw bad
      return snapshot
    })
  }

  dailyHours(date:string, since:number) {
    return mergeSnapshots(this.studioSnapshots(date,since))
  }

  // 只保留和当日千川记录配对的主播班次。昨天跨夜的尾段也影响当天，周月报边界由 dailyReport 统一裁剪。
  saveRosterDay(day:string, since:number, roster:{shifts:Slot[];restDays?:string[]}) {
    requireRosterDate(day,roster.shifts,roster.restDays)
    const previous=addDays(day,-1)
    const shifts=roster.shifts.filter(s=>s.role==='主播' && (s.date===day || (s.date===previous && s.endMinute>1440)))
    const rest=roster.restDays?.includes(day)??false
    const snapshots=this.studioSnapshots(day,since)
    const hours=mergeSnapshots(snapshots)
    const report=dailyReport(shifts,hours,day,day,'calendar')
    if (report.conflicts || report.total.matched!==report.total.minutes) {
      throw new Error('主播排班存在重叠或明细缺失，请核对 '+day+' 的数据。')
    }
    const captured=snapshots.map(s=>s.collectedAt)
    this.db.prepare('INSERT OR REPLACE INTO daily_rosters(day,since,payload) VALUES(?,?,?)')
      .run(day,since,JSON.stringify({shifts,rest,captured}))
    return {shifts,hours,rest}
  }

  studioDay(day:string) {
    const row=this.db.prepare('SELECT since,payload FROM daily_rosters WHERE day=?').get(day)
    if (!row) return
    try {
      const {shifts,rest,captured}=JSON.parse(String(row.payload)) as {shifts:Slot[];rest:boolean;captured:string[]}
      if (!Array.isArray(shifts) || shifts.some(s=>!stores.includes(s.store) || s.role!=='主播' ||
        (s.date!==day && !(s.date===addDays(day,-1) && s.endMinute>1440)))) return
      requireRosterDate(day,shifts,rest===true?[day]:[])
      const snapshots=this.studioSnapshots(day,Number(row.since))
      // 部分店铺被单独更新后，不能再把原排班和不同批次的小时数拼在一起。
      if (snapshots.some((s,i)=>s.collectedAt!==captured[i])) return
      return {shifts,hours:mergeSnapshots(snapshots),rest}
    } catch { return }
  }

  tradeBatch({start,end}:Range,since=0) {
    const entry=this.db.prepare(`SELECT captured,payload FROM reports
      WHERE source='shop' AND shop=? AND start=? AND end=? AND captured>=?`).get(tradeSource,start,end,since)
    if (!entry) return
    const batch=parseBatch(JSON.parse(String(entry.payload)),{start,end})
    checkTime(batch.collectedAt,end)
    if (Date.parse(batch.collectedAt)!==entry.captured) throw new Error('三店数据采集时间不符。')
    if (start===end && !batch.shops[0].segments) return
    return batch
  }

  dailyBatch(date:string, since:number) {
    const batch=this.tradeBatch({start:date,end:date},since)
    if (!batch) throw new Error('本轮三店数据不完整或日期不匹配，已停止推送。')
    return batch
  }

  dailyTasks() {
    return this.db.prepare('SELECT id,payload FROM daily_tasks ORDER BY rowid').all().map(readTask)
  }

  dailySettings(id:string) {
    const row=this.db.prepare('SELECT id,payload FROM daily_tasks WHERE id=?').get(id)
    return row && readTask(row)
  }

  saveDaily(settings:DailySettings, savedAt:number) {
    this.db.prepare('INSERT INTO daily_tasks(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(settings.id,JSON.stringify({...settings,savedAt}))
  }

  deleteDaily(id:string) {
    this.db.prepare('DELETE FROM daily_tasks WHERE id=?').run(id)
  }

  lastDaily(id:string,through='9999-12-31'): DailyRun | null {
    const row=this.db.prepare('SELECT payload FROM task_runs WHERE taskId=? AND day<=? ORDER BY day DESC LIMIT 1').get(id,through)
    if (!row) return null
    const run=JSON.parse(String(row.payload)) as DailyRun
    return {...run,message:clean(run.message)}
  }

  recordDaily(id:string,run:DailyRun) {
    this.db.prepare(`INSERT INTO task_runs(taskId,day,payload) VALUES(?,?,?)
      ON CONFLICT(taskId,day) DO UPDATE SET payload=excluded.payload`).run(id,run.day,JSON.stringify(run))
  }

  beginDispatch(batchId: string) {
    const started=Date.now()
    const result = this.db.prepare('INSERT OR IGNORE INTO dispatches(batchId,started) VALUES(?,?)').run(batchId, started)
    if (!result.changes) throw new Error('此批次已开始处理，已拦截重复提交。请先在钉钉核对结果。')
    return started
  }

  dispatchStarted(batchId:string) {
    // 已写入的旧键可能使用企业全角括号，与会话核验采用相同口径。
    const row=this.db.prepare("SELECT started FROM dispatches WHERE replace(replace(batchId,'（','('),'）',')')=? LIMIT 1")
      .get(batchId.replaceAll('（','(').replaceAll('）',')'))
    return row ? Number(row.started) : null
  }

  cancelGroupCheck(batchId:string,started:number) {
    if (!/^(studio|shop|douyin|video)-group:/.test(batchId)) throw new Error('群任务编号无效。')
    this.db.prepare('DELETE FROM dispatches WHERE batchId=? AND started=?').run(batchId,started)
  }

  contacts() {
    return this.db.prepare('SELECT nickname,realName,role,department FROM contacts ORDER BY id').all().map(parseContact)
  }

  studioGroup() {
    const row=this.db.prepare("SELECT value FROM state WHERE key='studioGroup'").get()
    return row ? parseStudioGroup(JSON.parse(String(row.value))) : null
  }

  groups() {
    const groups=this.db.prepare('SELECT payload FROM report_groups ORDER BY rowid').all()
      .map(row=>parseStudioGroup(JSON.parse(String(row.payload))))
    const legacy=this.studioGroup()
    if (legacy && !groups.some(g=>studioGroupKey('',g)===studioGroupKey('',legacy))) groups.unshift(legacy)
    return groups
  }

  saveGroup(raw:unknown) {
    const group=parseStudioGroup(raw)
    this.db.prepare(`INSERT INTO report_groups(identity,payload) VALUES(?,?)
      ON CONFLICT(identity) DO UPDATE SET payload=excluded.payload`).run(studioGroupKey('',group),JSON.stringify(group))
    return this.groups()
  }

  saveStudioGroup(raw:unknown) {
    const group=parseStudioGroup(raw)
    this.db.prepare("INSERT INTO state(key,value) VALUES('studioGroup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(group))
    return group
  }

  saveContact(raw: unknown) {
    const { nickname, realName, role, department = '' } = parseContact(raw)
    const result = this.db.prepare(`INSERT INTO contacts(nickname,realName,role,department) VALUES(?,?,?,?)
      ON CONFLICT(nickname,realName,role) DO UPDATE SET department=coalesce(nullif(excluded.department,''),contacts.department)
      WHERE contacts.department='' OR excluded.department='' OR contacts.department=excluded.department`)
      .run(nickname, realName, role, department)
    if (!result.changes) throw new Error('相同昵称、姓名和职务已记录其他部门，请核实联系人。')
    return this.contacts()
  }
}
