const { test } = require('node:test')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const assert = require('node:assert/strict')

const article=(period,layout,days)=>'<article id="douyin-page" data-source="trade_shop_trade_overview" data-period="'+period+'" data-layout="'+layout+'" data-days="'+days+'"></article>'

test('抖音截图宽度只取自报表，旧手机偏好、桌面偏好和定时任务共用宽图',async()=>{
  const {pictureSize}=await import('../src/center/attachments.ts')
  for(const layout of [undefined,'phone','desktop']) {
    for (const [period,mode,days,width] of [
      ['day','day',1,1870],['week','week',7,1970],['month','split',31,1970],
      ['month','month',1,1970],['month','month',27,3934],['month','month',31,4462],
    ]) {
      const size=pictureSize(layout,article(period,mode,days))
      assert.deepEqual([size.width,size.scale,size.maxHeight],[width,3,6200])
      for (const scale of [2,3,4]) assert.equal(pictureSize(layout,article(period,mode,days),scale).scale,scale)
    }
  }
  const other=pictureSize(undefined,'<article id="op-page"></article>')
  assert.deepEqual([other.width,other.scale,other.maxHeight],[440,3,5200])
})

test('Web 截图遇到 Chrome 首帧捕获失败时只重试一次，其他错误照常返回', async t => {
  const { chromium } = await import('playwright-core')
  const { renderWebPicture } = await import('../web/picture.ts')
  const size = {width:1970, height:2400}
  const html=article('month','split',31)
  const png = Buffer.alloc(1024)
  png.write('89504e470d0a1a0a','hex')
  png.writeUInt32BE(5910,16)
  png.writeUInt32BE(7200,20)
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
  assert.equal(await renderWebPicture(html,'phone'),png)
  assert.equal(attempts,2)
  failures=[failed,failed]
  await assert.rejects(renderWebPicture(html,'desktop'),failed)
  assert.equal(attempts,4)
  failures=[new Error('Page closed')]
  await assert.rejects(renderWebPicture(html),/Page closed/)
  assert.equal(attempts,5)
  assert.equal(closed,3)
})

// 在独立 Electron 进程检验两种断点、缩放、页面底部和连续导出，不需要商户或个人数据。
test('离屏渲染按抖音周期输出完整宽图，其他报告保持原有手机长图', {skip: process.platform !== 'win32'}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pushcenter-render-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  const render = readFileSync('electron/main/picture.ts', 'utf8')
  const attachments = readFileSync('src/center/attachments.ts', 'utf8')
  writeFileSync(join(dir, 'attachments.mjs'), stripTypeScriptTypes(attachments))
  const tiles=stripTypeScriptTypes(readFileSync('electron/main/picture-tiles.ts','utf8'))
    .replace("'playwright-core/lib/utilsBundle'",JSON.stringify(require.resolve('playwright-core/lib/utilsBundle')))
  writeFileSync(join(dir, 'picture-tiles.mjs'), tiles)
  writeFileSync(join(dir, 'picture.mjs'), stripTypeScriptTypes(render).replace('../../src/center/attachments.ts', './attachments.mjs')
    .replace('./picture-tiles.ts','./picture-tiles.mjs'))
  const run = join(dir, 'test.mjs')
  writeFileSync(run, `
    import { app, nativeImage, BrowserWindow } from 'electron'
    import assert from 'node:assert/strict'
    import { renderPicture } from './picture.mjs'
    app.setPath('userData', import.meta.dirname)
    app.on('window-all-closed', () => {})
    app.whenReady().then(async () => {
      const article=${article.toString()}
      for (const [layout,width,height,scale,report=''] of [[undefined,440,1120,3],['phone',1870,1065,2,article('day','day',1)],
        ['desktop',1970,1065,4,article('week','week',7)],[undefined,1970,5300,3,article('month','split',31)],
        ['desktop',4462,1100,2,article('month','month',31)],[undefined,440,1470,3]]) {
        const html = '<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;height:600px}' +
          '@media (width:' + width + 'px){body{height:' + height + 'px;background:linear-gradient(#123456 60%,#abcdee 80%)}}</style><body>'+report+'</body>'
        const png = await renderPicture(html,layout,scale)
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
