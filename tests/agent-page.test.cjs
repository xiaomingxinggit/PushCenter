const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync, mkdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

test('页面工具在隔离手动标签中读表、操作控件和逐次确认，拒绝过期引用和敏感页面', {skip:process.platform!=='win32'}, async t=>{
  const { build } = await import('vite')
  const dir=mkdtempSync(join(tmpdir(),'pc-agent-page-'))
  mkdirSync('dist/check',{recursive:true})
  const outDir=mkdtempSync(resolve('dist/check/agent-page-'))
  t.after(()=>{
    for (const path of [dir,outDir]) rmSync(path,{recursive:true,force:true,maxRetries:8})
  })
  await build({configFile:false,logLevel:'error',build:{
    ssr:'tests/agent-page.electron.mjs',outDir,minify:true,
    rolldownOptions:{external:['electron','playwright-core','@playwright/mcp',/^@modelcontextprotocol\//],
      output:{entryFileNames:'test.mjs'}},
  }})
  execFileSync(require('electron'),[join(outDir,'test.mjs'),dir],{windowsHide:true,timeout:50000,stdio:'inherit'})
})
