import { type CSSProperties } from 'react'
import { douyinWidth, reportTitles } from '../../center/attachments.ts'
import type { Draft } from '../../center/catalog.ts'
import { addDays, calendarDays, clean, periodRange, titles, type Period, type Range } from '../../center/common.ts'
import { BrandMark, renderDocument } from '../../center/html.tsx'
import { money, ratio, shortStore, timeStamp } from '../host-performance/display.ts'
import { comparison, span } from './display.ts'
import { tradeScopes, tradeSource, type DouyinMetrics, type DouyinReport } from './model.ts'
import { GoalPanel, monthlyProgress, ProgressBars, type MonthlyProgress } from './DouyinGoals.tsx'
import type { DouyinGoal } from './goals.ts'
import { highlightStyle, type DouyinHighlights } from './highlights.ts'
import css from './douyin.css?raw'

export type MonthLayout='month'|'split'
type Props={report:DouyinReport;period:Period;goal?:DouyinGoal;monthLayout?:MonthLayout;highlights?:DouyinHighlights}
type Shop=DouyinReport['trend']['shops'][number]
type Part=DouyinReport['parts'][number]
const tones=['#235bdd','#007d76','#8053bf']
const theme=(index:number)=>({'--t':tones[index]} as CSSProperties)
const name=(shop:Shop)=>clean(shortStore(shop.shop))
const md=(date:string)=>date.slice(5).replace('-','/')
const weekday=(date:string)=>'周'+'日一二三四五六'[new Date(date).getUTCDay()]
const dates=({start,end}:Range)=>md(start)+(start===end?'':' – '+md(end))
const labels={day:'当日',week:'本周',month:'本月'}
const amountsInYuan=[
  ['gmv','成交金额',money],['gsv','净成交',money],['ad','消耗',money],
] as const
const ratios=[['roi','成交 ROI',ratio],['netRoi','净成交 ROI',ratio]] as const
const metrics=[...amountsInYuan,...ratios] as const
const shopMetrics=[...amountsInYuan,['estimatedCommission','预估达人佣金',money],...ratios] as const
const groups=['全店','自营','合作']
const carriers=[
  ['直播',['allLive','live','partnerLive']],
  ['商品卡',['allCard','card','partnerCard']],
  ['短视频',['allVideo','video','partnerVideo']],
] as const
const note='消耗取店铺绑定投放消耗，预估达人佣金取罗盘首页收支概况。成交 ROI = 成交金额 ÷ 消耗，净成交 ROI = 净成交 ÷ 消耗。'
const change=(value:number|null,prev?:number|null)=>comparison(value,prev??null)||'—'
const previousWeekTitle=(report:DouyinReport)=>periodRange(report.end,'week').end===report.end?'上周汇总':'上周同期'
function versus({period,report}:Props) {
  if(period==='day')return '较前日'
  const full=periodRange(report.end,period).end===report.end
  return (period==='week'?'较上周':'较上月')+(full?'':'同期')
}

function Delta({value,base,label}:{value:number|null;base?:number|null;label:string}){
  const text=change(value,base)
  return <small className="dod" data-direction={text[0]} aria-label={label+' '+text}>{text}</small>
}

function PairHeading({title,label}:{title:string;label:string}){
  return <div className="col-pair"><span>{title}</span><small>{label}</small></div>
}

// 数值在各列的固定宽度内按小数点对齐，缺失值保持居中。
function amount(text:string){
  return text==='—'?text:<span className="amount">{text}</span>
}

// 走势图只使用本月原值，缺少归档的日期留出空档。图片内只插入数值和固定配色。
function Spark({shop,index}:{shop:Shop;index:number}){
  const days=shop.monthDays
  const values=days.flatMap(d=>d.gmv===null?[]:[d.gmv])
  const min=Math.min(...values),max=Math.max(...values)
  const lines:string[][]=[]
  let line:string[]=[]
  for(const [i,d] of days.entries()){
    if(d.gmv===null){line=[];continue}
    if(!line.length)lines.push(line)
    const x=days.length===1?120:4+232*i/(days.length-1)
    const y=max===min?32:52-(d.gmv-min)*40/(max-min)
    line.push(x.toFixed(2)+','+y.toFixed(2))
  }
  const color=tones[index]
  const paths=lines.map(points=>{
    const [x,y]=points[points.length-1].split(',')
    return '<path d="M'+points.join(' L')+' L'+x+',63 L'+points[0].split(',')[0]+',63Z" fill="url(#fade)"/>'+
      '<polyline points="'+points.join(' ')+'" fill="none" stroke="'+color+'" stroke-width="2.1" stroke-linejoin="round"/>'+
      '<circle cx="'+x+'" cy="'+y+'" r="3.6" fill="'+color+'" stroke="white" stroke-width="1.5"/>'
  }).join('')
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 65" preserveAspectRatio="none">'+
    '<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop stop-color="'+color+'" stop-opacity=".2"/>'+
    '<stop offset="1" stop-color="'+color+'" stop-opacity=".01"/></linearGradient></defs>'+paths+'</svg>'
  return <div className="spark">{values.length?<img loading="eager" alt="本月每日成交走势" src={'data:image/svg+xml,'+encodeURIComponent(svg)}/>:<span>—</span>}
    <div><span>{md(days[0].date)}</span><span>{days.length>1?md(days[days.length-1].date):''}</span></div></div>
}

function Overview(props:Props & {progress:MonthlyProgress}){
  const {report,period,progress}=props
  const label=versus(props)
  return <>
    <div className="strip"><h2>三店概览</h2><span>
      <b className="dayKey">{label}　{dates(report)} 对比 {dates(report.comparison.range)}</b>
      各店月累计对比三店月目标，折线显示本月每日成交走势
    </span></div>
    <div className="overview">{report.trend.shops.map((shop,i)=>{
      const t=shop.total,prev=report.comparison.shops?.[i]
      const tone=(key:keyof DouyinMetrics)=>highlightStyle(props.highlights,key,t[key],prev?.[key])
      const delta=(key:keyof DouyinMetrics)=><Delta label={label} value={t[key]} base={prev?.[key]}/>
      return <div className="high" data-trend-shop={name(shop)} key={shop.shop} style={theme(i)}>
        <div className="shopHead"><i className="dot"/>{name(shop)}<span>{labels[period]}成交</span></div>
        <div className="heroLine"><div className="large">
          <div className="headline" style={tone('gmv')}><strong>{money(t.gmv)}</strong>{delta('gmv')}</div>
          <div className="net" style={tone('gsv')}><span>净成交</span>{money(t.gsv)}{delta('gsv')}</div>
        </div><Spark shop={shop} index={i}/></div>
        <div className="lower">{metrics.slice(2).map(([key,title,format])=><div key={key}>
          <span>{title}</span><div style={tone(key)}><b>{format(t[key])}</b>{delta(key)}</div>
        </div>)}</div>
        <ProgressBars rows={progress.shops[i]} extent={progress.extent}/>
      </div>
    })}</div>
  </>
}

function MonthCell({shop,metric,highlights}:{shop:Shop;metric:typeof shopMetrics[number];highlights?:DouyinHighlights}){
  const [key,,format]=metric
  const value=shop.month?.[key]??null
  const text=change(value,shop.previous?.[key])
  return <td data-column="month" data-value={key} className="mtd" style={highlightStyle(highlights,key,value,shop.previous?.[key])}><div className="pair">
    {amount(format(value))}<em data-direction={text[0]} aria-label={'较上月同期 '+text}>{text}</em>
  </div></td>
}

function DayTable({report,highlights}:Props){
  return <div className="dayGrid">{report.trend.shops.map((shop,i)=>
    <table className="single" style={theme(i)} key={shop.shop}>
      <thead><tr><th>{name(shop)}</th><th><PairHeading title="本月累计" label="较上月同期"/></th>
        <th>{md(report.end)} {weekday(report.end)}</th><th>较 {md(report.comparison.range.end)}</th></tr></thead>
      <tbody data-store={name(shop)}>{shopMetrics.map(metric=>{
        const [key,title,format]=metric
        const style=highlightStyle(highlights,key,shop.total[key],report.comparison.shops?.[i][key])
        return <tr className={'metric-'+key} key={key}><th scope="row">{title}</th>
          <MonthCell shop={shop} metric={metric} highlights={highlights}/>
          <td data-column={report.end} data-value={key} style={style}>{amount(format(shop.total[key]))}</td>
          <td style={style}><Delta value={shop.total[key]} base={report.comparison.shops?.[i][key]} label="较前日"/></td>
        </tr>
      })}</tbody>
    </table>)}</div>
}

function Matrix({part,final=false,...props}:Props & {part?:Part;final?:boolean}){
  const {report,period}=props
  const days=calendarDays(part??report)
  const wide=period==='month'&&!part
  const span=wide?2:1
  const label=versus(props)
  const dateClass=(date:string)=>(weekday(date)==='周一'?'mon':'')+
    (['周六','周日'].includes(weekday(date))?' weekend':'')
  const first=<><th rowSpan={span} className="shop">店铺</th><th rowSpan={span} className="metric">经营指标</th>
    <th rowSpan={span} className="mtd"><PairHeading title="本月累计" label="较上月同期"/></th></>
  const last=<>
    {period==='week'&&<th className="previousWeek">{previousWeekTitle(report)}<small>{dates(report.comparison.range)}</small></th>}
    <th rowSpan={span} className="endcol"><PairHeading title={part?'本段小计':labels[period]+'汇总'} label={part?'较上周同期':label}/></th>
    {final&&<th className="grand"><PairHeading title="本月汇总" label={label}/></th>}</>
  return <>
    {part&&<div className="sliceHead"><span>第 {report.parts.indexOf(part)+1} 段</span>{dates(part)}
      <small>{days.length} 天　对比 {dates({start:addDays(part.start,-7),end:addDays(part.end,-7)})}
        {!part.previous&&'　归档不全，变化显示 —'}</small></div>}
    <div className="scroll" tabIndex={0} role="region" aria-label={dates(part??report)+' 全店逐日明细'}>
      <table className={'matrix'+(wide?' wide':'')+(final?' both':'')}>
        <colgroup><col className="cshop"/><col className="cmetric"/><col className="cmtd"/>
          {days.map(d=><col className="cdate" key={d}/>)}{period==='week'&&<col className="cprevious"/>}
          <col className="cend"/>{final&&<col className="cend"/>}</colgroup>
        <thead>{wide&&<tr>{first}{report.parts.map((p,i)=>
          <th key={p.start} colSpan={calendarDays(p).length} className={'weekCap group'+(i%2)}>{dates(p)}</th>)}{last}</tr>}
          <tr>{!wide&&first}{days.map(d=><th key={d} className={'date '+dateClass(d)}>{md(d)}<small>{weekday(d)}</small></th>)}{!wide&&last}</tr>
        </thead>
        {report.trend.shops.map((shop,i)=>{
          const firstDay=part?shop.days.findIndex(d=>d.date===part.start):0
          const rows=shop.days.slice(firstDay,firstDay+days.length)
          return <tbody data-store={name(shop)} key={shop.shop} style={theme(i)}>{shopMetrics.map((metric,j)=>{
            const [key,title,format]=metric
            function totalCell(subtotal?:Part){
              const current=subtotal?subtotal.shops[i]:shop.total
              const previous=(subtotal?subtotal.previous:report.comparison.shops)?.[i]
              return <td data-column={subtotal?'part':'total'} data-value={key} className={!subtotal&&final?'grand':'endcol'}
                style={highlightStyle(props.highlights,key,current[key],previous?.[key])}>
                <div className="pair">{amount(format(current[key]))}
                  <Delta label={subtotal?'较上周同期':label} value={current[key]} base={previous?.[key]}/></div>
              </td>
            }
            return <tr key={key} className={'metric-'+key}>
              {!j&&<th scope="rowgroup" className="shop" rowSpan={shopMetrics.length}><div><BrandMark className="shop-logo"/>{name(shop)}</div></th>}
              <th className="metric" scope="row">{title}</th><MonthCell metric={metric} shop={shop} highlights={props.highlights}/>
              {rows.map((d,k)=><td data-column={d.date} data-value={key} key={d.date} className={'value '+dateClass(d.date)}
                style={highlightStyle(props.highlights,key,d[key],shop.days[firstDay+k-1]?.[key])}>
                {amount(format(d[key]))}
              </td>)}
              {period==='week'&&<td data-column="previous" data-value={key} className="previousWeek"
                style={highlightStyle(props.highlights,key,report.comparison.shops?.[i][key]??null)}>
                {amount(format(report.comparison.shops?.[i][key]??null))}
              </td>}
              {totalCell(part)}{final&&totalCell()}
            </tr>
          })}</tbody>
        })}
      </table>
    </div>
  </>
}

function Channels(props:Props){
  const {report}=props
  const label=versus(props)
  return <div className="channels">{report.trend.shops.map((shop,i)=>
    <table className="channel" data-channel-shop={name(shop)} key={shop.shop} style={theme(i)} aria-label={name(shop)+'分渠道汇总'}>
      <thead><tr><th colSpan={2}><i className="dot"/>{name(shop)}</th>
        {groups.map(scope=><th key={scope} scope="col"><PairHeading title={scope} label={label}/></th>)}</tr></thead>
      {carriers.map(([carrier,keys])=><tbody key={carrier}>{metrics.map(([key,title,format],j)=>
        <tr className={'metric-'+key} key={key}>
          {!j&&<th scope="rowgroup" className="carrier" rowSpan={metrics.length}>{carrier}</th>}
          <th className="rowname" scope="row">{key==='gmv'?'成交':title}</th>
          {keys.map(code=>{
            const value=report.groups[code][i][key]
            return <td data-segment={code} data-metric={key} key={code} aria-label={tradeScopes[code].label+' '+title}
              style={highlightStyle(props.highlights,key,value,report.comparison.groups?.[code][i][key])}>
              <div className="pair"><span className={value===null?undefined:'amount'}>{format(value)}</span>
                <Delta value={value} base={report.comparison.groups?.[code][i][key]} label={label}/></div>
            </td>
          })}
        </tr>)}</tbody>)}
    </table>)}</div>
}

function trendNote({month,previous,missing,previousMissing}:DouyinReport['trend']){
  const gap=(days:string[])=>days.length?'（缺 '+days.length+' 天）':''
  return '本月累计 '+dates(month)+gap(missing)+'　较上月同期 '+dates(previous)+gap(previousMissing)
}

export function DouyinTables(props:Props){
  const {report,period,goal,monthLayout='split'}=props
  const progress=monthlyProgress(report,goal)
  const layout=period==='month'?monthLayout:period
  const days=calendarDays(report).length
  return <article id="douyin-page" data-source={tradeSource} data-period={period} data-layout={layout} data-days={days}
    className={'report '+layout} style={{'--paper-width':douyinWidth(layout,days)+'px','--days':days} as CSSProperties}>
    <header className="edition-head">
      <BrandMark className="dy-logo"/>
      <h1>{reportTitles.douyin+titles[period]}</h1><span>{span(report).replaceAll('-','.')}{period==='day'?'　'+weekday(report.end):''}</span>
      <div className="byline"><span>抖音电商罗盘</span><span>金额单位　元</span><b>PushCenter</b></div>
    </header>
    <GoalPanel progress={progress} report={report} highlights={props.highlights}/>
    <Overview {...props} progress={progress}/>
    <div className="sectionHead"><h2><b>01</b>{period==='day'?'全店成交对照':'全店逐日明细'}</h2>
      <span>{trendNote(report.trend)}</span></div>
    {period==='day'?<DayTable {...props}/>:layout==='split'?
      report.parts.map((part,i)=><Matrix {...props} key={part.start} part={part} final={i===report.parts.length-1}/>):<Matrix {...props}/>}
    <div className="sectionHead"><h2><b>02</b>分渠道汇总</h2><span>
      {versus(props)}（{dates(report.comparison.range)}）　全店含其他载体，分渠道金额不直接相加</span></div>
    <Channels {...props}/>
    <footer><span>{note}</span><span>缺少数据或基数为零时显示 —　最近采集 {timeStamp(report.collectedAt)}</span></footer>
  </article>
}

function reportText(props:Props){
  const {report,period,goal}=props
  const progress=monthlyProgress(report,goal)
  const result=(row:MonthlyProgress['shops'][number][number])=>
    row.key==='gsv'?'完成率 '+row.progress:row.progress
  const goalText=progress.total.map(row=>row.label+'\n'+row.note+'\n目标 '+row.target+'  累计 '+row.actual+
    '  '+result(row)+'  当日 '+row.yesterday+'（'+row.change+'）')
  type Row=Partial<Shop['total']>
  function amounts(row:Row|null,base?:Row|null,fields:typeof shopMetrics|typeof metrics=shopMetrics){
    return fields.map(([key,label,format])=>label+' '+format(row?.[key]??null)+
      (base===undefined?'':'（'+change(row?.[key]??null,base?.[key])+'）')).join('  ')
  }
  const shops=report.trend.shops.map((shop,i)=>[
    clean(shop.shop),'本月累计  '+amounts(shop.month,shop.previous),
    '本店月累计对比三店月目标  '+dates(report.trend.month)+'  '+progress.shops[i]
      .map(row=>row.label+' '+row.actual+'  '+result(row)).join('  '),
    ...shop.days.map(day=>md(day.date)+'  '+amounts(day,period==='day'?report.comparison.shops?.[i]??null:undefined)),
    ...(period==='week'?[previousWeekTitle(report)+' '+dates(report.comparison.range)+'  '+amounts(report.comparison.shops?.[i]??null)]:[]),
    ...(period==='day'?[]:[labels[period]+'汇总  '+amounts(shop.total,report.comparison.shops?.[i]??null)]),
    ...carriers.flatMap(([,keys])=>keys.map(code=>tradeScopes[code].label+'  '+
      amounts(report.groups[code][i],report.comparison.groups?.[code][i]??null,metrics))),
  ].join('\n'))
  return [reportTitles.douyin+titles[period]+'  '+span(report),'【三店合计月度目标】',...goalText,
    trendNote(report.trend),versus(props)+' '+dates(report.comparison.range),...shops,note].join('\n\n')
}

export function douyinDocument(report:DouyinReport,period:Period,goal?:DouyinGoal,monthLayout:MonthLayout='split',highlights?:DouyinHighlights):Extract<Draft,{status:'ready'}> {
  const props={report,period,goal,monthLayout,highlights}
  const title=reportTitles.douyin+titles[period]
  const html=renderDocument(title+' '+span(report),'body{margin:0;background:white}\n'+css,
    <main className="dy-report paper"><DouyinTables {...props}/></main>)
  return {status:'ready',filename:title+'_'+report.start+'.html',html,text:reportText(props),images:[{kind:'douyin',html}],
    message:span(report)+'，三店月目标、全店成交及分渠道汇总。'}
}
