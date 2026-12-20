const {test}=require('node:test')
const {execFileSync}=require('node:child_process')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')

test('钉钉任务居中主窗口，最大化文档，结束后恢复原位置和大小再最小化',
  {skip:process.platform!=='win32'},t=>{
    const dir=mkdtempSync(join(tmpdir(),'pc-window-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
    const exe=join(dir,'window-test.exe')
    const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    execFileSync(csc,['/nologo','/platform:x64','/utf8output','/codepage:65001',
      '/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/out:'+exe,
      join('native','DingTalkWindow.cs'),join('tests','dingtalk-window.cs')],{windowsHide:true,stdio:'inherit'})
    execFileSync(exe,[],{windowsHide:true,stdio:'inherit',timeout:20000})
  })
