const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

test('钉钉搜索只容忍 OCR 标点差异，单聊要求完整匹配昵称、实名和职务', {skip:process.platform !== 'win32'}, t=>{
  const dir=mkdtempSync(join(tmpdir(),'pc-contact-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const out=join(dir,'verify.exe')
  const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  execFileSync(compiler,['/nologo','/codepage:65001','/out:'+out,join('native','ContactMatch.cs'),join('tests','ContactMatchTests.cs')])
  execFileSync(out)
})
