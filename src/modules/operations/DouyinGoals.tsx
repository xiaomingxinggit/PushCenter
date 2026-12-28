import { useRef, useState, type FormEvent } from 'react'
import { clean, periodRange } from '../../center/common.ts'
import { money, ratio } from '../host-performance/display.ts'
import { comparison, percent } from './display.ts'
import { divide, type DouyinReport } from './model.ts'
import { marketingRoi, parseDouyinGoal, type DouyinGoal } from './goals.ts'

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

export const goalRows=(report:DouyinReport,goal?:DouyinGoal)=>{
  const {month,yesterday,previous}=report.actual
  return (['gsv','roi'] as const).map(key=>{
    const format=key==='gsv'?money:ratio
    const actual=(totals:typeof month)=>key==='gsv' ? totals?.gsv??null : marketingRoi(totals)
    const value=actual(month)
    const target=goal?.month===report.end.slice(0,7)?goal[key]:null
    const rate=divide(value,target)
    return {key,title:key==='gsv'?'GSV':'综合营销 ROI',note:key==='gsv'?'净成交金额':'净成交 ÷（消耗 + 预估达人佣金）',target:format(target),
      actual:format(value),rate,progress:percent(rate),yesterday:format(actual(yesterday)),
      change:comparison(actual(yesterday),actual(previous))||'—'}
  })
}

export function GoalPanel({report,goal}:{report:DouyinReport;goal?:DouyinGoal}){
  const {end}=report
  const month=end.slice(0,7),monthNo=Number(month.slice(5))
  const day=Number(end.slice(8)),length=Number(periodRange(end,'month').end.slice(8))
  const elapsed=(day/length*100).toFixed(1)+'%'
  return <section className="goalSection" data-month={month} aria-label="三店合计月度目标">
    <div className="goalBox">
      <div className="goalIntro">
        <div className="gTitle"><strong>月度目标</strong><span>{goal?.month===month?'三店合计':'未设置'}</span></div>
        <div className="gScope">{goal?.month!==month?'三店合计　':''}{monthNo} 月 1 日至 {day} 日</div>
        <div className="gClock"><span>时间进度　{day} / {length} 天</span><b>{elapsed}</b></div>
        <div className="gTrack"><i style={{width:elapsed}}/></div>
      </div>
      <table aria-label="三店合计月度目标完成情况">
        <colgroup>{[16,18,21,22,23].map(width=><col key={width} style={{width:width+'%'}}/>)}</colgroup>
        <thead><tr><th scope="col">指标</th><th scope="col">{monthNo} 月目标</th>
          <th scope="col">截至昨日完成 <span>{end.slice(5).replace('-','/')}</span></th>
          <th scope="col">完成率</th><th scope="col"><div>昨日业绩 <span>较前日</span></div></th></tr></thead>
        <tbody>{goalRows(report,goal).map(row=><tr key={row.key} data-goal={row.key}>
          <th scope="row"><b>{row.title}</b><span>{row.note}</span></th>
          <td className="goalVal">{row.target}</td><td className="goalActual">{row.actual}</td>
          <td className={'goalRate'+((row.rate??0)>=1?' met':'')}><div>
            <i><u style={{width:Math.min(100,Math.max(0,(row.rate??0)*100))+'%'}}/></i><b>{row.progress}</b>
          </div></td>
          <td className="goalYesterday"><div><b>{row.yesterday}</b>
            <small data-direction={row.change[0]}>{row.change}</small></div></td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>
}
