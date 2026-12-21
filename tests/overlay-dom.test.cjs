const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

test('内置浏览器先归档每次遮罩，再核验并处理同一弹窗', { skip: process.platform !== 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-overlay-dom-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8 }))
  execFileSync(require('electron'), [join(__dirname, 'overlay-dom.electron.mjs'), dir],
    { windowsHide: true, timeout: 60000, stdio: 'inherit' })
})
