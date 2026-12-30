import { useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { clean, periodRange } from '../../center/common.ts'
import { money, ratio } from '../host-performance/display.ts'
import { comparison, percent } from './display.ts'
import { divide, type DouyinReport } from './model.ts'
import { marketingRoi, parseDouyinGoal, type DouyinGoal } from './goals.ts'
import { highlightStyle, type DouyinHighlights } from './highlights.ts'

type Settings = {
  month:string
  goals:DouyinGoal[]
  save:(goal:DouyinGoal)=>Promise<void>
  disabled:boolean
  local:boolean
}

export function GoalSettings({month,goals,save,disabled,local}:Settings) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [selected,setSelected]=useState(month)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState('')
  const current=goals.find(goal=>goal.month===selected)
  const [revision,setRevision]=useState(0)
  function open(){
    setSelected(month)
    setRevision(n=>n+1)
    setError('')
    setSaved('')
    dialog.current?.showModal()
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(saving)return
    const data=new FormData(event.currentTarget)
    try{
      const goal=parseDouyinGoal({month:selected,gsv:Number(data.get('gsv')),roi:Number(data.get('roi'))})
      setSaving(true)
      await save(goal)
      setSaved(selected+' 月目标已保存'+(local?'':'至本次预览'))
      dialog.current?.close()
    }catch(e){
      setError(e instanceof Error?clean(e.message):'保存失败，请重试。')
    }finally{setSaving(false)}
  }
  return <>
    <button type="button" disabled={disabled} onClick={open}>设置月目标</button>
    {saved && <small role="status">{saved}</small>}
    <dialog className="dy-goals" ref={dialog} aria-labelledby="dy-goals-title" onCancel={e=>{if(saving)e.preventDefault()}}>
      <form onSubmit={submit}>
        <h2 id="dy-goals-title">抖音月目标</h2>
        <p>三店合计，适用于该月截止的日报、周报和月报。</p>
        <fieldset disabled={saving}>
          <label>目标月份<input type="month" min="2000-01" max="2099-12" value={selected} required
            onChange={e=>{setSelected(e.target.value);setError('')}}/></label>
          <label>GSV 目标（元）<input key={'gsv'+selected+revision} type="number" name="gsv" required
            min="0.01" step="0.01" placeholder="输入净成交金额" defaultValue={current?.gsv}/></label>
          <label>综合营销 ROI 目标<input key={'roi'+selected+revision} type="number" name="roi" required
            min="0.01" step="0.01" placeholder="输入目标倍数" defaultValue={current?.roi}/></label>
        </fieldset>
        <p>综合营销 ROI = 三店净成交合计 ÷（投放消耗合计 + 预估达人佣金合计）。{local?'目标按月保存到本地数据库。':'当前为离线预览，目标仅在此页面生效。'}</p>
        {error && <p role="alert">{error}</p>}
        <div><button type="button" disabled={saving} onClick={()=>dialog.current?.close()}>取消</button>
          <button className="primary" disabled={saving||!selected} type="submit">{saving?'正在保存':local?'保存目标':'应用目标'}</button></div>
      </form>
    </dialog>
  </>
}

type MonthTotals=DouyinReport['actual']['month']
const actual=(key:'gsv'|'roi',totals:MonthTotals)=>key==='gsv'?totals?.gsv??null:marketingRoi(totals)

// 按报表展示的两位小数相减，避免实际值和目标看起来相同却显示偏差。
function roiDifference(totals:MonthTotals,target:number|null) {
  const value=marketingRoi(totals)
  const gap=value===null || target===null ? null :
    Math.round(Number(value.toFixed(2))*100)-Math.round(target*100)
  const progress=gap===null?'—':(gap>0?'+':gap<0?'−':'')+ratio(Math.abs(gap)/100)
  return {key:'roi',label:'ROI',actual:ratio(value),target:ratio(target),gap,progress} as const
}

// 日、周、月报只取截止日所在月的累计值。合计和各店共用以目标为中心的对称刻度。
export function monthlyProgress(report:DouyinReport,goal?:DouyinGoal){
  const target=goal?.month===report.end.slice(0,7)?goal:null
  function rows(totals:MonthTotals){
    const value=totals?.gsv??null
    const rate=divide(value,target?.gsv??null)
    return [
      {key:'gsv',label:'GSV',target:money(target?.gsv??null),actual:money(value),rate,progress:percent(rate)},
      roiDifference(totals,target?.roi??null),
    ] as const
  }
  const {month,yesterday,previous}=report.actual
  const summary=rows(month)
  const shops=report.trend.shops.map(shop=>rows(shop.month))
  const max=Math.max(100,...[summary,...shops].map(([,roi])=>Math.abs(roi.gap??0)))
  const extent=Math.ceil(max/50)*50
  const total=summary.map(row=>{
    const value=actual(row.key,yesterday)
    return {...row,note:row.key==='gsv'?'净成交金额':'综合营销ROI=净成交 ÷（消耗 + 预估达人佣金）',
      yesterday:(row.key==='gsv'?money:ratio)(value),
      change:comparison(value,actual(row.key,previous))||'—'}
  })
  return {total,shops,extent,configured:!!target}
}

export type MonthlyProgress=ReturnType<typeof monthlyProgress>

function TimeProgress({end}:{end:string}){
  const day=Number(end.slice(8)),length=Number(periodRange(end,'month').end.slice(8))
  const elapsed=day/length
  return <div data-progress="time"><span>时间进度 <small>{day} / {length} 天</small></span><b>{(elapsed*100).toFixed(1)}%</b>
    <i aria-hidden="true"><u style={{width:elapsed*100+'%'}}/></i>
  </div>
}

function RoiBar({row,extent}:{row:ReturnType<typeof roiDifference>;extent:number}){
  const {gap,progress,actual,target}=row
  const state=gap===null?'empty':gap===0?'hit':gap>0?'over':'low'
  const position=50+50*(gap??0)/extent
  const style={'--start':Math.min(50,position)+'%','--end':position+'%','--length':Math.abs(position-50)+'%'} as CSSProperties
  const ticks=gap===null?'':ratio(extent/100)
  const label=target==='—'?'未设目标':'目标 '+target
  return <div className="bench" data-progress="roi" data-state={state} role="img"
    aria-label={'月累计 ROI '+actual+'，'+label+(gap===null?'':'，差值 '+progress)}>
    <div className="delta-row"><span className="readout">ROI <strong>{actual}</strong></span>
      <span className="verdict">{progress}</span></div>
    <div className="gauge" aria-hidden="true" style={style}><span className="point"/></div>
    <div className="marks" aria-hidden="true">
      <span>{ticks&&'−'+ticks}</span><span className="goal-label">{target==='—'?'仅显示实际值':label}</span><span>{ticks&&'+'+ticks}</span>
    </div>
  </div>
}

export function ProgressBars({end,rows,extent}:{end?:string;rows:MonthlyProgress['total']|MonthlyProgress['shops'][number];extent:number}){
  return <section className="goalBars" aria-label={end?'三店合计月目标进度':'本店月累计对比三店月目标'}>
    {end&&<TimeProgress end={end}/>}
    {rows.map(row=>row.key==='roi'?<RoiBar key={row.key} row={row} extent={extent}/>:
    <div key={row.key} data-progress={row.key} className={row.rate!==null&&row.rate>=1?'met':undefined}>
      <span>{row.label}{end?' 完成率':<small>{row.actual}</small>}</span><b>{row.progress}</b>
      <i aria-hidden="true">{row.rate!==null&&<u style={{width:Math.max(0,Math.min(1,row.rate))*100+'%'}}/>}</i>
    </div>)}
  </section>
}

export function GoalPanel({report,progress,highlights}:{report:DouyinReport;progress:MonthlyProgress;highlights?:DouyinHighlights}){
  const {end}=report
  const month=end.slice(0,7),monthNo=Number(month.slice(5))
  const rows=progress.total
  return <section className="goalSection" data-month={month} aria-label="三店合计月度目标">
    <div className="goalBox">
      <div className="goalIntro">
        <div className="gTitle"><strong>月度目标</strong><span>{progress.configured?'三店合计':'未设置'}</span>
          <small>{monthNo} 月 1 日至 {Number(end.slice(8))} 日</small></div>
        <ProgressBars end={end} rows={rows} extent={progress.extent}/>
      </div>
      <table aria-label="三店合计月度目标完成情况">
        <colgroup>{[29,20,21,18,12].map(width=><col key={width} style={{width:width+'%'}}/>)}</colgroup>
        <thead><tr><th scope="col">指标</th><th scope="col">{monthNo} 月目标</th>
          <th scope="col">本月累计 <span>截至 {end.slice(5).replace('-','/')}</span></th>
          <th scope="col">当日业绩</th><th scope="col">较前日</th></tr></thead>
        <tbody>{rows.map(row=>{
          const key=row.key==='gsv'?'gsv':'marketingRoi'
          const {month,yesterday,previous}=report.actual
          return <tr key={row.key} data-goal={row.key}>
          <th scope="row"><b>{row.label}</b><span>{row.note}</span></th>
          <td className="goalVal">{row.target}</td>
          <td className="goalActual" style={highlightStyle(highlights,key,actual(row.key,month))}>{row.actual}</td>
          <td className="goalYesterday" style={highlightStyle(highlights,key,actual(row.key,yesterday),actual(row.key,previous))}><b>{row.yesterday}</b></td>
          <td className="goalDelta"><small data-direction={row.change[0]}>{row.change}</small></td>
        </tr>})}</tbody>
      </table>
    </div>
  </section>
}
