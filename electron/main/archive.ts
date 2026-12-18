import { randomUUID } from 'node:crypto'
import { readdir, mkdir, writeFile, rename, readFile, rm, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mergeSnapshots, stores, type Snapshot, type Store } from '../../src/modules/host-performance/roi.ts'

class DamagedRecord extends Error {}
async function readJson<T>(path: string): Promise<T | null> {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof SyntaxError) throw new DamagedRecord('本地业绩归档损坏，请检查数据文件。')
    throw new Error('无法读取本地业绩归档，请检查数据目录权限。')
  }
}

export class Archive {
  readonly dir: string
  constructor(dir: string) { this.dir = dir }

  private async write(name: string, content: unknown) {
    await mkdir(this.dir, { recursive: true })
    const tmp = join(this.dir, randomUUID() + '.tmp')
    try {
      await writeFile(tmp, JSON.stringify(content), { flag: 'wx', mode: 0o600 })
      await rename(tmp, join(this.dir, name))
    } finally { await rm(tmp, { force: true }) }
  }

  async checkpoint<T>(data: T | null) {
    if (data) await this.write('progress.json', data)
    else await rm(join(this.dir, 'progress.json'), { force: true })
  }

  pending<T>() { return readJson<T>(join(this.dir, 'progress.json')) }

  private async snapshot(name: string) {
    const item = await readJson<Snapshot>(join(this.dir, name))
    if (item === null) return null
    const index = stores.indexOf(item?.shop as Store)
    if (index < 0 || name !== index + '_' + item.data?.startDate + '_' + item.data?.endDate + '.json') {
      throw new DamagedRecord('归档店铺或日期与文件名不符。')
    }
    try { mergeSnapshots([item]) }
    catch { throw new DamagedRecord('小时明细无法解析。') }
    return item
  }

  async save(snapshot: Snapshot) {
    const index = stores.indexOf(snapshot.shop as Store)
    if (index < 0) throw new Error('无法确认业绩所属店铺。')
    mergeSnapshots([snapshot])
    const { startDate, endDate } = snapshot.data
    const name = index + '_' + startDate + '_' + endDate + '.json'
    const current = await this.snapshot(name).catch(async error => {
      if (!(error instanceof DamagedRecord)) throw error
      await copyFile(join(this.dir, name), join(this.dir, name + '.' + randomUUID() + '.bak'))
      return null
    })
    if (current && Date.parse(current.collectedAt) >= Date.parse(snapshot.collectedAt)) return
    await this.write(name, snapshot)
  }

  async records() {
    await mkdir(this.dir, { recursive: true })
    const names = (await readdir(this.dir)).filter(name => /^[0-2]_\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d\.json$/.test(name))
    const rows: Snapshot[] = []
    let failures = 0
    for (const name of names) {
      const item = await this.snapshot(name).catch(() => null)
      if (!item) { failures++; continue }
      rows.push(item)
    }
    return { rows, failures }
  }

  async summary() {
    const { rows, failures } = await this.records()
    return summarizeSnapshots(rows, failures)
  }
}

export function summarizeSnapshots(rows: Snapshot[], failures: number) {
  const byShop: Partial<Record<Store, string>> = {}
  for (const item of rows) {
    const store = item.shop as Store
    if (!byShop[store] || Date.parse(item.collectedAt) > Date.parse(byShop[store])) byShop[store] = item.collectedAt
  }
  const hours = mergeSnapshots(rows)
  const latest = Math.max(0, ...rows.map(s => Date.parse(s.collectedAt)))
  return { hours, collectedAt: latest ? new Date(latest).toISOString() : '', byShop,
    warning: failures ? failures + ' 份业绩归档无法读取，已跳过。请检查本地文件或重新采集。' : '' }
}
