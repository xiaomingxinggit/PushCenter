import { useLayoutEffect, useRef, useState } from 'react'
import { previewLayout, previewSandbox } from '../runtime.ts'
import { pictureSize, type PictureLayout } from './attachments.ts'
import { modulePath, type Draft, type PushModule } from './catalog.ts'
import { clean } from './common.ts'
import { Icon } from './Icon.tsx'

const wideWidth=pictureSize('desktop').width

type Props={draft:Draft; module:PushModule; active:boolean; douyin:boolean}

export function ReportPreview({draft,module,active,douyin}:Props) {
  const [phone,setPhone]=useState(false)
  const [loaded,setLoaded]=useState<{html:string;doc:Document}>()
  const [notice,setNotice]=useState('')
  const frame=useRef<HTMLIFrameElement>(null)
  const canvas=useRef<HTMLDivElement>(null)
  const menu=useRef<HTMLDivElement>(null)
  const job=useRef<{layout?:PictureLayout}|null>(null)
  const render=window.desktopRuntime?.previewPicture
  const ready=draft.status==='ready'
  const html=ready ? draft.html : ''
  const doc=loaded?.html===html ? loaded.doc : undefined
  const enabled=active && !!doc && !!render && ready && draft.images?.length===1

  // 自动换版不会改变电脑 / 手机按钮的状态。尺寸变化时取消旧图，写入前再核对一次。
  function checkCopyLayout() {
    const layout=job.current?.layout
    if (layout && (!frame.current || layout!==previewLayout(frame.current))) {
      job.current=null
      setNotice('')
    }
  }

  // 宽版把两条滚动条都放在可见的预览框边缘，避免先拖到最右边才能上下滚动。
  useLayoutEffect(()=>{
    if (!html) setLoaded(undefined)
    const el=frame.current
    if (!douyin || !doc?.body || !el || doc!==el.contentDocument) return
    el.style.setProperty('--report-width',wideWidth+'px')
    const measure=()=>{
      checkCopyLayout()
      const wide=el.clientWidth===wideWidth
      doc.documentElement.style.overflow=wide ? 'hidden' : ''
      if (wide) el.style.setProperty('--report-height',Math.ceil(doc.body.getBoundingClientRect().height)+'px')
    }
    const observer=new ResizeObserver(measure)
    observer.observe(doc.body)
    measure()
    return ()=>observer.disconnect()
  },[doc,douyin,html])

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
      const box=frame.current!.getBoundingClientRect()
      showMenu(box.left+e.clientX,box.top+e.clientY)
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
  },[enabled,doc,html,phone])

  async function copy() {
    closeMenu()
    if (!ready || !render || !enabled || !frame.current || job.current) return
    if (!navigator.clipboard?.write || typeof ClipboardItem==='undefined') {
      setNotice('当前环境不支持复制图片，请使用导出图片。')
      return
    }
    const current=job.current={layout:douyin ? previewLayout(frame.current) : undefined}
    setNotice('正在生成图片…')
    try {
      const png=await render({name:draft.filename,bytes:new TextEncoder().encode(html),images:draft.images!})
      checkCopyLayout()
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

  return <section className="center-preview" aria-label="推送预览" onContextMenu={e=>{
    if (!enabled) return
    e.preventDefault()
    showMenu(e.clientX,e.clientY)
  }}>
    <header className="center-tools">
      <h2>内容预览</h2>
      <div className="segmented" role="group" aria-label="预览宽度">
        <button aria-pressed={!phone} onClick={()=>setPhone(false)}><Icon name="monitor" />电脑</button>
        <button aria-pressed={phone} onClick={()=>setPhone(true)}><Icon name="phone" />手机</button>
      </div>
    </header>
    <div className={'center-canvas'+(phone?' is-phone':'')} ref={canvas}
      tabIndex={enabled?0:undefined} aria-label={enabled?'报表预览，右键可复制图片':undefined}
      onKeyDown={e=>{
        if (!enabled || !(e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey))) return
        e.preventDefault()
        const box=e.currentTarget.getBoundingClientRect()
        showMenu(box.left+16,box.top+16)
      }}>
      {ready ? <iframe ref={frame} sandbox={render ? previewSandbox : ''} title="推送预览" srcDoc={html}
        onLoad={e=>{
          const doc=e.currentTarget.contentDocument
          if (doc) setLoaded({html,doc})
        }}/> :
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
