import type { visibleText } from './mcp.ts'

export type PageAction = {
  action:'click'|'fill'|'check'|'select'|'hover'|'press'|'scroll'|'wait'
  ref?:string; value?:string; checked?:boolean; key?:string; distance?:number; milliseconds?:number
}
export type PageRequest =
  | {mode:'snapshot'; token:string; section:'all'|'text'|'controls'|'tables'; offset:number}
  | {mode:'inspect'|'execute'; token:string; operation:PageAction}

type Control = {ref:string; name:string; role:string; options?:string[]; checked?:boolean}
type Reference = {ref:string; signature:string; pending?:{token:string; state:string}}
type Bindings = {url:string; nodes:WeakMap<Element,Reference>}

// 整个函数在独立 JS 世界中运行。引用只存在于当前文档的 WeakMap 中，不写入 DOM 属性。
// 执行时必须仍是之前的同一个节点，且操作含义和确认时的表单状态都没有改变。
export function pageWorld(read:typeof visibleText,sensitive:RegExp,request:PageRequest) {
  const blocked={kind:'blocked'} as const
  const changed={kind:'changed'} as const
  const invalid={kind:'invalid'} as const
  const done={kind:'done'} as const
  const clean=(text:string)=>text.replace(/[\u0000-\u001f\u007f\u00b7\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim()
  const visible=(el:Element)=>!el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.checkVisibility({opacityProperty:true,visibilityProperty:true}) && el.getClientRects().length>0
  const credential=/身份证|银行卡|信用卡|卡号|支付信息|安全码|助记词|cvv|cc-|one-time-code|username|passcode|pin[-_ ]?code|credit[-_ ]?card/i
  const accountMenu='.qc-navigator-account,.checkout-account,.qc-ui-navigator-account-item,.account-list-item,[class*=account-switch i],[class*=switch-account i],[class*=account-select i]'
  const hidden=new WeakSet<Element>()
  // 表头中的口令说明可能和实际值相隔多行。隐藏整张敏感表，普通表只排除有问题的行。
  for (const row of document.querySelectorAll<HTMLElement>('tr,[role=row],form')) {
    if (!sensitive.test(row.innerText) && !credential.test(row.innerText)) continue
    const table=row.closest('table,[role=table],[role=grid]')
    hidden.add(table && (row.querySelector('th,[role=columnheader]') || table.querySelector('tr,[role=row]')===row) ? table : row)
  }
  const withheld=(node:Element|null)=>{
    for (let el=node;el;el=el.parentElement) if (hidden.has(el)) return true
    return false
  }
  const texts:string[]=[]
  const content=new WeakMap<Node,string>()
  let previousSensitive=false
  if (!read(true,(node,text)=>{
    if (withheld(node.parentElement)) return
    const unsafe=sensitive.test(text) || credential.test(text)
    if (!unsafe && !previousSensitive) {
      content.set(node,clean(text.slice(0,600)))
      if (request.mode==='snapshot') texts.push(text.slice(0,600))
    }
    previousSensitive=unsafe
  })) return blocked
  const authentication=/登录|登陆|授权|验证|密码|扫码|(?:切换|选择|更换)(?:店铺|[账帐][号户])|(?:店铺|[账帐][号户])(?:切换|选择)|captcha|sign[-_ ]?in|log[-_ ]?in|(?:switch|select)[-_ ]?(?:shop|account)|(?:shop|account)[-_ ]?(?:switch|select|picker)|(?:^|[^a-z])(?:otp|mfa|auth|passport)(?:[^a-z]|$)/i
  const dialogs='dialog,[role=dialog],[role=alertdialog],[aria-modal=true]'
  const overlays=dialogs+',[class*=modal i],[class*=popup i],[class*=banner i]'
  for (const panel of document.querySelectorAll<HTMLElement>(dialogs)) {
    if (visible(panel) && authentication.test(panel.innerText)) return blocked
  }
  const scope=globalThis as typeof globalThis & {[key:symbol]:Bindings|undefined}
  const key=Symbol.for('PushCenter.pageTools')
  const selector='a[href],button,input,textarea,select,[role=button],[role=link],[role=checkbox],[role=tab],[role=option],[role=menuitem],[role=combobox],[role=switch],[onclick]'
  const elements=()=>document.querySelectorAll<HTMLElement>(selector)
  const textOf=(el:Element)=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    const parts:string[]=[]
    while (walker.nextNode() && parts.length<40) {
      const text=content.get(walker.currentNode)
      if (text) parts.push(text)
    }
    return clean(parts.join(' '))
  }
  const fields=(el:Element)=>['id','class','name','aria-label','title','placeholder','autocomplete'].map(k=>el.getAttribute(k)).join(' ')
  const values=[...document.querySelectorAll<HTMLInputElement>('input,textarea')].map(el=>clean(el.value)).filter(Boolean)
  const privateText=(text:string)=>values.some(value=>value===text || value.length>3 && text.includes(value))
  const allowedTarget=(href:string)=>{
    const url=URL.parse(href,document.baseURI)
    return url?.protocol==='https:' && !url.username && !url.password && !url.port
  }
  const describe=(el:HTMLElement)=>{
    if (!visible(el) || withheld(el) || el.closest(accountMenu) || el.matches(':disabled,[aria-disabled=true],[readonly]') ||
      el.closest('[contenteditable],[aria-disabled=true]') || el.isContentEditable) return
    const input=el instanceof HTMLInputElement ? el : undefined
    const select=el instanceof HTMLSelectElement ? el : undefined
    const anchor=el.closest('a')
    if (input && !['text','search','number','date','month','time','checkbox','radio'].includes(input.type)) return
    if (anchor && (!allowedTarget(anchor.href) || anchor.hasAttribute('download'))) return
    const form='form' in el && el.form instanceof HTMLFormElement ? el.form : el.closest('form')
    if (form && (!allowedTarget(form.action) || form.querySelector('input[type=password],input[type=file],input[autocomplete^="cc-"]') ||
      authentication.test(form.innerText) || credential.test(form.innerText) || sensitive.test(form.innerText))) return
    if (el.hasAttribute('formaction') && !allowedTarget(el.getAttribute('formaction')!)) return
    const labels=(input ?? select ?? (el instanceof HTMLTextAreaElement ? el : undefined))?.labels
    const label=labels ? [...labels].filter(visible).map(textOf).join(' ') : ''
    const own=select ? '' : textOf(el)
    const aria=clean(el.getAttribute('aria-label') ?? '')
    const name=clean(label || (own && !/^[×✕✖]$/.test(own) ? own : aria) || own || el.getAttribute('placeholder') || el.title || '')
    const info=fields(el)+' '+name+' '+label+' '+own
    const submitter=el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el : undefined
    const destination=anchor?.href || (submitter?.hasAttribute('formaction')?submitter.formAction:form?.action) || ''
    const method=submitter?.hasAttribute('formmethod') ? submitter.formMethod : form?.method
    const target=submitter?.hasAttribute('formtarget') ? submitter.formTarget : form?.target
    if (!name || name.length>120 || privateText(name) || privateText(aria) || sensitive.test(info) || credential.test(info) || authentication.test(info+' '+destination) ||
      /[?&#]aavid=/i.test(destination) || /[账帐][号户]|account/i.test(info) || select && /店铺|商家/.test(name)) return
    if (el.closest('label')?.control && el.closest('label')?.control!==el) return
    const options=select ? [...select.options].filter(option=>!option.matches(':disabled,[hidden]')).slice(0,50) : undefined
    const choices=options?.map(option=>clean(option.label))
    if (choices?.some(value=>privateText(value) || sensitive.test(value) || credential.test(value) || authentication.test(value) || value.length>120)) return
    const ariaRole=el.getAttribute('role') ?? ''
    const role=input ? input.type : select ? 'select' : anchor ? 'link' : el instanceof HTMLTextAreaElement ? 'textarea' :
      /^(?:button|link|checkbox|tab|option|menuitem|combobox|switch)$/.test(ariaRole) ? ariaRole : 'button'
    const row=el.closest<HTMLElement>('tr,li,[role=row],[role=listitem]')
    const panel=el.closest(overlays)
    const context=row ? textOf(row) : panel && textOf(panel)
    const signature=JSON.stringify([info,role,destination,el.getAttribute('onclick'),method,target,context,
      el.dataset,row?.id,row?.dataset,choices,options?.map(o=>o.value)])
    return {name,role,signature,info,destination,input,select,anchor,form,method,options,choices,context,panel}
  }

  if (request.mode==='snapshot') {
    const {section,offset}=request
    const next:{controls?:number; tables?:number; text?:number}={}
    const all=section==='all'
    let controlSize=all ? 5600 : 14500
    let tableSize=all ? 5400 : 14500
    let position=0
    const nodes=new WeakMap<Element,Reference>()
    const controls:Control[]=[]
    if (all || section==='controls') for (const el of elements()) {
      const item=describe(el)
      if (!item || position++<offset) continue
      const {name,role,signature,choices,input}=item
      const ref=request.token+'-'+controls.length
      const entry:Control={ref,name,role}
      if (choices) entry.options=choices
      if (input && ['checkbox','radio'].includes(input.type)) entry.checked=input.checked
      controlSize-=JSON.stringify(entry).length+1
      if (controlSize<0) {next.controls=offset+controls.length;break}
      nodes.set(el,{ref,signature})
      controls.push(entry)
    }
    const tables:string[][][]=[]
    position=0
    if (all || section==='tables') for (const table of document.querySelectorAll('table,[role=table],[role=grid]')) {
      if (!visible(table)) continue
      const rows:string[][]=[]
      for (const row of table.querySelectorAll('tr,[role=row]')) {
        if (!visible(row)) continue
        const cells=[...row.querySelectorAll('th,td,[role=columnheader],[role=rowheader],[role=cell],[role=gridcell]')]
          .filter(visible).slice(0,16).map(cell=>textOf(cell).slice(0,160))
        if (!cells.some(Boolean) || position++<offset) continue
        tableSize-=JSON.stringify(cells).length+3
        if (tableSize<0) {next.tables=position-1;break}
        rows.push(cells)
      }
      if (rows.length) tables.push(rows)
      if (tableSize<0) break
    }
    scope[key]={url:location.href,nodes}
    return {kind:'snapshot',texts,tables,controls,next} as const
  }

  const {action,ref,checked,value,key:pressed,distance}=request.operation
  if (action==='wait') return done
  if (action==='scroll') {
    window.scrollBy({top:distance,behavior:'instant'})
    return done
  }
  const bindings=scope[key]
  if (!bindings || bindings.url!==location.href) return changed
  const el=Array.from(elements()).find(node=>bindings.nodes.get(node)?.ref===ref)
  const bound=el && bindings.nodes.get(el)
  const item=el && describe(el)
  if (!el || !item || !bound || bound.signature!==item.signature) return changed
  const {input,select,options,name,info,form,anchor,destination,role}=item
  const editable=input && ['text','search','number','month','date','time'].includes(input.type) || el instanceof HTMLTextAreaElement
  const matches=options?.filter(o=>clean(o.label)===value)
  if (action==='fill' && !editable ||
    action==='select' && (!select || select.multiple || matches?.length!==1) ||
    action==='check' && (!input || input.type!=='checkbox' && !(input.type==='radio' && checked))) return invalid
  const formState=()=>JSON.stringify([form && [...form.elements].map(x=>[x.getAttribute('name'),x.getAttribute('type'),
    'value' in x && x.value,'checked' in x && x.checked]),input?.checked,input?.value,select?.selectedIndex])
  const state=formState()
  if (request.mode==='inspect') {
    const risky=/发送|提交|确认|同意|付款|支付|购买|下单|退款|转账|开通|签约|绑定|修改|保存|新增|创建|删除|清除|发布|上架|下架|导出|下载|上传|分享|注销|退出|取消订单|启用|停用|投放|send|submit|confirm|pay|transfer|buy|delete|remove|save|update|publish|logout|download|upload|share/i
    const search=input?.type==='search' || /搜索|查询|关键词|关键字|search/i.test(info)
    const filter=/筛选|仅显示|时间|月份|日期|排序|分类|filter|sort/i.test(info)
    const ordinary=/^(?:查询|搜索|筛选|查看|详情|查看详情|展开|收起|更多|上一页|下一页|首页|末页|刷新|返回|帮助|search|filter|next|previous|show more)$/i.test(name)
    const crossOrigin=!!destination && new URL(destination,location.href).origin!==location.origin
    const handler=el.getAttribute('onclick') ?? ''
    const dangerous=risky.test([info,destination,value,handler,item.panel && item.context].join(' ')) ||
      !!form && item.method!=='get' || crossOrigin
    const safe=!dangerous && (action==='hover' ||
      action==='click' && (ordinary || role==='tab' || !!anchor && !anchor.search && !anchor.hash) ||
      action==='fill' && search ||
      (action==='check' || action==='select') && filter ||
      action==='press' && (pressed!=='Enter' || search))
    bound.pending={token:request.token,state}
    return {kind:'inspect',name,ask:!safe,context:item.context?.slice(0,180),
      destination:destination ? new URL(destination,location.href).hostname : ''} as const
  }
  const pending=bound.pending
  delete bound.pending
  if (pending?.token!==request.token || pending.state!==state) return changed
  el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})
  const rect=el.getBoundingClientRect()
  const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
  if (!hit || !el.contains(hit)) return changed
  const notify=()=>{
    el.dispatchEvent(new Event('input',{bubbles:true}))
    if (el.isConnected) el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  if (action==='click') el.click()
  else if (action==='fill' && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    el.value=value!
    if (el.value!==value) return invalid
    notify()
  } else if (action==='check' && input) {
    if (input.checked!==checked) input.click()
    if (input.checked!==checked) return invalid
  } else if (action==='select' && select) {
    select.selectedIndex=matches![0].index
    notify()
  } else if (action==='hover') {
    for (const type of ['mouseover','mouseenter','mousemove']) {
      if (el.isConnected) el.dispatchEvent(new MouseEvent(type,{bubbles:type!=='mouseenter',view:window}))
    }
  } else if (action==='press') {
    const fire=(type:string)=>el.dispatchEvent(new KeyboardEvent(type,{key:pressed,code:pressed,bubbles:true,cancelable:true}))
    // 合成回车没有浏览器的默认提交行为。仅对未被页面自行处理的普通搜索补交一次。
    let submitted=false
    const onSubmit=()=>{submitted=true}
    window.addEventListener('submit',onSubmit,true)
    try {
      if (fire('keydown') && pressed==='Enter' && el.isConnected && !submitted && fire('keypress') && !submitted &&
          input && form && input.form===form && form.method==='get' && (input.type==='search' || /搜索|查询|search/i.test(info))) {
        if (describe(el)?.signature!==item.signature || state!==formState()) return changed
        form.requestSubmit()
      }
    } finally {
      window.removeEventListener('submit',onSubmit,true)
    }
    if (el.isConnected) fire('keyup')
  } else return invalid
  return done
}
