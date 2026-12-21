import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'

export async function checkOverlaySamples(page,runtime) {
  const open=page.getByRole('button',{name:'遮罩样本',exact:true})
  const dialog=page.getByRole('dialog',{name:'遮罩样本',exact:true})
  await open.click()
  await dialog.getByText('尚未检测到弹窗或遮罩').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await open.click()
  await dialog.getByText('尚未检测到弹窗或遮罩').waitFor()
  await runtime.evaluate(({webContents})=>{
    const tab=webContents.getAllWebContents().find(w=>w.getURL().startsWith('https://example.org/report'))
    return tab.executeJavaScript('('+function(){
      const promo=document.createElement('div')
      promo.id='test-overlay'
      promo.setAttribute('role','dialog')
      promo.style='position:fixed;inset:12%;z-index:9999;background:white'
      promo.innerHTML='<p>全新功能上线，欢迎体验</p><button>我知道了</button>'
      promo.querySelector('button').onclick=()=>promo.remove()
      document.body.append(promo)
    }.toString()+')()')
  })
  await dialog.getByText('已关闭',{exact:true}).first().waitFor()
  assert.equal((await page.evaluate(()=>window.desktopRuntime.assistant.samples())).samples[0].outcome,'closed')
  const row=dialog.locator('details').first()
  await row.locator('summary').click()
  if (process.env.PUSHCENTER_TEST_SCREENSHOTS) await page.screenshot({path:join(process.env.PUSHCENTER_TEST_SCREENSHOTS,'samples.png')})
  assert.match(await row.innerText(),/全新功能上线/)
  assert.match(await row.innerText(),/本机规则/)
  assert.doesNotMatch(await dialog.innerText(),/private|\u00b7/)
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
  const home=await runtime.evaluate(({app})=>app.getPath('userData'))
  const file=join(home,'overlay-test.jsonl')
  await runtime.evaluate(({dialog},file)=>{
    const original=dialog.showSaveDialog
    dialog.showSaveDialog=async()=>({canceled:false,filePath:file})
    globalThis.restoreSampleSave=()=>{dialog.showSaveDialog=original}
  },file)
  try {
    await dialog.getByRole('button',{name:'导出样本'}).click()
    await dialog.getByText('已导出 1 份样本').waitFor()
    assert.equal(JSON.parse(await readFile(file,'utf8')).outcome,'closed')
  } finally {await runtime.evaluate(()=>globalThis.restoreSampleSave())}
  await dialog.getByRole('button',{name:'关闭',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
}
