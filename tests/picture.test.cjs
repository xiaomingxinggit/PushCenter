const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

// 在独立 Electron 进程检验 440px 断点、3 倍成图、页面底部和连续导出，不需要商户或个人数据。
test('离屏渲染按 iPhone 16 Pro Max 宽度输出两张完整长图', {skip: process.platform !== 'win32'}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pushcenter-render-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  const render = readFileSync('electron/main/picture.ts', 'utf8')
  writeFileSync(join(dir, 'picture.mjs'), stripTypeScriptTypes(render))
  const run = join(dir, 'test.mjs')
  writeFileSync(run, `
    import { app, nativeImage, BrowserWindow } from 'electron'
    import assert from 'node:assert/strict'
    import { renderPicture } from './picture.mjs'
    app.setPath('userData', import.meta.dirname)
    app.on('window-all-closed', () => {})
    app.whenReady().then(async () => {
      for (const height of [1120,1470]) {
        const html = '<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;height:600px}' +
          '@media (width:440px){body{height:' + height + 'px;background:linear-gradient(#123456 60%,#abcdee 80%)}}</style><body></body>'
        const png = await renderPicture(html)
        const image = nativeImage.createFromBuffer(png)
        assert.deepEqual(image.getSize(), {width:1320, height:height * 3})
        const pixels = image.toBitmap()
        assert.ok(pixels[0] < 140 && pixels[pixels.length-4] > 210)
        assert.equal(BrowserWindow.getAllWindows().length, 0)
      }
      await assert.rejects(renderPicture('<body style="width:900px">'), /尺寸/)
      assert.equal(BrowserWindow.getAllWindows().length, 0)
    }).then(() => app.quit(), error => { console.error(error); app.exit(1) })
  `)
  execFileSync(require('electron'), [run], {windowsHide: true, timeout: 40000})
})
