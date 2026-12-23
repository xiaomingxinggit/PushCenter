const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const assert = require('node:assert/strict')

test('Web 截图遇到 Chrome 首帧捕获失败时只重试一次，其他错误照常返回', async t => {
  const { chromium } = await import('playwright-core')
  const { renderWebPicture } = await import('../web/picture.ts')
  const size = {width:1480, height:1065}
  const png = Buffer.alloc(24)
  png.writeUInt32BE(2960,16)
  png.writeUInt32BE(2130,20)
  const failed = new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot')
  let attempts=0, closed=0, failures=[failed]
  const page = {
    setDefaultTimeout(){}, route(){}, setContent(){}, evaluate(){return size},
    setViewportSize(value){assert.deepEqual(value,size)},
    async screenshot(){
      attempts++
      if (failures.length) throw failures.shift()
      return png
    },
  }
  t.mock.method(chromium,'launch',async()=>({newPage:async()=>page,close:async()=>{closed++}}))
  assert.equal(await renderWebPicture('<body/>','desktop'),png)
  assert.equal(attempts,2)
  failures=[failed,failed]
  await assert.rejects(renderWebPicture('<body/>','desktop'),failed)
  assert.equal(attempts,4)
  failures=[new Error('Page closed')]
  await assert.rejects(renderWebPicture('<body/>','desktop'),/Page closed/)
  assert.equal(attempts,5)
  assert.equal(closed,3)
})

// 在独立 Electron 进程检验两种断点、缩放、页面底部和连续导出，不需要商户或个人数据。
test('离屏渲染默认输出手机长图，手动选电脑宽图后仍可按默认尺寸导出', {skip: process.platform !== 'win32'}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pushcenter-render-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  const render = readFileSync('electron/main/picture.ts', 'utf8')
  const attachments = readFileSync('src/center/attachments.ts', 'utf8')
  writeFileSync(join(dir, 'attachments.mjs'), stripTypeScriptTypes(attachments))
  writeFileSync(join(dir, 'picture.mjs'), stripTypeScriptTypes(render).replace('../../src/center/attachments.ts', './attachments.mjs'))
  const run = join(dir, 'test.mjs')
  writeFileSync(run, `
    import { app, nativeImage, BrowserWindow } from 'electron'
    import assert from 'node:assert/strict'
    import { renderPicture } from './picture.mjs'
    app.setPath('userData', import.meta.dirname)
    app.on('window-all-closed', () => {})
    app.whenReady().then(async () => {
      for (const [layout,width,height,scale] of [[undefined,440,1120,3],['desktop',1480,1065,2],[undefined,440,1470,3]]) {
        const html = '<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;height:600px}' +
          '@media (width:' + width + 'px){body{height:' + height + 'px;background:linear-gradient(#123456 60%,#abcdee 80%)}}</style><body></body>'
        const png = await renderPicture(html,layout)
        const image = nativeImage.createFromBuffer(png)
        assert.deepEqual(image.getSize(), {width:width * scale, height:height * scale})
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
