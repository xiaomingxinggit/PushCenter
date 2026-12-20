const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync, mkdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

test('独立浏览与助手只读取当前手动网页，切换和关闭后释放连接', {skip:process.platform!=='win32'}, async t=>{
  const { build } = await import('vite')
  const dir=mkdtempSync(join(tmpdir(),'pc-assistant-'))
  mkdirSync('dist/check',{recursive:true})
  const outDir=mkdtempSync(resolve('dist/check/assistant-'))
  t.after(()=>{
    for (const path of [dir,outDir]) rmSync(path,{recursive:true,force:true,maxRetries:8})
  })
  await build({configFile:false,logLevel:'error',build:{
    ssr:'tests/embedded-assistant.electron.mjs',outDir,minify:true,
    rolldownOptions:{external:['electron','playwright-core','@playwright/mcp',/^@modelcontextprotocol\//],
      output:{entryFileNames:'test.mjs'}},
  }})
  execFileSync(require('electron'),[join(outDir,'test.mjs'),dir],{windowsHide:true,timeout:50000,stdio:'inherit'})
})
