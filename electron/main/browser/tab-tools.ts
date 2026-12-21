import {setTimeout as delay} from 'node:timers/promises'
import type {AgentContext, AgentTool} from './agent-types.ts'
import type {ShopBrowser} from './shops.ts'
import type {ShopSite} from '../../../src/center/browser.ts'
import {publicUrl} from './navigation.ts'
import {sensitive} from './mcp.ts'
import {onPage} from './page-tools.ts'

const identity={id:{type:'integer',minimum:1},revision:{type:'integer',minimum:0}} as const
const changed='标签不存在、已切换或已导航，请重新读取标签列表。'

// 只读浏览器提供的时序和状态，不回传请求正文、完整地址、请求头或响应。
function network() {
  return performance.getEntriesByType('resource').filter(item=>{
    const r=item as PerformanceResourceTiming
    return ['fetch','xmlhttprequest'].includes(r.initiatorType) && URL.parse(r.name)?.origin===location.origin
  }).slice(-40).map(item=>{
    const r=item as PerformanceResourceTiming
    return {type:r.initiatorType,status:r.responseStatus||null,milliseconds:Math.round(r.duration)}
  })
}

export function createTabTools(browser:ShopBrowser):AgentTool[] {
  const created=new Set<number>()
  const list=()=>{
    const {active,tabs}=browser.state()
    return {active,shops:browser.shopNames(),tabs:tabs.filter(t=>t.source==='manual')
      .map(({id,revision,shop,host,loading,error,back,forward,waiting})=>({id,revision,shop,host,loading,error,back,forward,waiting}))}
  }
  const locate=(id:number,revision:number,select=false)=>{
    const view=list()
    const tab=view.tabs.find(t=>t.id===id&&t.revision===revision)
    if (!tab || (!select && id!==view.active)) throw new Error(changed)
    if (!select) browser.assertAvailable(id)
    return tab
  }
  const settle=async(id:number|undefined,ctx:AgentContext)=>{
    for (let i=0;i<40;i++) {
      await delay(100,undefined,{signal:ctx.signal})
      const view=list()
      if (view.active!==id || !view.tabs.find(t=>t.id===id)?.loading) return view
    }
    return list()
  }
  return [
    {name:'list_tabs',description:'读取手动标签和已配置的店铺。返回 active、shops、tabs。页面操作要提供最新 id 和 revision。',
      properties:{},required:[],run:async()=>list()},
    {name:'open_shop',description:'打开已配置店铺。用抖店 shop 或罗盘 compass 入口，使用该店铺的独立会话。',
      properties:{shop:{type:'string',minLength:1,maxLength:100},site:{type:'string',enum:['shop','compass']}},
      required:['shop','site'],run:async({shop,site},ctx)=>{
        if (!browser.shopNames().includes(shop as string)) throw new Error('请核对已配置的店铺名称。')
        await ctx.checkpoint()
        browser.assertAvailable(browser.state().active)
        return settle(browser.command({type:'open',shop:shop as string,site:site as ShopSite}).active,ctx)
      }},
    {name:'open_page',description:'新建独立浏览标签。只允许公开的 HTTPS 网址，不得拼入网页数据、查询参数或凭据。模型建议的网址需用户确认。',
      properties:{url:{type:'string',minLength:1,maxLength:1800}},required:['url'],run:async(args,ctx)=>{
        const url=publicUrl(args.url,true)
        if (!url || url.search || url.hash || sensitive.test(url.href) || /%0[ad]|%[23][6f]|%5c/i.test(url.href))
          throw new Error('只能访问无参数的公网 HTTPS 网址。')
        const supplied=ctx.message.split(/[\s，。、“”"'<>（）()【】]+/).some(s=>publicUrl(s,true)?.href===url.href)
        if (!supplied) await ctx.confirm('打开以下网址',url.href)
        await ctx.checkpoint()
        browser.assertAvailable(browser.state().active)
        const {active}=browser.command({type:'navigate',url:url.href})
        if (active) created.add(active)
        return settle(active,ctx)
      }},
    {name:'tab_action',description:'切换、后退、前进、刷新或关闭手动标签。除切换外仅限当前手动页。',
      properties:{...identity,action:{type:'string',enum:['select','back','forward','reload','close']}},
      required:['id','revision','action'],run:async(args,ctx)=>{
        const {action,id,revision}=args as {action:'select'|'back'|'forward'|'reload'|'close';id:number;revision:number}
        const tab=locate(id,revision,action==='select')
        if ((action==='back'&&!tab.back)||(action==='forward'&&!tab.forward)) return {error:'此页无法前进或后退。'}
        if (!created.has(id) && action!=='select')
          await ctx.confirm(({back:'后退',forward:'前进',reload:'刷新',close:'关闭'})[action]+'当前页面',
            tab.host+' 未保存的内容可能丢失。')
        await ctx.checkpoint()
        locate(id,revision,action==='select')
        return settle(browser.command({type:action,id}).active,ctx)
      }},
    {name:'network_summary',description:'检查当前手动页最近 40 次同源数据请求的状态码和耗时。无法查看请求或响应内容。',
      properties:identity,required:['id','revision'],run:async({id,revision},ctx)=>{
        const page=browser.assistantPage(id as number,revision as number)
        const result=await onPage(page,ctx,()=>page.executeJavaScriptInIsolatedWorld(1051,[{code:'('+network.toString()+')()'}]))
        await ctx.checkpoint()
        if (browser.assistantPage(id as number,revision as number)!==page) throw new Error(changed)
        return {requests:result}
      }},
  ]
}
