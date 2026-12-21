const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync, mkdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

// 与桌面主进程一样由 Vite 打包。只替换商家站点，实际使用 Electron、Playwright 和磁盘会话。
test('内置浏览器在后台处理三店页面和弹窗，隔离登录且重启可复用', { skip: process.platform !== 'win32' }, async t => {
  const { build } = await import('vite')
  const dir = mkdtempSync(join(tmpdir(), 'pc-browser-'))
  mkdirSync('dist/check', { recursive:true })
  const outDir = mkdtempSync(resolve('dist/check/embedded-'))
  t.after(() => {
    for (const path of [dir,outDir]) rmSync(path, { recursive:true, force:true, maxRetries:8 })
  })
  await build({ configFile:false, logLevel:'error', build:{
    ssr:'tests/embedded.electron.mjs', outDir,
    rolldownOptions:{ external:['electron','playwright-core','@playwright/mcp',/^@modelcontextprotocol\//], output:{ entryFileNames:'test.mjs' } },
  } })
  for (const phase of ['first','restart']) {
    execFileSync(require('electron'), [join(outDir,'test.mjs'),dir,phase], {windowsHide:true,timeout:phase==='first'?180000:60000,stdio:'inherit'})
  }
})
