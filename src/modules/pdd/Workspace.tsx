import { useMemo, useRef, useState } from 'react'
import type { WorkspaceProps } from '../../center/catalog.ts'
import { addDays, clean, intervalLabel, periodRange, periods, titles, todayShanghai, validDay } from '../../center/common.ts'
import { Icon } from '../../center/Icon.tsx'
import { timeStamp } from '../host-performance/display.ts'
import { usePddReport } from './session.tsx'
import { shopReports } from './daily.ts'
import { PddTables } from './PddMessage.tsx'
import './pdd.css'
import './workspace.css'

const quickLabels={day:'昨天',week:'上周',month:'上月'}
const stepLabels={day:'天',week:'周',month:'月'}

export function PddWorkspace({date,setDate,preview,selectedTemplate,selectTemplate}:WorkspaceProps) {
  const period=selectedTemplate?.period ?? 'day'
  const file=useRef<HTMLInputElement>(null)
  const [opening,setOpening]=useState(false)
  const [openError,setOpenError]=useState('')
  const {data,range,batch,previous:previousBatch,selected,failed,report}=usePddReport(date,period)
  const reports=useMemo(()=>batch?shopReports(batch,previousBatch):[],[batch,previousBatch])
  const {desktop,job,busy,loading,error}=data
  const today=todayShanghai()
  const latest=addDays(periodRange(today,period).start,-1)
  const previous=range && addDays(range.start,-1)
  const next=range && periodRange(addDays(range.end,1),period).end
  const browserJob=job?.id && !job.range
  const isError=!!(openError || error || failed || (browserJob && job?.state==='failed'))
  const notice=openError || error || (opening ? '正在打开拼多多商家后台' :
    busy || selected || browserJob ? job?.message : '')

  async function openShop() {
    const api=window.desktopRuntime?.modules.pdd
    if (!api || busy || opening || loading) return
    setOpenError('')
    setOpening(true)
    try {
      const browser=window.desktopRuntime?.browser
      if (browser) {
        const {pddShops}=await browser.state()
        await browser.command({type:'open',site:'pdd',shop:pddShops?.[0]??''})
        window.location.hash='#/browser'
      } else if (api.open) {
        await api.open()
        data.refresh()
      }
    } catch {
      setOpenError('无法打开拼多多商家后台，请检查本机店铺配置或稍后重试。')
    } finally { setOpening(false) }
  }

  async function openArchive(input:File) {
    setOpenError('')
    const imported=await data.openFile(input)
    if (!imported) return
    const cycle=periods.find(key=>{
      const span=periodRange(imported.end,key)
      return span.start===imported.start && span.end===imported.end
    })
    if (cycle) {
      setDate(imported.end)
      selectTemplate('pdd-'+cycle)
    }
  }

  return <main className="wrap pdd-workspace">
    <header className="pdd-toolbar">
      <div className="pdd-title"><h1>拼多多</h1><span>经营总览</span></div>
      <div className="pdd-actions">
        {desktop && <button disabled={busy || loading || opening} onClick={openShop}><Icon name="globe"/>打开商家后台</button>}
        <button className={!desktop && !batch?'primary':''} disabled={busy || loading || opening}
          onClick={()=>file.current?.click()}><Icon name="upload"/>导入归档</button>
        <input ref={file} type="file" accept=".json" hidden onChange={e=>{
          const input=e.target.files?.[0]
          if (input) void openArchive(input)
          e.target.value=''
        }}/>
        {desktop && <button className={'pdd-collect'+(busy?' is-busy':batch?'':' primary')}
          disabled={busy ? job?.state!=='running' : !range || loading || opening}
          onClick={()=>{setOpenError('');void data.control(busy ? undefined : {date,period})}}>
          {busy ? browserJob ? '关闭后台' : '停止采集' : <><Icon name="refresh"/>采集数据</>}
        </button>}
        <button className={batch?'primary':''} disabled={report.status!=='ready'} onClick={()=>preview('pdd-'+period)}>
          预览{titles[period]}<Icon name="arrow"/></button>
      </div>
    </header>
    <div className="pdd-filters">
      <div className="segmented" role="group" aria-label="报告周期">
        {periods.map(key=><button key={key} aria-pressed={key===period}
          onClick={()=>selectTemplate('pdd-'+key)}>{titles[key]}</button>)}
      </div>
      <div className="date-step">
        <button className="square plain" aria-label={'上一'+stepLabels[period]} disabled={!previous || previous<'2000-01-01'}
          onClick={()=>previous && setDate(previous)}><Icon name="left"/></button>
        <input type="date" aria-label="拼多多日期" min="2000-01-01" max="2099-12-31" value={date}
          onChange={e=>{if (e.target.validity.valid && validDay(e.target.value)) setDate(e.target.value)}}/>
        <button className="square plain" aria-label={'下一'+stepLabels[period]} disabled={!next || next>latest}
          onClick={()=>next && setDate(next)}><Icon name="right"/></button>
      </div>
      <button className="plain pdd-latest" onClick={()=>setDate(latest)}>{quickLabels[period]}</button>
      {range && period!=='day' && <span className="pdd-interval">{intervalLabel(range)}</span>}
      {batch && <span className="pdd-stamp"><Icon name="clock"/>{failed?'上次归档':'采集于'} {timeStamp(batch.collectedAt)}</span>}
    </div>
    {data.unreadable.length>0 && <div className="ops-notice is-error" role="status">
      有 {data.unreadable.length} 份拼多多归档无法读取，请重新采集或导入。
      <details><summary>查看异常归档</summary>{data.unreadable.map(name=><p key={name}>{clean(name)}</p>)}</details>
    </div>}
    {notice && <div className={'ops-notice'+(isError?' is-error':'')} role="status">
      {busy && job?.range && job.total>0 && <progress aria-label="已采集店铺" value={job.completed} max={job.total}/>}
      {busy && job?.range && !selected && intervalLabel(job.range)+'　'}
      {busy && job?.range && job.total>0 && <b>{job.completed} / {job.total}　</b>}
      {clean(notice)}
      {failed && batch && ' 当前展示上次归档，请重新采集或导入后预览。'}
      {desktop && error && <button className="plain" onClick={data.refresh}>重新读取</button>}
    </div>}
    {batch ? <div className="pdd-summary"><PddTables batch={batch} reports={reports} workspace/></div> :
      <section className="pdd-empty" role="status">
        <Icon name={isError?'info':loading || busy?'clock':'chart'}/>
        <h2>{loading?'正在读取归档':busy?(browserJob?'商家后台已打开':'正在采集经营数据'):
          !range?'请选择已结束的日期':isError?'暂时无法显示数据':'当前周期暂无数据'}</h2>
        <p>{loading?null:!range?'按北京时间统计，可选择昨天或更早的日期。':
          busy?(browserJob?'登录后关闭商家窗口，返回这里采集数据。':'经营数据核对完成后会自动显示。'):
          !desktop?'请导入包含交易和售后指标的拼多多 JSON 归档。':
          '已登录店铺可直接采集数据。首次使用请先打开商家后台登录。'}</p>
        {!busy && !loading && range && period!=='day' && <small>交易按{period==='week'?'周':'月'}统计，售后取 {range.end} 的期末快照。</small>}
      </section>}
  </main>
}
