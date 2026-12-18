import { writeFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'

type SaveRequest = { name: string; bytes: Uint8Array }
type ChoosePath = (name: string, extension: string) => Promise<string | undefined>

export async function saveExport(scheduleDir: string, raw: unknown, choose: ChoosePath) {
  const { name, bytes } = (raw ?? {}) as SaveRequest
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_ -]{1,120}\.(xlsx|csv|html)$/u.test(name)
    || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 32 * 1024 * 1024) {
    throw new Error('导出文件无效或超过 32 MB。')
  }
  const ext = extname(name)
  const path = await choose(name, ext.slice(1))
  if (!path) return false
  if (extname(path).toLowerCase() !== ext) throw new Error('请保留原文件扩展名 ' + ext + '。')
  if (resolve(dirname(path)).toLowerCase() === resolve(scheduleDir).toLowerCase()) {
    throw new Error('桌面 pushcenter 文件夹仅存放排班表，请选择其他目录。')
  }
  try { await writeFile(path, bytes) }
  catch { throw new Error('无法保存文件，请检查目标文件是否被占用。') }
  return true
}
