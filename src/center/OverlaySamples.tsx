import {useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import type {AssistantRuntime, OverlayList, OverlaySample} from './assistant.ts'
import {clean} from './common.ts'
import './overlay-samples.css'

const kinds={dialog:'弹窗',floating:'悬浮层',mask:'遮罩'}
const sources={manual:'手动浏览',live:'主播业绩',video:'千川视频',compass:'罗盘采集',pdd:'拼多多采集'}
const guards={none:'普通提示',auth:'登录验证',form:'输入表单',business:'业务操作',loading:'正在加载',unknown:'待识别'}
const analyses={pending:'分析中',ai:'AI 分析',offline:'本机规则',timeout:'AI 超时',error:'分析异常',interrupted:'已中断',limited:'请求频繁'}
const outcomes={pending:'处理中',closed:'已关闭',removed:'已移除',kept:'已保留',gone:'已消失',changed:'内容已变',blocked:'操作被拦截',failed:'处理失败',interrupted:'已中断'}

function Sample({data:s}:{data:OverlaySample}) {
  const time=new Date(s.created)
  const label=s.button===undefined?'':s.buttons[s.button]
  const summary=clean(s.text)||guards[s.guard]
  const stamp=time.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
  return <details>
    <summary>
      <span className="overlay-summary">
        <span>{kinds[s.kind]} {s.hasMask&&s.kind!=='mask'?'含遮罩 ':''}{summary}</span>
        <small>{stamp}　{sources[s.source]}　{clean(s.site)||'未知网站'}</small>
      </span>
      <span data-outcome={s.outcome}>{outcomes[s.outcome]}</span>
    </summary>
    <div>
      <time dateTime={time.toISOString()}>{time.toLocaleString('zh-CN',{hour12:false})}</time>
      <span> #{s.sampleId} {s.width} × {s.height}</span>
      <p>{clean(s.text)||(['none','unknown'].includes(s.guard)?'没有可见文字':'受保护内容仅记录类型和状态')}</p>
      {s.buttons.length>0 && <p>按钮 {s.buttons.map(clean).join(' / ')}</p>}
      <p>{analyses[s.analysis]}　{clean(s.reason).replace(/^本机规则识别为/,'')||guards[s.guard]}</p>
      <p>处理建议 {s.analysis==='pending'?'等待分析':s.action==='click'?'点击 '+clean(label||'关闭按钮'):s.action==='remove'?'移除浮层':'保留'}</p>
    </div>
  </details>
}

export function OverlaySamples({api}:{api:AssistantRuntime}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [pages,setPages]=useState<number[]>([])
  const [data,setData]=useState<OverlayList>()
  const [saving,setSaving]=useState(false)
  const [saved,setSaved]=useState('')
  const [version,refresh]=useState(0)
  const before=pages.at(-1)
  const open=pages.length>0
  useEffect(()=>{
    if (!open) return
    const element=dialog.current!
    if (!element.open) element.showModal()
    let active=true, timer:ReturnType<typeof setTimeout>
    const load=async()=>{
      try {
        const result=await api.samples(before||undefined)
        if (!active) return
        setData(result)
        // 在列表打开期间也可能收到异步弹窗，包括刚打开时还是空列表的情况。
        if (!result.error && (!before || result.samples.some(s=>s.outcome==='pending')))
          timer=setTimeout(load,result.samples.some(s=>s.outcome==='pending')?600:2000)
      } catch {
        if (active) setData({samples:[],more:false,total:0,error:'无法读取样本，请重试。'})
      }
    }
    void load()
    return ()=>{active=false;clearTimeout(timer)}
  },[api,before,open,version])
  function navigate(cursors:number[]) {
    setData(undefined)
    setSaved('')
    setPages(cursors)
    dialog.current?.querySelector('section')?.scrollTo(0,0)
  }
  async function exportSamples() {
    if (saving || !api.exportSamples) return
    setSaving(true)
    setSaved('')
    try {
      const count=await api.exportSamples()
      if (count!==null) setSaved('已导出 '+count+' 份样本')
    } catch(error) {setSaved(error instanceof Error?clean(error.message):'样本导出失败，请重试。')}
    finally {setSaving(false)}
  }
  return <>
    <button className="plain" aria-haspopup="dialog" onClick={()=>navigate([0])}>遮罩样本</button>
    {open && createPortal(<dialog ref={dialog} aria-labelledby="sample-title" className="overlay-samples" onClose={()=>setPages([])}>
      <header>
        <h2 id="sample-title">遮罩样本</h2>
        <button className="plain" onClick={()=>refresh(n=>n+1)}>刷新</button>
        <button onClick={()=>dialog.current?.close()}>关闭</button>
      </header>
      <p>每次出现先在本机归档，再由 DeepSeek 分析脱敏摘要。未设置密钥时使用本机规则。滑块验证需手动完成。</p>
      <section aria-label="本地样本">
        {data?.error && <p role="alert">{clean(data.error)}</p>}
        {!data?<p role="status">正在读取样本</p>:data.samples.length?
          data.samples.map(s=><Sample key={s.sampleId} data={s}/>):!data.error && <p>尚未检测到弹窗或遮罩</p>}
      </section>
      {saved && <p role="status">{saved}</p>}
      <footer>
        <span>{data && <>{data.total} 份样本　第 {pages.length} 页</>}</span>
        {api.exportSamples && <button disabled={saving||!data?.total} onClick={()=>void exportSamples()}>
          {saving?'正在导出':'导出样本'}
        </button>}
        <button disabled={pages.length<2} onClick={()=>navigate(pages.slice(0,-1))}>上一页</button>
        <button disabled={!data?.more} onClick={()=>navigate([...pages,data!.samples.at(-1)!.sampleId])}>下一页</button>
      </footer>
    </dialog>,document.body)}
  </>
}
