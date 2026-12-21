import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { scheduleName } from '../../src/modules/host-performance/workbooks.ts'
import type { ScheduleLocation } from '../../src/center/preferences.ts'
import { desktopSchedule } from './fresh.ts'

const missing = (error:unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const same = (a:string,b:string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

// 只复制已完整解析过的字节。独占创建，目标目录即使被其他程序同时写入也不会覆盖已有表。
async function copySchedule(source:string, target:string) {
  const saved=await desktopSchedule(source)
  if (!saved) return
  await mkdir(target,{recursive:true})
  const path=join(target,scheduleName)
  const file=await open(path,'wx',0o600)
  try {
    await file.writeFile(saved.bytes)
    await file.utimes(new Date(),new Date(saved.downloadedAt))
    await file.sync()
  } catch (error) {
    await file.close()
    await rm(path).catch(()=>{})
    throw error
  }
  await file.close()
}

// 桌面和本机 Web 共用。目录属于当前设备，不随三店配置导出。
export async function openScheduleLocation(settings:string, initial:string, legacy?:string) {
  const file=join(settings,'schedule-location.local.json')
  const base=resolve(initial)
  let current:ScheduleLocation={directory:base,isDefault:true}

  async function save(directory:string) {
    const isDefault=same(directory,base)
    const temporary=join(settings,'.schedule-location-'+randomUUID()+'.tmp')
    await mkdir(settings,{recursive:true})
    try {
      // 默认位置只记录迁移已完成，换机或移动独立目录时仍按本机根目录计算。
      await writeFile(temporary,JSON.stringify({directory:isDefault?null:directory}),{flag:'wx',mode:0o600,flush:true})
      await rename(temporary,file)
    } finally {await rm(temporary,{force:true}).catch(()=>{})}
    current={directory,isDefault}
  }

  try {
    const info=await lstat(file)
    if (!info.isFile() || info.size>16384) throw new Error()
    const {directory}=JSON.parse(await readFile(file,'utf8'))
    if (directory!==null) {
      if (typeof directory!=='string' || !isAbsolute(directory) || directory.includes('\0')) throw new Error()
      current={directory:resolve(directory),isDefault:same(resolve(directory),base)}
    }
  } catch (error) {
    if (!missing(error)) current.warning='排班目录设置无法读取，暂用默认位置。请选择目录或恢复默认。'
    else if (legacy) {
      try {
        const exists=await lstat(join(base,scheduleName)).catch(error=>{if(!missing(error))throw error})
        if (!exists) await copySchedule(legacy,base)
        await save(base)
      } catch {
        current.warning='未能迁移桌面排班表，原文件已保留。请检查文件和目录权限，或重新同步排班。'
      }
    }
  }

  return {
    get value() { return {...current} },
    async change(path:string|null, confirmExisting:()=>Promise<boolean>) {
      if (path!==null && (!isAbsolute(path) || path.includes('\0'))) throw new Error('请选择有效的排班文件夹。')
      const target=path===null?base:resolve(path)
      if (same(target,current.directory) && !current.warning) return
      await mkdir(target,{recursive:true})
      const existing=await desktopSchedule(target)
      if (existing) {
        if (!await confirmExisting()) return
      } else if (!same(target,current.directory)) {
        await copySchedule(current.directory,target)
      }
      await save(target)
    },
  }
}
