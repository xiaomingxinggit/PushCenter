import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm, lstat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { maxFileSize, scheduleInfo, scheduleName } from '../../src/modules/host-performance/workbooks.ts'

async function readComplete(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > maxFileSize) throw new Error('工作簿异常或超过 24 MB。')
  const fd = await open(path, 'r')
  try {
    const bytes = await fd.readFile()
    const after = await fd.stat()
    if (info.size !== bytes.length || after.mtimeMs !== info.mtimeMs) throw new Error('文件仍在写入。')
    return { bytes, ...scheduleInfo(bytes), downloadedAt: after.mtime.toISOString() }
  } finally {
    await fd.close()
  }
}

async function savedFile(dir: string) {
  try { return await readComplete(join(dir, scheduleName)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function desktopSchedule(dir: string) {
  const saved = await savedFile(dir)
  return saved && { shifts: saved.shifts, bytes: new Uint8Array(saved.bytes), downloadedAt: saved.downloadedAt }
}

type Download = (path: string) => Promise<void>

export async function syncSchedule(dir: string, download: Download, polling = { attempts: 35, interval: 300 }) {
  await mkdir(dir, { recursive: true })
  const filename = 'roster-' + randomUUID().replaceAll('-', '') + '.xlsx'
  const temporary = join(tmpdir(), 'PushCenter', 'roster')
  await mkdir(temporary, { recursive: true })
  const staging = join(temporary, filename)
  const ready = join(dir, '.' + filename + '.tmp')
  const destination = join(dir, scheduleName)
  try {
    await download(staging)
    let fresh: Awaited<ReturnType<typeof readComplete>> | undefined
    let lastError: unknown
    for (let i = 0; i < polling.attempts; i++) {
      await wait(polling.interval)
      try {
        fresh = await readComplete(staging)
        break
      } catch (error) { lastError = error }
    }
    if (!fresh) {
      if (lastError instanceof Error && !(lastError as NodeJS.ErrnoException).code) throw lastError
      throw new Error('未取得本次下载的文件，本地排班表未更新。')
    }

    // 不扫描应用缓存。仅接受本次唯一下载路径，解析成功后再替换，打开中的旧表也不会被截断。
    const previous = await savedFile(dir)
    const latestMonth = (file: Awaited<ReturnType<typeof readComplete>>) =>
      file.shifts.reduce((max, s) => s.date > max ? s.date : max, '').slice(0, 7)
    if (previous && latestMonth(fresh) < latestMonth(previous)) {
      throw new Error('新下载的排班月份早于本地排班表，已阻止旧缓存覆盖。')
    }
    if (previous && latestMonth(previous) === latestMonth(fresh) && previous.modifiedAt !== null &&
      fresh.modifiedAt !== null && fresh.modifiedAt < previous.modifiedAt) {
      throw new Error('排班表的工作簿修改时间早于本地副本，已阻止旧缓存覆盖。请核对钉钉文档后重试。')
    }
    const sameContent = previous?.bytes.equals(fresh.bytes) ?? false
    // 钉钉可能迟于超时才写入。先在目标目录写入校验过的内容，确保跨盘同步也能原子替换。
    await writeFile(ready, fresh.bytes, { flag: 'wx', mode: 0o600 })
    const downloadedAt = (await lstat(ready)).mtime.toISOString()
    await rename(ready, destination).catch(() => {
      throw new Error('无法更新本地排班表，请检查目录权限并关闭占用这份文件的 Excel 后重试。')
    })
    return { shifts: fresh.shifts, ...(fresh.restDays.length ? {restDays:fresh.restDays} : {}),
      bytes: new Uint8Array(fresh.bytes), downloadedAt, sameContent }
  } finally {
    await rm(ready, { force: true }).catch(() => {})
    await rm(staging, { force: true }).catch(() => {})
  }
}
