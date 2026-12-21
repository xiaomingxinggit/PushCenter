const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

// 在独立进程中给自己的隐藏控件发无障碍事件。没有钉钉窗口、剪贴板或发送权限。
test('控件事件只是唤醒信号，等待必须重新验证，且丢事件时仍会轮询和超时',
  {skip:process.platform!=='win32'}, t=>{
    const dir=mkdtempSync(join(tmpdir(),'pc-wait-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
    const exe=join(dir,'signals.exe')
    execFileSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),[
      '/nologo','/platform:x64','/codepage:65001','/utf8output','/r:System.Windows.Forms.dll','/out:'+exe,
      join('native','WindowSignals.cs'),join('tests','WindowSignalsTests.cs'),
    ],{windowsHide:true,stdio:'inherit'})
    execFileSync(exe,[],{windowsHide:true,stdio:'inherit',timeout:12000})
  })
