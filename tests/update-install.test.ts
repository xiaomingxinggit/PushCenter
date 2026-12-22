import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const windows={skip:process.platform!=='win32'}
async function fixture(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),'pc-update-'))
  const cleanup:Array<()=>Promise<void>>=[]
  t.after(async()=>{
    await Promise.all(cleanup.map(fn=>fn()))
    await rm(dir,{recursive:true,force:true,maxRetries:8})
  })
  const exe=join(dir,'PushCenter.exe')
  const resources=join(dir,'resources')
  const native=join(resources,'native')
  const cache=join(dir,'本机 更新 & 测试','updates','stage')
  const portable=join(dir,"免安装 包 & '旧版'.exe")
  const uninstall=join(dir,'Uninstall PushCenter.exe')
  await mkdir(native,{recursive:true})
  await mkdir(cache,{recursive:true})
  await writeFile(join(resources,'app.asar'),'')
  await writeFile(exe,'')
  const runtime={platform:'win32' as const,execPath:exe,env:{} as NodeJS.ProcessEnv,pid:0}
  return {dir,exe,native,cache,portable,uninstall,runtime,cleanup}
}

test('仅允许 Windows 安装目录更新，遗留的启动环境不能改变更新目标',windows,async t=>{
  const {runtime,portable,uninstall,exe}=await fixture(t)
  const {detectInstallation}=await import('../electron/main/update-install.ts')
  assert.equal(detectInstallation(runtime),undefined)
  await writeFile(uninstall,'')
  assert.equal(detectInstallation(runtime),'installer')
  // Electron 的 asar 钩子可将归档根路径当作目录返回。
  const archive=join(exe,'..','resources','app.asar')
  await rm(archive)
  assert.equal(detectInstallation(runtime),undefined)
  await mkdir(archive)
  assert.equal(detectInstallation(runtime),'installer')
  assert.equal(detectInstallation({...runtime,platform:'linux'}),undefined)
  await writeFile(portable,'')
  runtime.env.PORTABLE_EXECUTABLE_FILE=portable
  runtime.env.PORTABLE_EXECUTABLE_DIR=join(portable,'..')
  assert.equal(detectInstallation(runtime),'installer')
  await rm(uninstall)
  assert.equal(detectInstallation(runtime),undefined)
})

const compiler=join(process.env.SystemRoot??'','Microsoft.NET','Framework64','v4.0.30319','csc.exe')
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')

// 仅生成临时假应用。参数为 wait 时等到测试释放锁，其他启动只记录调用参数。
async function simulated(t:TestContext) {
  const f=await fixture(t)
  const {dir,native,runtime,exe,cache,uninstall}=f
  const file=join(cache,'PushCenter-Setup-9.1.2.exe')
  const fake=join(dir,'fake.cs')
  await writeFile(fake,`
    using System;
    using System.IO;
    using System.Threading;
    class Fake {
      static int Main(string[] args) {
        string path=System.Reflection.Assembly.GetExecutingAssembly().Location;
        if (args.Length==1 && args[0]=="wait") {
          for (int i=0;i<1500 && !File.Exists(path+".exit");i++) Thread.Sleep(20);
        } else {
          File.AppendAllText(path+".started",String.Join(" ",args)+"\\n");
        }
        return 0;
      }
    }`)
  execFileSync(compiler,['/nologo','/out:'+exe,fake],{windowsHide:true})
  execFileSync(compiler,['/nologo','/out:'+file,fake],{windowsHide:true})
  await writeFile(uninstall,'')
  const proc=spawn(exe,['wait'],{windowsHide:true,stdio:'ignore',cwd:dir})
  await new Promise<void>((ok,fail)=>proc.once('spawn',ok).once('error',fail))
  const done=new Promise<void>(ok=>proc.once('exit',()=>ok()))
  const release=async ()=>{await writeFile(exe+'.exit','');await done}
  f.cleanup.push(release)
  runtime.pid=proc.pid!
  execFileSync(process.execPath,['scripts/build-update.mjs',native],{stdio:'inherit',windowsHide:true})
  return {...f,release,file,hash:digest(await readFile(file))}
}

async function waitFor(path:string) {
  for (let i=0;i<150;i++) {
    const text=await readFile(path,'utf8').catch(()=>null)
    if (text!==null) return text.trim()
    await sleep(100)
  }
  assert.fail('未收到假应用的启动记录')
}

test('安装版拒绝非安装包、错误摘要和不匹配的启动进程',windows,async t=>{
  const {runtime,file,hash,dir,cache}=await simulated(t)
  const {launchUpdate}=await import('../electron/main/update-install.ts')
  const other=join(cache,'PushCenter-Portable-9.1.2.exe')
  await copyFile(file,other)
  await assert.rejects(launchUpdate('installer',other,hash,runtime),/更新/)
  await assert.rejects(launchUpdate('installer',file,'0'.repeat(64),runtime),/校验/)
  await assert.rejects(launchUpdate('installer',file,hash,{...runtime,pid:process.pid}),/进程不匹配/)
  for (const folder of [dir,cache]) assert.ok(!(await readdir(folder)).some(p=>p.endsWith('.started')))
})

test('主程序未确认安装时助手直接退出，不运行更新包',windows,async t=>{
  const {native,runtime,file,hash,dir,cache}=await simulated(t)
  const helper=spawn(join(native,'UpdateInstall.exe'),['installer',file,hash,String(runtime.pid),
    runtime.execPath],{windowsHide:true,cwd:dir})
  let result=''
  helper.stdout.on('data',data=>{result+=data})
  helper.stdin.end()
  const code=await new Promise<number|null>((done,fail)=>helper.on('close',done).on('error',fail))
  assert.equal(result.trim(),'READY')
  assert.equal(code,1)
  for (const folder of [dir,cache]) assert.ok(!(await readdir(folder)).some(p=>p.endsWith('.started')))
})

test('安装版等应用退出后调用静默更新并启动已安装应用',windows,async t=>{
  const {runtime,file,hash,release,exe,cache}=await simulated(t)
  const {launchUpdate}=await import('../electron/main/update-install.ts')
  await launchUpdate('installer',file,hash,runtime)
  assert.ok(!(await readdir(cache)).some(p=>p.endsWith('.started')))
  await release()
  assert.equal(await waitFor(file+'.started'),'/S --updated')
  assert.equal(await waitFor(exe+'.started'),'--updated')
})
