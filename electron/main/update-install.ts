import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export type InstallationMode='portable'|'installer'
type Runtime=Pick<NodeJS.Process,'execPath'|'platform'|'env'|'pid'|'ppid'>

function regular(file:string) {
  try { return lstatSync(file).isFile() } catch { return false }
}

export function detectInstallation(runtime:Runtime=process):InstallationMode|undefined {
  const {platform,execPath,env}=runtime
  const folder=dirname(execPath)
  // Electron 可以把 app.asar 资源根作为虚拟目录提供。
  if (platform!=='win32' || basename(execPath).toLowerCase()!=='pushcenter.exe' ||
      !regular(execPath) || !existsSync(join(folder,'resources','app.asar'))) return
  const wrapper=env.PORTABLE_EXECUTABLE_FILE
  if (wrapper || env.PORTABLE_EXECUTABLE_DIR) {
    if (!wrapper || !isAbsolute(wrapper) || !/\.exe$/i.test(wrapper) || !regular(wrapper) ||
      resolve(wrapper).toLowerCase()===resolve(execPath).toLowerCase() ||
      (env.PORTABLE_EXECUTABLE_DIR && resolve(env.PORTABLE_EXECUTABLE_DIR).toLowerCase()!==dirname(resolve(wrapper)).toLowerCase())) return
    return 'portable'
  }
  if (regular(join(folder,'Uninstall PushCenter.exe'))) return 'installer'
}

// 助手不在当前安装目录或便携解压目录中运行，旧程序退出后两处都可释放。
export async function launchUpdate(mode:InstallationMode,file:string,sha256:string,runtime:Runtime=process):Promise<void> {
  const portable=mode==='portable'
  const name=portable ? /^PushCenter-Portable-\d+\.\d+\.\d+\.exe$/ : /^PushCenter-Setup-\d+\.\d+\.\d+\.exe$/
  if (!mode || detectInstallation(runtime)!==mode || !isAbsolute(file) || !name.test(basename(file)) ||
      !/^[0-9a-f]{64}$/.test(sha256) || !regular(file)) throw new Error('更新包或当前安装方式无效，请重新检查更新。')
  const target=portable ? runtime.env.PORTABLE_EXECUTABLE_FILE! : runtime.execPath
  const helper=join(dirname(file),'UpdateInstall-'+randomUUID()+'.exe')
  const failed=new Error('无法启动更新助手，请检查磁盘空间及程序目录权限。')
  await copyFile(join(dirname(runtime.execPath),'resources','native','UpdateInstall.exe'),helper,
    constants.COPYFILE_EXCL).catch(cause=>{throw new Error(failed.message,{cause})})

  return new Promise<void>((resolve,reject)=>{
    const child=spawn(helper,[mode,file,sha256,String(runtime.pid),runtime.execPath,String(runtime.ppid),target],{
      cwd:dirname(file),windowsHide:true,detached:true,stdio:['pipe','pipe','ignore'],
    })
    const timeout=setTimeout(()=>finish(new Error('更新准备超时，当前版本仍可使用。')),60_000)
    let finished=false, ready=false, message=''
    function finish(error?:Error) {
      if (finished) return
      finished=true
      clearTimeout(timeout)
      child.stdin.destroy()
      child.stdout.destroy()
      child.unref()
      if (error) reject(error)
      else resolve()
    }
    child.on('error',cause=>finish(new Error(failed.message,{cause})))
    child.on('close',code=>finish(new Error(failed.message,{cause:code})))
    child.stdin.on('error',()=>finish(failed))
    child.stdout.on('error',()=>finish(failed))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(chunk:string)=>{
      message+=chunk
      if (!message.includes('\n')) return
      const line=message.trim()
      message=''
      if (ready && line==='ACCEPTED') return finish()
      if (ready || line!=='READY') return finish(line.startsWith('ERROR ')?new Error(line.slice(6)):failed)
      // 未收到授权（超时或主进程意外中断）时助手只清除预备文件。
      ready=true
      child.stdin.end('INSTALL\n')
    })
  })
}
