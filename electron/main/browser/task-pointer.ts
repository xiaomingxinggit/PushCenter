import type { WebContents } from 'electron'

// 只在采集页面的独立 JS 环境运行。没有网页到主进程的通道，不读取文字或输入内容。
function installPointer() {
  const scope = window as Window & { taskPointer?: { show:(x:number,y:number,press:boolean)=>void; close:()=>void } }
  if (scope.taskPointer || !/^https:\/\/(fxg|qianchuan|compass)\.jinritemai\.com$/.test(location.origin)) return
  const host = document.createElement('div')
  host.dataset.pushcenterPointer = ''
  host.setAttribute('aria-hidden','true')
  host.inert = true
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;overflow:visible!important'
  const shadow = host.attachShadow({mode:'open'})
  const arrow = document.createElementNS('http://www.w3.org/2000/svg','svg')
  arrow.setAttribute('viewBox','0 0 22 27')
  arrow.style.cssText = 'position:absolute;left:-2px;top:-2px;width:22px;height:27px;pointer-events:none;filter:drop-shadow(0 1px 2px #07195266)'
  const shape = document.createElementNS(arrow.namespaceURI,'path')
  shape.setAttribute('d','M2 2L20 15L12 16L16 24L12 26L8 18L2 23Z')
  shape.setAttribute('fill','#163bda')
  shape.setAttribute('stroke','white')
  shape.setAttribute('stroke-width','1.7')
  shape.setAttribute('stroke-linejoin','round')
  arrow.append(shape)
  shadow.append(arrow)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  let timer:number
  let lastX=0, lastY=0

  function show(x:number,y:number,press:boolean) {
    if (x<0 || y<0 || x>=innerWidth || y>=innerHeight || /login|passport|signin|authorize/i.test(location.pathname)) return
    // 只移动箭头。即使下一次定位紧跟点击，波纹也应留在上次实际按下的位置。
    if (host.isConnected && !reduce.matches && (x!==lastX || y!==lastY)) {
      arrow.animate([{transform:'translate('+(lastX-x)+'px,'+(lastY-y)+'px)'},{transform:'none'}],
        {duration:95,easing:'ease-out'})
    }
    lastX=x
    lastY=y
    host.style.setProperty('left',x+'px','important')
    host.style.setProperty('top',y+'px','important')
    if (!host.isConnected) document.documentElement.append(host)
    if (press) {
      const ring = document.createElement('span')
      ring.dataset.ripple = ''
      ring.style.cssText = 'position:fixed;width:28px;height:28px;pointer-events:none;border-radius:50%;border:2px solid #2352ef;background:#2352ef30;box-shadow:0 0 0 1px white'
      ring.style.left=x-16+'px'
      ring.style.top=y-16+'px'
      shadow.prepend(ring)
      const frames = reduce.matches ? [{opacity:1},{opacity:0}] :
        [{transform:'scale(.22)',opacity:1},{transform:'scale(1.55)',opacity:0}]
      ring.animate(frames,{duration:reduce.matches?180:440,easing:'ease-out'}).onfinish=()=>ring.remove()
    }
    clearTimeout(timer)
    timer=window.setTimeout(()=>host.remove(),1450)
  }

  // 直播计划和日期控件由采集脚本调用元素 click()，没有对应的 CDP 鼠标坐标。
  function onClick(event:MouseEvent) {
    if (event.isTrusted || !(event.target instanceof Element) || event.target.closest('input[type="password"],#captcha_container')) return
    const rect = event.target.getBoundingClientRect()
    if (rect.width && rect.height) show(rect.x+rect.width/2,rect.y+rect.height/2,true)
  }
  function close() {
    clearTimeout(timer)
    host.remove()
    window.removeEventListener('click',onClick,true)
    delete scope.taskPointer
  }
  window.addEventListener('click',onClick,{capture:true,passive:true})
  scope.taskPointer={show,close}
}

const install = '('+installPointer.toString()+')()'

export function attachTaskPointer(contents:WebContents) {
  function run(code:string) {
    if (contents.isDestroyed()) return
    // 导航或关闭页面时可能失去执行环境。指示器不参与采集结果和输入调度。
    void contents.executeJavaScriptInIsolatedWorld(1002,[{code}]).catch(()=>{})
  }
  const ready=()=>run(install)
  contents.on('dom-ready',ready)
  if (!contents.isLoadingMainFrame()) ready()
  return {
    show({type,x,y}:Record<string,unknown>) {
      if (type!=='mousePressed' && type!=='mouseMoved') return
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      run('window.taskPointer?.show('+x+','+y+','+(type==='mousePressed')+')')
    },
    close() {
      contents.off('dom-ready',ready)
      run('window.taskPointer?.close()')
    },
  }
}
