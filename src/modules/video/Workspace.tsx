import { useRef } from 'react'
import type { WorkspaceProps } from '../../center/catalog.ts'
import { clean, intervalLabel, periods, titles, validDay } from '../../center/common.ts'
import { Icon } from '../../center/Icon.tsx'
import { timeStamp } from '../host-performance/display.ts'
import { useHostData } from '../host-performance/session.tsx'
import { useVideoReport } from './session.tsx'
import { videoSubtitle, VideoTables } from './VideoMessage.tsx'
import './video.css'

export function VideoWorkspace({date,setDate,preview,selectedTemplate,selectTemplate}:WorkspaceProps) {
  const period=selectedTemplate?.period ?? 'day'
  const file=useRef<HTMLInputElement>(null)
  const host=useHostData()
  const {data,range,batch,selected,failed,report}=useVideoReport(date,period)
  const {desktop,job,busy,loading,error}=data
  const occupied=host.running || host.syncing
  const notice=error || (busy || selected ? job?.message : '')
  return <main className="wrap ops-workspace video-workspace">
    <header className="ops-top">
      <div><h1>视频组</h1><p>{videoSubtitle}</p></div>
      <div className="ops-controls">
        <div className="segmented" role="group" aria-label="报告周期">
          {periods.map(key=><button key={key} aria-pressed={key===period}
            onClick={()=>selectTemplate('video-'+key)}>{titles[key]}</button>)}
        </div>
        <input type="date" aria-label="视频组日期" min="2000-01-01" max="2099-12-31" value={date}
          onChange={e=>{if (e.target.validity.valid && validDay(e.target.value)) setDate(e.target.value)}}/>
        {desktop ? busy
          ? <button onClick={()=>data.control()} disabled={job?.state!=='running'}>停止采集</button>
          : <button className={batch?'':'primary'} disabled={!range || loading || occupied}
              onClick={()=>data.control({date,period})}><Icon name="refresh"/>采集千川</button>
          : <>
            <button disabled={loading} onClick={()=>file.current?.click()}><Icon name="upload"/>导入素材归档</button>
            <input ref={file} type="file" accept=".json" hidden onChange={e=>{
              const input=e.target.files?.[0]
              if (input) void data.openFile(input)
              e.target.value=''
            }}/>
          </>}
        <button className="primary" disabled={report.status!=='ready'} onClick={()=>preview('video-'+period)}>
          预览{titles[period]}<Icon name="arrow"/></button>
      </div>
    </header>
    <div className="ops-meta">
      <strong>{range ? intervalLabel(range) : '请选已结束的统计日期'}</strong>
      {batch && <small>{failed?'上次归档':'采集于'} {timeStamp(batch.collectedAt)}　按千川账户分别排名</small>}
    </div>
    {batch && report.status==='empty' && <div className="ops-notice" role="status">{report.message}</div>}
    {data.unreadable.length>0 && <div className="ops-notice is-error" role="status">
      有 {data.unreadable.length} 份视频素材归档无法读取，请重新采集对应周期。
      <details><summary>查看异常归档</summary>{data.unreadable.map(name=><p key={name}>{clean(name)}</p>)}</details>
    </div>}
    {(notice || occupied) && <div className={'ops-notice'+(error || failed?' is-error':'')} role="status">
      {busy && job && <b>{job.completed} / {job.total}　</b>}
      {occupied ? '主播业绩正在使用千川，请稍后再采集。' : clean(notice || '')}
      {failed && batch && ' 当前展示上次归档，请重新采集后预览。'}
      {desktop && error && <button className="plain" onClick={data.refresh}>重新读取</button>}
    </div>}
    {batch ? <div className="video-summary"><VideoTables batch={batch}/></div> :
      <section className="ops-empty">
        <Icon name="chart"/>
        <h2>{loading?'正在读取归档':busy?'正在采集视频素材':'当前周期暂无数据'}</h2>
        <p>{!range?'最晚统计到北京时间昨天。':desktop
          ? '从一家店进入千川，在同一标签页切换账户。每个账户分别列出推商品卡和推直播间消耗前五的视频。'
          : '请导入对应周期的千川推商品卡和推直播间视频素材 JSON 归档。'}</p>
      </section>}
  </main>
}
