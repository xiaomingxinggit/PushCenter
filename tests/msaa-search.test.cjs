const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

test('钉钉 MSAA 搜索只接受当前分类、查询和连续稳定的唯一完整卡片',
  { skip: process.platform !== 'win32' }, t => {
    const dir = mkdtempSync(join(tmpdir(), 'pc-search-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    const exe = join(dir, 'search-test.exe')
    const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    execFileSync(csc, ['/nologo', '/platform:x64', '/utf8output', '/codepage:65001',
      '/r:System.Drawing.dll', '/r:Accessibility.dll', '/out:' + exe,
      join('native', 'SearchMatch.cs'), join('native', 'MsaaSearch.cs'), join('tests', 'MsaaSearchTests.cs')],
      { windowsHide: true, stdio: 'inherit' })
    execFileSync(exe, [], { windowsHide: true, stdio: 'inherit', timeout: 10000 })
  })
