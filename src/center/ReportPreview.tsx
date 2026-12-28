import { useLayoutEffect, useRef, useState } from 'react'
import { previewSandbox } from '../runtime.ts'
import { douyinPage, douyinWidth } from './attachments.ts'
import { modulePath, type Draft, type PushModule } from './catalog.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'

type Props={draft:Draft; module:PushModule; active:boolean; douyin:boolean}

export function ReportPreview({draft,module,active,douyin}:Props) {
  const [phone,setPhone]=useState(false)
  const [fit,setFit]=useState(true)
  const [loaded,setLoaded]=useState<{html:string;doc:Document}>()
  const [notice,setNotice]=useState('')
  const frame=useRef<HTMLIFrameElement>(null)
  const canvas=useRef<HTMLDivElement>(null)
  const menu=useRef<HTMLDivElement>(null)
  const job=useRef<symbol|null>(null)
  const render=window.desktopRuntime?.previewPicture
  const ready=draft.status==='ready'
  const html=ready ? draft.html : ''
  const doc=loaded?.html===html ? loaded.doc : undefined
  const enabled=active && !!doc && !!render && ready && draft.images?.length===1

  // 只缩放预览框内的文档，保留报表实际列宽。滚动条始终在外框边缘。
  useLayoutEffect(()=>{
    if (!html) setLoaded(undefined)
    const el=frame.current,box=canvas.current
    const page=douyin && douyinPage(html)
    if (!page || !el || !box) return
    const sheet=el.parentElement!
    const wideWidth=douyinWidth(page.layout,page.days)
    el.style.width=wideWidth+'px'
    const body=doc===el.contentDocument ? doc?.body : undefined
    if (body) body.ownerDocument.documentElement.style.overflow='hidden'
    const measure=()=>{
      if (!box.clientWidth) return
      const scale=fit ? Math.min(1,box.clientWidth/wideWidth) : 1
      // 纯静态版的沙箱禁止访问正文，仍可在 iframe 内纵向滚动。
      const height=body ? Math.ceil(body.getBoundingClientRect().height) : Math.floor(box.clientHeight/scale)
      el.style.height=height+'px'
      el.style.transform='scale('+scale+')'
      sheet.style.width=Math.round(wideWidth*scale)+'px'
      sheet.style.height=Math.ceil(height*scale)+'px'
    }
    const observer=new ResizeObserver(measure)
    observer.observe(box)
    if (body) observer.observe(body)
    measure()
    return ()=>observer.disconnect()
  },[doc,douyin,fit,html])

  function closeMenu() {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover()
  }

  function showMenu(x:number,y:number) {
    const panel=menu.current
    if (!panel || !enabled || job.current) return
    if (!panel.matches(':popover-open')) panel.showPopover()
    const right=canvas.current!.getBoundingClientRect().right
    panel.style.left=Math.max(6,Math.min(x,innerWidth-panel.offsetWidth-6,right-panel.offsetWidth-6))+'px'
    panel.style.top=Math.max(6,Math.min(y,innerHeight-panel.offsetHeight-6))+'px'
    panel.querySelector('button')?.focus({preventScroll:true})
  }

  // iframe 内的右键事件不会冒泡到父页面。只由外层监听，报告本身始终禁用脚本。
  useLayoutEffect(()=>{
    setNotice('')
    if (!enabled || !doc || doc!==frame.current?.contentDocument) return
    const events=new AbortController()
    const options={signal:events.signal}
    doc.addEventListener('contextmenu',e=>{
      e.preventDefault()
      const el=frame.current!
      const box=el.getBoundingClientRect()
      const scale=box.width/el.clientWidth
      showMenu(box.left+e.clientX*scale,box.top+e.clientY*scale)
    },options)
    doc.addEventListener('pointerdown',closeMenu,options)
    doc.addEventListener('scroll',closeMenu,options)
    window.addEventListener('scroll',closeMenu,{...options,capture:true})
    window.addEventListener('resize',closeMenu,options)
    window.addEventListener('blur',closeMenu,options)
    return ()=>{
      events.abort()
      closeMenu()
      job.current=null
    }
  },[enabled,doc,html,phone,fit])

  async function copy() {
    closeMenu()
    if (!ready || !render || !enabled || !frame.current || job.current) return
    if (!navigator.clipboard?.write || typeof ClipboardItem==='undefined') {
      setNotice('当前环境不支持复制图片，请使用导出图片。')
      return
    }
    const current=job.current=Symbol()
    setNotice('正在生成图片…')
    try {
      const png=await render({name:draft.filename,bytes:new TextEncoder().encode(html),images:draft.images!})
      if (job.current!==current) return
      const image=new Blob([new Uint8Array(png)],{type:'image/png'})
      await navigator.clipboard.write([new ClipboardItem({'image/png':image})])
      if (job.current===current) setNotice('已复制图片')
    } catch (error) {
      if (job.current!==current) return
      const message=error instanceof Error ? error.message : ''
      setNotice(/[\u4e00-\u9fff]/.test(message) ? clean(message) : '复制图片失败，请检查剪贴板权限或使用导出图片。')
    } finally {
      if (job.current===current) job.current=null
    }
  }

  useLayoutEffect(()=>{
    if (!notice || job.current) return
    const timer=setTimeout(()=>setNotice(''),3200)
    return ()=>clearTimeout(timer)
  },[notice])

  const report=ready && <iframe ref={frame} sandbox={render ? previewSandbox : ''} title="推送预览" srcDoc={html}
    onLoad={e=>{
      const doc=e.currentTarget.contentDocument
      if (doc) setLoaded({html,doc})
    }}/>

  return <section className="center-preview" aria-label="推送预览" onContextMenu={e=>{
    if (!enabled) return
    e.preventDefault()
    showMenu(e.clientX,e.clientY)
  }}>
    <header className="center-tools">
      <h2>内容预览</h2>
      {douyin ? <div className="segmented" role="group" aria-label="预览缩放">
        <button aria-pressed={fit} onClick={()=>setFit(true)}>适合宽度</button>
        <button aria-pressed={!fit} onClick={()=>setFit(false)}>原始大小</button>
      </div> : <div className="segmented" role="group" aria-label="预览宽度">
        <button aria-pressed={!phone} onClick={()=>setPhone(false)}><Icon name="monitor" />电脑</button>
        <button aria-pressed={phone} onClick={()=>setPhone(true)}><Icon name="phone" />手机</button>
      </div>}
    </header>
    <div className={'center-canvas'+(!douyin && phone?' is-phone':'')} ref={canvas}
      tabIndex={enabled?0:undefined} aria-label={enabled?'报表预览，右键可复制图片':undefined}
      onKeyDown={e=>{
        if (!enabled || !(e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey))) return
        e.preventDefault()
        const box=e.currentTarget.getBoundingClientRect()
        showMenu(box.left+16,box.top+16)
      }}>
      {ready ? (douyin ? <div className="preview-sheet">{report}</div> : report) :
        <div className="empty" role="status">
          <Icon name="file" />
          <h2>{draft.status==='loading' ? '等待数据' : draft.status==='error' ? '无法读取数据' : '暂无可预览的内容'}</h2>
          <p>{clean(draft.message)}</p>
          <a href={modulePath(module)}>前往{clean(module.name)}<Icon name="arrow" /></a>
        </div>}
    </div>
    {enabled && <div ref={menu} className="preview-menu" role="menu" aria-label="报表操作" popover="auto">
      <button type="button" role="menuitem" onClick={copy}><Icon name="copy"/>复制图片</button>
    </div>}
    {notice && <div className="preview-notice" role="status">{notice}</div>}
  </section>
}
