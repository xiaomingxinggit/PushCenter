import type { DatabaseSync } from 'node:sqlite'
import type { Range } from '../../src/center/common.ts'
import { parseVideoBatch, type VideoBatch, type VideoTarget } from '../../src/modules/video/model.ts'

type Entry=Range & {captured:number; payload:string}

// 独立表保留原 reports 的来源约束，按配置隔离，整期所有账户一次写入。
export class VideoArchive {
  private db:DatabaseSync
  private profile:string
  readonly targets:VideoTarget[]

  constructor(db:DatabaseSync,targets:VideoTarget[]) {
    this.db=db
    this.targets=targets
    this.profile=JSON.stringify(targets)
  }

  private parse(row:Entry) {
    const batch=parseVideoBatch(JSON.parse(row.payload),row,this.targets)
    if (Date.parse(batch.collectedAt)!==row.captured) throw new Error('千川素材采集时间不符。')
    return batch
  }

  read({start,end}:Range) {
    const row=this.db.prepare('SELECT start,end,captured,payload FROM video_reports WHERE profile=? AND start=? AND end=?')
      .get(this.profile,start,end) as Entry|undefined
    if (!row) return
    try {return this.parse(row)} catch {return}
  }

  list() {
    const rows=this.db.prepare('SELECT start,end,captured,payload FROM video_reports WHERE profile=? ORDER BY start DESC,end DESC')
      .all(this.profile) as Entry[]
    const batches:VideoBatch[]=[],unreadable:string[]=[]
    for (const row of rows) {
      try {batches.push(this.parse(row))} catch {unreadable.push(row.start+'_'+row.end)}
    }
    return {batches,unreadable}
  }

  save(input:unknown,expected:Range) {
    const batch=parseVideoBatch(input,expected,this.targets)
    // 两次读取都按当前配置排序。同名账户换了 ID 时不覆盖原榜单。
    const previous=this.read(expected)
    if (previous && previous.accounts.some((a,i)=>a.accountId!==batch.accounts[i].accountId)) {
      throw new Error('本期千川账户编号与原归档不符，请核对登录账户。')
    }
    const result=this.db.prepare(`INSERT INTO video_reports(profile,start,end,captured,payload) VALUES(?,?,?,?,?)
      ON CONFLICT(profile,start,end) DO UPDATE SET captured=excluded.captured,payload=excluded.payload
      WHERE excluded.captured>video_reports.captured`)
      .run(this.profile,batch.start,batch.end,Date.parse(batch.collectedAt),JSON.stringify(batch))
    if (!result.changes) throw new Error('已有相同或较新的素材归档，未覆盖。')
    return batch
  }
}
