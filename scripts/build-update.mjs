import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform==='win32') {
  const directory=process.argv[2] || 'dist/native'
  mkdirSync(directory,{recursive:true})
  const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  execFileSync(compiler,['/nologo','/optimize+','/platform:x64','/codepage:65001','/utf8output',
    '/r:System.Windows.Forms.dll','/out:'+join(directory,'UpdateInstall.exe'),join('native','UpdateInstall.cs')],
    {stdio:'inherit',windowsHide:true})
}
