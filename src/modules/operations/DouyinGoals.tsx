import { useRef, useState, type FormEvent } from 'react'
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

// 各周期只取截止日所在月的累计值。缺档时保留空值，不用本期业绩替代。
export function monthlyProgress(report:DouyinReport,goal?:DouyinGoal,shop?:DouyinReport['trend']['shops'][number]){
  const totals=(shop??report.actual).month
  const month=report.end.slice(0,7)
  return (['gsv','roi'] as const).map(key=>{
    const format=key==='gsv'?money:ratio
    const value=actual(key,totals)
    const target=goal?.month===month?goal[key]:null
    const rate=divide(value,target)
    return {key,label:key.toUpperCase(),target:format(target),actual:format(value),rate,progress:percent(rate)}
  })
}

export function goalRows(report:DouyinReport,goal?:DouyinGoal){
  const {yesterday,previous}=report.actual
  return monthlyProgress(report,goal).map(row=>{
    const value=actual(row.key,yesterday)
    return {...row,note:row.key==='gsv'?'净成交金额':'综合营销ROI=净成交 ÷（消耗 + 预估达人佣金）',
      yesterday:(row.key==='gsv'?money:ratio)(value),
      change:comparison(value,actual(row.key,previous))||'—'}
  })
}

function TimeProgress({end}:{end:string}){
  const day=Number(end.slice(8)),length=Number(periodRange(end,'month').end.slice(8))
  const elapsed=day/length
  return <div data-progress="time"><span>时间进度 <small>{day} / {length} 天</small></span><b>{(elapsed*100).toFixed(1)}%</b>
    <i aria-hidden="true"><u style={{width:elapsed*100+'%'}}/></i>
  </div>
}

export function ProgressBars({end,rows}:{end?:string;rows:ReturnType<typeof monthlyProgress>}){
  return <section className="goalBars" aria-label={end?'三店合计月目标进度':'本店月累计对比三店月目标'}>
    {end&&<TimeProgress end={end}/>}
    {rows.map(({key,label,actual,rate,progress})=><div key={key} data-progress={key} className={rate!==null&&rate>=1?'met':undefined}>
      <span>{label}{end?' 完成率':<small>{actual}</small>}</span><b>{progress}</b>
      <i aria-hidden="true">{rate!==null&&<u style={{width:Math.max(0,Math.min(1,rate))*100+'%'}}/>}</i>
    </div>)}
  </section>
}

export function GoalPanel({report,goal,highlights}:{report:DouyinReport;goal?:DouyinGoal;highlights?:DouyinHighlights}){
  const {end}=report
  const month=end.slice(0,7),monthNo=Number(month.slice(5))
  const rows=goalRows(report,goal)
  return <section className="goalSection" data-month={month} aria-label="三店合计月度目标">
    <div className="goalBox">
      <div className="goalIntro">
        <div className="gTitle"><strong>月度目标</strong><span>{goal?.month===month?'三店合计':'未设置'}</span>
          <small>{monthNo} 月 1 日至 {Number(end.slice(8))} 日</small></div>
        <ProgressBars end={end} rows={rows}/>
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
