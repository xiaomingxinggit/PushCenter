import assert from 'node:assert/strict'

// 使用真正的 ClipboardItem 和 PNG，只替换系统剪贴板写入，保留用户剪贴板。
export async function checkPreviewCopy(page, exported) {
  const wide=exported.readUInt32BE(16)===2960
  const canvas=page.locator('.center-canvas')
  const frame=page.frameLocator('iframe[title="推送预览"]')
  const menu=page.getByRole('menuitem',{name:'复制图片',exact:true})
  assert.equal(await page.evaluate(()=>!!navigator.clipboard?.write && typeof ClipboardItem==='function'),true)
  assert.equal(await page.locator('iframe[title="推送预览"]').getAttribute('sandbox'),'allow-same-origin')
  await page.evaluate(()=>{
    window.previewPng=null
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      write:async items=>{window.previewPng=await items[0].getType('image/png')},
    }})
  })
  await canvas.scrollIntoViewIfNeeded()
  if (wide) {
    await page.waitForFunction(()=>{
      const el=document.querySelector('.center-canvas')
      return el.scrollWidth>el.clientWidth && el.scrollHeight>el.clientHeight
    },null,{timeout:4000})
    await canvas.evaluate(el=>el.scrollTo(el.scrollWidth,el.scrollHeight))
    const edges=await canvas.evaluate(el=>[el.scrollLeft,el.scrollTop,document.documentElement.scrollWidth<=innerWidth])
    assert.ok(edges[0]>0 && edges[1]>0 && edges[2])
    await canvas.evaluate(el=>el.scrollTo(125,90))
  } else {
    assert.equal(await canvas.evaluate(el=>el.scrollLeft),0)
    await frame.locator('body').evaluate(()=>window.scrollTo(0,180))
  }
  const box=await canvas.boundingBox()
  const rightClick=()=>page.mouse.click(box.x+box.width/2,box.y+100,{button:'right'})
  const afterPaint=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  await canvas.focus()
  // 滚动会关闭菜单，先等前面的滚动事件分发完再模拟键盘操作。
  await afterPaint()
  await page.keyboard.press('Shift+F10')
  await menu.waitFor({timeout:3000})
  await page.keyboard.press('Escape')
  await menu.waitFor({state:'hidden'})
  await rightClick()
  await menu.waitFor({timeout:3000})
  if (await page.evaluate(()=>window.desktopRuntime?.localWeb)) {
    await afterPaint()
    await page.screenshot({path:'dist/check/preview-'+(wide?'wide':'phone')+'-menu.png'})
  }
  assert.equal(await menu.isVisible(),true)
  await page.keyboard.press('Escape')
  await menu.waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>window.previewPng),null)
  await rightClick()
  await menu.click()
  await page.getByText('已复制图片',{exact:true}).waitFor({timeout:20000})
  const same=await page.evaluate(async base64=>{
    const bytes=new Uint8Array(await window.previewPng.arrayBuffer())
    const file=atob(base64)
    return bytes.length===file.length && bytes.every((x,i)=>x===file.charCodeAt(i))
  },exported.toString('base64'))
  assert.ok(same,'剪贴板整图的每个字节都应与导出一致')
  await page.evaluate(()=>{delete navigator.clipboard;delete window.previewPng})
}

// 在手机长图旁留白触发，验证权限错误、切换预览时取消正在生成的旧图片。
export async function checkCopyGuards(page) {
  const canvas=page.locator('.center-canvas')
  const menu=page.getByRole('menuitem',{name:'复制图片',exact:true})
  const request=async()=>{
    await canvas.click({button:'right',position:{x:16,y:72}})
    await menu.click()
  }
  await page.evaluate(()=>{
    window.writeAttempts=0
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      write:async()=>{window.writeAttempts++;throw new DOMException('Denied','NotAllowedError')},
    }})
  })
  await request()
  await page.getByText(/复制图片失败，请检查剪贴板权限/).waitFor()
  async function cancelOnChange(change) {
    const pending=Promise.withResolvers()
    await page.route('**/api/center/preview-picture',handler=>pending.resolve(handler),{times:1})
    await request()
    await page.getByText('正在生成图片…',{exact:true}).waitFor()
    const delayed=await pending.promise
    await change()
    const finished=page.waitForEvent('requestfinished',r=>r.url().endsWith('/center/preview-picture'))
    await delayed.fulfill({json:{data:'AA=='}})
    await finished
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.equal(await page.evaluate(()=>window.writeAttempts),1,'切换后不得将旧版式的图片放入剪贴板')
    assert.equal(await page.locator('.preview-notice').count(),0)
  }
  await cancelOnChange(()=>page.getByRole('button',{name:'电脑',exact:true}).click())
  await cancelOnChange(async()=>{
    await page.setViewportSize({width:440,height:956})
    await page.waitForFunction(()=>document.querySelector('.center-canvas iframe').clientWidth<690)
  })
  await page.evaluate(()=>{delete navigator.clipboard;delete window.writeAttempts})
}
