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
  const runtime={platform:'win32' as const,execPath:exe,env:{} as NodeJS.ProcessEnv,pid:0,ppid:0}
  return {dir,exe,native,cache,portable,uninstall,runtime,cleanup}
}

test('只识别官方 Windows 安装目录和拥有独立包装器的免安装版',windows,async t=>{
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
  runtime.env.PORTABLE_EXECUTABLE_FILE=exe
  assert.equal(detectInstallation(runtime),undefined)
  runtime.env.PORTABLE_EXECUTABLE_FILE=portable
  assert.equal(detectInstallation(runtime),undefined)
  await writeFile(portable,'')
  runtime.env.PORTABLE_EXECUTABLE_DIR=join(portable,'..')
  assert.equal(detectInstallation(runtime),'portable')
  runtime.env.PORTABLE_EXECUTABLE_DIR=join(portable,'..','elsewhere')
  assert.equal(detectInstallation(runtime),undefined)
})

const compiler=join(process.env.SystemRoot??'','Microsoft.NET','Framework64','v4.0.30319','csc.exe')
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')

// 仅生成临时假应用。参数为 wait 时等到测试释放锁，其他启动只记录调用参数。
async function simulated(t:TestContext,mode:'portable'|'installer') {
  const f=await fixture(t)
  const {dir,native,runtime,exe,portable,cache,uninstall}=f
  const file=join(cache,'PushCenter-'+(mode==='portable'?'Portable':'Setup')+'-9.1.2.exe')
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
          string token=Environment.GetEnvironmentVariable("PUSHCENTER_UPDATE_ACK");
          if (token!=null && File.Exists(path+".early")) return 0;
          File.AppendAllText(path+".started",String.Join(" ",args)+"\\n");
          if (token!=null) {
            File.WriteAllText(path+".token",token);
            for (int i=0;i<500 && File.Exists(path+".hold");i++) Thread.Sleep(20);
            if (!File.Exists(path+".timeout")) File.WriteAllText(Path.Combine(
              Path.GetDirectoryName(path),".PushCenter-"+token+".ready"),"ready");
            File.WriteAllText(path+".finished","ok");
          }
        }
        return 0;
      }
    }`)
  execFileSync(compiler,['/nologo','/out:'+exe,fake],{windowsHide:true})
  execFileSync(compiler,['/nologo','/out:'+file,fake],{windowsHide:true})
  if (mode==='portable') {
    await copyFile(exe,portable)
    runtime.env.PORTABLE_EXECUTABLE_FILE=portable
  } else await writeFile(uninstall,'')
  const launch=async (path:string)=>{
    const proc=spawn(path,['wait'],{windowsHide:true,stdio:'ignore',cwd:dir})
    await new Promise<void>((ok,fail)=>proc.once('spawn',ok).once('error',fail))
    const done=new Promise<void>(ok=>proc.once('exit',()=>ok()))
    const release=async ()=>{await writeFile(path+'.exit','');await done}
    f.cleanup.push(release)
    return {id:proc.pid!,release}
  }
  const app=await launch(exe)
  const parent=mode==='portable'?await launch(portable):undefined
  runtime.pid=app.id
  runtime.ppid=parent?.id??0
  execFileSync(process.execPath,['scripts/build-update.mjs',native],{stdio:'inherit',windowsHide:true})
  return {...f,app,parent,file,hash:digest(await readFile(file))}
}

async function waitFor(path:string) {
  for (let i=0;i<150;i++) {
    const text=await readFile(path,'utf8').catch(()=>null)
    if (text!==null) return text.trim()
    await sleep(100)
  }
  assert.fail('未收到假应用的启动记录')
}

test('便携更新拒绝错误摘要或伪造的父包装器，原应用可继续使用',windows,async t=>{
  const {runtime,file,hash,dir}=await simulated(t,'portable')
  const {launchUpdate}=await import('../electron/main/update-install.ts')
  await assert.rejects(launchUpdate('installer',file,hash,runtime),/更新/)
  await assert.rejects(launchUpdate('portable',file,'0'.repeat(64),runtime),/校验/)
  await assert.rejects(launchUpdate('portable',file,hash,{...runtime,ppid:runtime.pid}),/包装|启动/)
  assert.ok(!(await readdir(dir)).some(p=>p.endsWith('.started')||p.endsWith('.tmp')))
})

test('应用未确认退出时取消交接并移除便携预备文件',windows,async t=>{
  const {native,runtime,file,hash,dir,portable}=await simulated(t,'portable')
  const original=await readFile(portable)
  const helper=spawn(join(native,'UpdateInstall.exe'),['portable',file,hash,String(runtime.pid),
    runtime.execPath,String(runtime.ppid),portable],{windowsHide:true,cwd:dir})
  let result=''
  helper.stdout.on('data',data=>{result+=data})
  helper.stdin.end()
  const code=await new Promise<number|null>((done,fail)=>helper.on('close',done).on('error',fail))
  assert.equal(result.trim(),'READY')
  assert.equal(code,1)
  assert.deepEqual(await readFile(portable),original)
  assert.ok(!(await readdir(dir)).some(p=>p.endsWith('.started')||p.endsWith('.tmp')))
})

test('便携更新等应用和包装器释放后原路径替换，只重启一次',windows,async t=>{
  const {runtime,file,portable,hash,app,parent,dir}=await simulated(t,'portable')
  const {launchUpdate}=await import('../electron/main/update-install.ts')
  await writeFile(portable+'.hold','')
  const other='.PushCenter-'+'0'.repeat(32)+'.ready'
  await writeFile(join(dir,other),'ready')
  await launchUpdate('portable',file,hash,runtime)
  assert.notEqual(digest(await readFile(portable)),hash)
  await app.release()
  await sleep(350)
  assert.ok(!(await readdir(dir)).some(p=>p.endsWith('.started')))
  await parent!.release()
  assert.equal(await waitFor(portable+'.started'),'--updated')
  assert.equal(digest(await readFile(portable)),hash)
  await sleep(3200)
  const retained=(await readdir(dir)).some(p=>p.endsWith('.bak'))
  await rm(portable+'.hold')
  assert.ok(retained,'解压超过三秒且没有就绪确认时应保留旧版')
  assert.match(await waitFor(portable+'.token'),/^[0-9a-f]{32}$/)
  await waitFor(portable+'.finished')
  for (let i=0;i<40 && (await readdir(dir)).some(p=>p.endsWith('.bak'));i++) await sleep(50)
  assert.deepEqual((await readdir(dir)).filter(p=>p.endsWith('.ready')||p.endsWith('.bak')),[other])
})

test('短时占用会重试，包被改写或新版提前退出则回滚，超时仍运行则保留备份',windows,async t=>{
  const {dir,portable,app,parent,file,hash}=await simulated(t,'portable')
  await Promise.all([app.release(),parent!.release()])
  const original=await readFile(portable)
  const update=await readFile(file)
  const helper=join(dir,'rollback.exe')
  const source=join(dir,'probe.cs')
  await writeFile(source,`
    using System;
    using System.IO;
    using System.Threading;
    class Probe {
      static int Main(string[] args) {
        var handle=File.Open(args[1],FileMode.Open,FileAccess.Read,FileShare.Read);
        new Thread(()=>{Thread.Sleep(400);handle.Dispose();}).Start();
        try { UpdateInstall.ReplaceAndStart(args[0],args[1],args[2],500); }
        catch (InvalidOperationException) { return 0; }
        return 1;
      }
    }`)
  execFileSync(compiler,['/nologo','/codepage:65001','/main:Probe','/r:System.Windows.Forms.dll',
    '/out:'+helper,join('native','UpdateInstall.cs'),source],{windowsHide:true,stdio:'inherit'})
  await writeFile(file,'损坏的测试内容')
  execFileSync(helper,[file,portable,hash],{windowsHide:true,timeout:15000})
  assert.deepEqual(await readFile(portable),original)
  assert.equal(await waitFor(portable+'.started'),'--updated')
  await rm(portable+'.started')
  await writeFile(file,update)
  await writeFile(portable+'.early','')
  execFileSync(helper,[file,portable,hash],{windowsHide:true,timeout:15000})
  assert.deepEqual(await readFile(portable),original)
  assert.equal(await waitFor(portable+'.started'),'--updated')
  await rm(portable+'.early')
  await writeFile(file,update)
  await writeFile(portable+'.hold','')
  await writeFile(portable+'.timeout','')
  execFileSync(helper,[file,portable,hash],{windowsHide:true,timeout:15000,stdio:'ignore'})
  await rm(portable+'.hold')
  assert.equal(await waitFor(portable+'.finished'),'ok')
  assert.equal(digest(await readFile(portable)),hash)
  assert.deepEqual(await readFile(file+'.bak'),original)
})

test('安装版等应用退出后调用静默更新并启动已安装应用',windows,async t=>{
  const {runtime,file,hash,app,exe}=await simulated(t,'installer')
  const {launchUpdate}=await import('../electron/main/update-install.ts')
  await launchUpdate('installer',file,hash,runtime)
  await app.release()
  assert.equal(await waitFor(file+'.started'),'/S --updated')
  assert.equal(await waitFor(exe+'.started'),'--updated')
})
