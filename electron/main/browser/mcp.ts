import type { WebContents } from 'electron'
import { chromium } from 'playwright-core'
import { PageTransport } from './transport.ts'

// 在隔离世界里筛选可见、不可编辑的正文。网页脚本不能覆盖这里的 DOM 方法。
// 这段固定脚本不接收网页、用户或模型传入的选择器、命令或参数。
export function visibleText(collect:boolean,onText?:(node:Node,text:string)=>void) {
  const body=document.body
  const visible=(element:Element)=>element.checkVisibility({opacityProperty:true,visibilityProperty:true})
  const protectedFields='input[type=password],input[autocomplete=one-time-code],[id*=captcha i],[class*=captcha i],'+
    '[id*=verify i],[class*=verify i],[class*=geetest i],iframe[src*=captcha i],iframe[src*=verify i],iframe[src*=login i],'+
    '[title*=滑块],[aria-label*=滑块],[alt*=滑块],[title*=验证码],[aria-label*=验证码],[alt*=验证码],'+
    ':is([class*=puzzle i],[id*=puzzle i]):is(canvas,[role=slider],:has(canvas,[role=slider],[class*=slider-handle i],[class*=slider_handle i])),'+
    'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[popover]:popover-open,'+
    '[class$="-modal"],[class$="-mask"],[class$="-backdrop"],[class$="-popup"]'
  if (!body || [...document.querySelectorAll(protectedFields)].some(visible) ||
    [...document.querySelectorAll<HTMLElement>('[class*=puzzle i],[id*=puzzle i]')].some(el=>
      visible(el) && /(?:向[左右]|往[左右]|请)滑动|slide (?:to the )?(?:right|left)/i.test(el.innerText)) ||
    /登录|登陆|身份认证|验证|授权|log[ -]?in|sign[ -]?in|verify|captcha/i.test(document.title) ||
    /验证码|扫码登录|登录验证|安全验证|身份验证|滑块|(?:拖动|拖拽|移动|按住|向[左右]滑动|滑动完成).{0,8}拼图|拼图.{0,5}(?:验证|拖[到至动拽]|移[到至动])|请完成拼图|完成验证|短信登录|密码登录|登录账号|请登录|扫码授权|授权登录|captcha|sign in to|verification code|slide to verify|drag the slider|(?:drag|slide) (?:the )?puzzle/i.test(body.innerText)) return null
  if (!collect) return []
  const values=[...document.querySelectorAll<HTMLInputElement>('input,textarea,select')].map(el=>el.value).filter(Boolean)
  const texts:string[]=[]
  const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
  while (walker.nextNode() && texts.length<1800) {
    const node=walker.currentNode
    const parent=node.parentElement
    const text=node.textContent?.replace(/\s+/g,' ').trim()
    if (!text || !parent || parent.isContentEditable ||
      parent.closest('input,textarea,select,option,script,style,noscript,template,[hidden],[contenteditable],[aria-hidden=true],[role=textbox],[role=searchbox],[role=combobox]') ||
      !visible(parent) || values.some(value=>text===value || (value.length>3 && text.includes(value)))) continue
    texts.push(text.slice(0,600))
    onText?.(node,text)
  }
  return texts
}

export const protectedPage='登录、授权、验证或弹窗仍在显示，请处理完成后重试。'
export const sensitive=/(?:api[-_ ]?key|access[-_ ]?key|token|cookie|authorization|bearer|password|secret|session[-_ ]?id|密码|口令|密钥|凭据|令牌|私钥|sk-[a-z0-9_-]{8,}|[a-z0-9+/_-]{32,}|[?#&][^\s=]+\s*=)/i

export function checkPageURL(page:WebContents) {
  const url=new URL(page.getURL())
  if (url.protocol!=='https:' ||
    /(?:^|[^a-z])(?:sso|passport|auth|oauth2?|authorize|login|log-in|sign-?in|captcha|verify|verification|challenge|mfa|otp)(?:[^a-z]|$)/i.test(url.hostname+url.pathname+url.hash.split('?')[0])) {
    throw new Error(protectedPage)
  }
}

async function checkedText(page:WebContents,collect:boolean) {
  checkPageURL(page)
  const texts:string[]|null=await page.executeJavaScriptInIsolatedWorld(1001,[{code:'('+visibleText.toString()+')('+collect+')'}])
  if (!texts) throw new Error(protectedPage)
  return texts
}

// 每次仅连接当前这一个 WebContents。MCP 双端都在主进程内，没有调试端口、独立进程或通用工具入口。
async function snapshot(page:WebContents,signal:AbortSignal) {
  const [{createConnection},{Client},{InMemoryTransport}]=await Promise.all([
    import('@playwright/mcp'),import('@modelcontextprotocol/sdk/client/index.js'),import('@modelcontextprotocol/sdk/inMemory.js'),
  ])
  signal.throwIfAborted()
  const transport=new PageTransport(page,true)
  const close=()=>transport.close()
  signal.addEventListener('abort',close,{once:true})
  try {
    const browser=await chromium.connectOverCDP(transport,{noDefaults:true,timeout:5000})
    signal.throwIfAborted()
    const context=browser.contexts()[0]
    if (!context || context.pages().length!==1) throw new Error()
    const server=await createConnection({
      webmcp:false,saveSession:false,imageResponses:'omit',codegen:'none',ignoreRoots:true,
      capabilities:['core'],console:{level:'error'},timeouts:{idle:0,action:4000},
    },async()=>context)
    const client=new Client({name:'pushcenter',version:'1.0.0'})
    const [input,output]=InMemoryTransport.createLinkedPair()
    try {
      signal.throwIfAborted()
      await server.connect(output)
      await client.connect(input,{signal})
      const reply=await client.callTool({name:'browser_snapshot',arguments:{}},undefined,{signal,timeout:5000})
      const result=Array.isArray(reply.content) && reply.content[0]
      if (reply.isError || result?.type!=='text') throw new Error()
      const body=/^### Snapshot(?: r\d+)?\n```yaml\n([\s\S]*?)\n```/m.exec(result.text)?.[1]
      if (!body) throw new Error()
      return body
    } finally {
      await Promise.allSettled([client.close(),server.close(),browser.close()])
    }
  } finally {
    signal.removeEventListener('abort',close)
    transport.close()
  }
}

export async function checkedTree(page:WebContents,signal:AbortSignal) {
  await checkedText(page,false)
  signal.throwIfAborted()
  const tree=await snapshot(page,signal)
  signal.throwIfAborted()
  return tree
}

export async function readSnapshot(page:WebContents,signal:AbortSignal) {
  const tree=await checkedTree(page,signal)
  // 原始无障碍树可含表单值、链接参数、隐藏标签和子框架。仅保留快照和当前可见正文中都有的文字。
  const visible=await checkedText(page,true)
  const text=visible.filter((line,i)=>!sensitive.test(line) && !sensitive.test(visible[i-1] ?? '') && tree.includes(line))
    .join('\n').replace(/\u00b7/g,' ').slice(0,10000)
  if (!text) throw new Error('此页暂时没有可读取的正文。')
  return text
}
