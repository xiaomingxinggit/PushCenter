import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBatch, parseCollection, type Batch } from '../../src/modules/operations/model.ts'
import type { Range } from '../../src/center/common.ts'

class DamagedBatch extends Error {}

export class OperationsArchive {
  private dir: string
  constructor(dir: string) { this.dir = dir }

  private async read(name: string) {
    const [start, end] = name.slice(0, -5).split('_')
    const raw = await readFile(join(this.dir, name), 'utf8')
    try { return parseBatch(JSON.parse(raw), { start, end }) }
    catch { throw new DamagedBatch('运营归档损坏或日期不符。') }
  }

  async summary() {
    await mkdir(this.dir, { recursive: true })
    const names = (await readdir(this.dir)).filter(name => /^\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d\.json$/.test(name))
    const batches: Batch[] = [], unreadable: string[] = []
    for (const name of names.sort().reverse()) {
      try { batches.push(await this.read(name)) }
      catch { unreadable.push(name) }
    }
    return { batches, unreadable }
  }

  async save(raw: unknown, expected?: Range) {
    const batch = parseCollection(raw, expected)
    const name = batch.start + '_' + batch.end + '.json'
    const path = join(this.dir, name)
    const temp = path + '.' + randomUUID()
    await mkdir(this.dir, { recursive: true })
    try {
      const previous = await this.read(name)
      if (Date.parse(previous.collectedAt) > Date.parse(batch.collectedAt)) throw new Error('已有较新的三店归档，未覆盖。')
    } catch (error) {
      if (error instanceof DamagedBatch) await copyFile(path, path + '.' + randomUUID() + '.bak')
      else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try {
      await writeFile(temp, JSON.stringify(batch), { flag: 'wx', mode: 0o600 })
      await rename(temp, path)
    } finally { await rm(temp, { force: true }) }
    return batch
  }
}
