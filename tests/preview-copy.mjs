import assert from 'node:assert/strict'

// 使用真正的 ClipboardItem 和 PNG，只替换系统剪贴板写入，保留用户剪贴板。
export async function checkPreviewCopy(page, exported) {
  const wide=exported.readUInt32BE(16)>1320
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
    const fit=await page.getByRole('button',{name:'适合宽度',exact:true}).getAttribute('aria-pressed')==='true'
    await page.waitForFunction(({fit,width})=>{
      const el=document.querySelector('.center-canvas'),iframe=el.querySelector('iframe')
      if(Math.abs(iframe.clientWidth-width)>1 || document.documentElement.scrollWidth>innerWidth) return false
      return fit ? el.scrollWidth<=el.clientWidth+1 : el.scrollWidth>el.clientWidth && el.scrollHeight>el.clientHeight
    },{fit,width:exported.readUInt32BE(16)/2},{timeout:4000})
    if(!fit) {
      await canvas.evaluate(el=>el.scrollTo(el.scrollWidth,el.scrollHeight))
      const edges=await canvas.evaluate(el=>[el.scrollLeft,el.scrollTop])
      assert.ok(edges[0]>0 && edges[1]>0)
      await canvas.evaluate(el=>el.scrollTo(125,90))
    }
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
  if (wide) {
    await rightClick()
    assert.equal(await menu.count(),0)
  } else {
    await page.keyboard.press('Shift+F10')
    await menu.waitFor({timeout:3000})
    await page.keyboard.press('Escape')
    await menu.waitFor({state:'hidden'})
    await rightClick()
    await menu.waitFor({timeout:3000})
    if (await page.evaluate(()=>window.desktopRuntime?.localWeb)) {
      await afterPaint()
      await page.screenshot({path:'dist/check/preview-phone-menu.png'})
    }
    assert.equal(await menu.isVisible(),true)
    await page.keyboard.press('Escape')
    await menu.waitFor({state:'hidden'})
    assert.equal(await page.evaluate(()=>window.previewPng),null)
    await rightClick()
    await menu.click()
  }
  await page.getByText('已复制图片',{exact:true}).waitFor({timeout:20000})
  const same=await page.evaluate(async base64=>{
    const bytes=new Uint8Array(await window.previewPng.arrayBuffer())
    const file=atob(base64)
    return bytes.length===file.length && bytes.every((x,i)=>x===file.charCodeAt(i))
  },exported.toString('base64'))
  assert.ok(same,'剪贴板整图的每个字节都应与导出一致')
  await page.evaluate(()=>{delete navigator.clipboard;delete window.previewPng})
}

// 验证剪贴板权限错误、手动缩放或切换页面时取消正在生成的图片。
export async function checkCopyGuards(page) {
  const canvas=page.locator('.center-canvas')
  const request=async()=>{
    await canvas.scrollIntoViewIfNeeded()
    // 窄屏时预览区在设置面板下方，等页面滚动事件结束后再右键复制。
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const box=await canvas.boundingBox()
    await page.mouse.click(box.x+16,box.y+72,{button:'right'})
  }
  await page.evaluate(()=>{
    window.writeAttempts=0
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      write:async items=>{
        await items[0].getType('image/png')
        window.writeAttempts++
        throw new DOMException('Denied','NotAllowedError')
      },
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
  await cancelOnChange(()=>page.getByRole('button',{name:'适合宽度',exact:true}).click())
  await page.setViewportSize({width:440,height:956})
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('.center-canvas')
    return canvas.scrollWidth<=canvas.clientWidth+1 && canvas.querySelector('iframe').clientWidth>=1869
  })
  await cancelOnChange(()=>page.getByRole('link',{name:'运营汇总',exact:true}).first().click())
  await page.evaluate(()=>{delete navigator.clipboard;delete window.writeAttempts})
}
