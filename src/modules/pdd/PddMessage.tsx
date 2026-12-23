import { reportTitles } from '../../center/attachments.ts'
import type { Draft } from '../../center/catalog.ts'
import { clean, intervalLabel, titles, type Period, type Range } from '../../center/common.ts'
import { Icon } from '../../center/Icon.tsx'
import { renderDocument } from '../../center/html.tsx'
import { timeStamp } from '../host-performance/display.ts'
import { EditionHeader } from '../operations/ShopMessage.tsx'
import hostCss from '../host-performance/daily.css?raw'
import editionCss from '../operations/shop.css?raw'
import { dailyMetrics } from './daily.ts'
import type { PddBatch, PddMetric } from './model.ts'
import css from './pdd.css?raw'

const formula='退款率 = 退款金额 ÷ 成交金额'
const groups=[['trade','交易数据'],['afterSale','售后数据']] as const
type Group=typeof groups[number][0]
const highlights={
  trade:['成交金额','成交订单数','成交买家数','成交转化率'],
  afterSale:['成功退款订单数','成功退款金额'],
}

function snapshot(range:Range) {
  return (range.start===range.end?'':'期末快照  ')+'截至 '+range.end
}

function note(key:Group,change:string) {
  return key==='afterSale' && /^(免罚|领先)/.test(clean(change))
}

function Change({value}:{value:string}) {
  const text=clean(value)
  const direction=/^(↑|\+\s*\d|上升)/.test(text)?'up':/^(↓|[-−]\s*\d|下降)/.test(text)?'down':undefined
  return <span data-direction={direction}>{text}</span>
}

function DailySummary({rows}:{rows:PddMetric[]}) {
  return <div className="pdd-daily">
    <dl>
      {rows.map(({label,value,change})=><div key={label} data-metric={label}>
        <dt>{label}{(label.endsWith('金额') || label==='客单价') && '（元）'}</dt>
        <dd><strong>{value}</strong>{change && <Change value={change}/>}</dd>
      </div>)}
    </dl>
    <div className="pdd-basis">
      <span>{formula}</span>
      {rows.some(row=>row.change) && <span>变化与前一日对比</span>}
    </div>
  </div>
}

function MetricGroup({group,title,rows,store,range,workspace}:{
  group:Group;title:string;rows:PddMetric[];store:string;range:Range;workspace:boolean
}) {
  const trade=group==='trade'
  // 旧归档可自定义指标，只提升已知的完整组合，其余按原序保留。
  const keys=highlights[group]
  const feature=workspace && range.start!==range.end && rows.length>keys.length && keys.every(label=>rows.some(row=>row.label===label))
  const featured=feature?rows.filter(row=>keys.includes(row.label)):[]
  const detail=feature?rows.filter(row=>!keys.includes(row.label)):rows
  const changes=detail.some(row=>row.change && !note(group,row.change))
  return <section className="pdd-group" data-section={group}>
    <div className="pdd-group-heading">
      <h3>{workspace && <Icon name={trade?'chart':'clock'}/>}{title}</h3>
      <span>{trade?intervalLabel(range):snapshot(range)}</span>
    </div>
    {feature && <dl className="pdd-key-metrics">
      {featured.map(({label,value,change})=><div key={label}>
        <dt>{clean(label)}{label.endsWith('金额') && '（元）'}</dt>
        <dd><strong>{clean(value)}</strong>{change && <Change value={change}/>}</dd>
      </div>)}
    </dl>}
    <table data-group={group} aria-label={clean(store)+' '+title}>
      <colgroup><col/><col/>{changes && <col className="pdd-delta"/>}</colgroup>
      <thead><tr><th scope="col">指标</th><th scope="col">{trade?'本期':'数值'}</th>
        {changes && <th scope="col">变化</th>}</tr></thead>
      <tbody>{detail.map(({label,value,change})=>{
        const remark=change && note(group,change)
        return <tr key={label}>
          <th scope="row">{clean(label)}</th>
          <td>{remark && <small className="pdd-note">{clean(change)}</small>}{clean(value)}</td>
          {changes && <td className="pdd-change">{change && !remark ? <Change value={change}/> : '—'}</td>}
        </tr>
      })}</tbody>
    </table>
  </section>
}

export function PddTables({batch,previous,workspace=false}:{batch:PddBatch;previous?:PddBatch;workspace?:boolean}) {
  return batch.shops.map((store,index)=>{
    const daily=dailyMetrics(batch,store,previous)
    return <section className="pdd-shop" key={store.shop}
      id={workspace?'pdd-store-'+index:undefined} tabIndex={workspace && batch.shops.length>1?-1:undefined}>
      <div className="pdd-shop-head">
        <h2>{workspace && <Icon name="shop"/>}{clean(store.shop)}</h2>
        {workspace && batch.shops.length>1 && <select aria-label="跳转店铺" value={index} onChange={e=>{
          const target=document.getElementById('pdd-store-'+e.target.value)
          target?.focus({preventScroll:true})
          target?.scrollIntoView({block:'start'})
        }}>
          {batch.shops.map((s,i)=><option key={s.shop} value={i}>{i+1} / {batch.shops.length}  {i===index?'跳转店铺':clean(s.shop)}</option>)}
        </select>}
      </div>
      {daily && <DailySummary rows={daily}/>}
      {(!daily || workspace) && <div className="pdd-groups">
        {groups.map(([key,title])=><MetricGroup key={key} group={key} title={title} rows={store[key]}
          store={store.shop} range={batch} workspace={workspace}/>)}
      </div>}
    </section>
  })
}

export function pddDocument(batch:PddBatch,period:Period,previous?:PddBatch):Extract<Draft,{status:'ready'}> {
  const title=reportTitles.pdd+titles[period]
  const span=intervalLabel(batch)
  const html=renderDocument(title+' '+span,[hostCss,editionCss,css].join('\n'),
    <main className="pc-edition">
      <EditionHeader title={title} report={batch} day={period==='day'}/>
      <article id="pdd-page" data-source={batch.source} data-shops={batch.shops.length} className="pc-report">
        <PddTables batch={batch} previous={previous}/>
        <footer className="pc-footer">
          <div><span>PushCenter</span><span>拼多多 经营总览</span><span>采集于 {timeStamp(batch.collectedAt)}</span></div>
        </footer>
      </article>
    </main>)
  const blocks=batch.shops.map(store=>{
    const title='【'+clean(store.shop)+'】'
    const daily=dailyMetrics(batch,store,previous)
    if (daily) return [title,...daily.map(({label,value,change})=>
      label+' '+value+(change?'  较前日 '+change:'')),formula].join('\n')
    return [title,...groups.map(([key,name])=>[key==='trade'?name:name+'  '+snapshot(batch),...store[key].map(({label,value,change})=>
      clean(label)+' '+clean(value)+(change ? (note(key,change)?'  说明 ':'  变化 ')+clean(change) : ''))].join('\n'))].join('\n\n')
  })
  const text=[title+'  '+span,...blocks].join('\n\n')
  return {status:'ready',html,text,filename:title+'_'+batch.start+'.html',images:[{kind:'pdd',html}],
    message:span+'，共 '+batch.shops.length+' 家店铺的交易与售后数据。'}
}
