import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform === 'win32') {
  const windows = process.env.SystemRoot
  const framework = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const types = join(windows, 'System32', 'WinMetadata')
  const dlls = ['System.Runtime', 'System.Runtime.WindowsRuntime', 'System.Runtime.InteropServices.WindowsRuntime']
  const winmd = ['Foundation', 'Graphics', 'Globalization', 'Storage', 'Media']
  const directory = process.argv[2] || 'dist/native'
  mkdirSync(directory, { recursive: true })
  execFileSync(join(framework, 'csc.exe'), [
    '/nologo', '/optimize+', '/platform:x64', '/codepage:65001', '/utf8output', '/out:' + join(directory, 'ReadRoster.exe'),
    '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:Accessibility.dll',
    ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(lib => '/r:' + join(framework, 'WPF', lib + '.dll')),
    ...dlls.map(lib => '/r:' + join(framework, lib + '.dll')),
    ...winmd.map(lib => '/r:' + join(types, 'Windows.' + lib + '.winmd')),
    join('native', 'ReadRoster.cs'), join('native', 'RosterDownload.cs'), join('native', 'Contact.cs'), join('native', 'ContactMatch.cs'), join('native', 'PictureSender.cs'),
    join('native', 'StudioGroup.cs'), join('native', 'Screenshot.cs'), join('native', 'DingTalkWindow.cs'), join('native', 'DingTalkFocus.cs'),
    join('native', 'DeliveryBatch.cs'), join('native', 'WindowSignals.cs'), join('native', 'ChatControls.cs'),
    join('native', 'SearchMatch.cs'), join('native', 'MsaaSearch.cs'),
  ], { stdio: 'inherit' })
  if (!process.argv[2]) await import('./build-update.mjs')
}
