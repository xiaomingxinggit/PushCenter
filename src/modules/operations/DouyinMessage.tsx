import { reportTitles } from '../../center/attachments.ts'
import type { Draft } from '../../center/catalog.ts'
import { titles, type Period } from '../../center/common.ts'
import { renderDocument } from '../../center/html.tsx'
import { money, ratio, shortStore, timeStamp } from '../host-performance/display.ts'
import hostCss from '../host-performance/daily.css?raw'
import { span } from './display.ts'
import { tradeScopes, tradeSource, type DouyinReport } from './model.ts'
import { EditionHeader } from './ShopMessage.tsx'
import css from './shop.css?raw'
import groupCss from './douyin.css?raw'
import wideCss from './douyin-wide.css?raw'

const saleGroups=[
  {id:'all',label:'全店',carriers:[['allLive','直播'],['allVideo','短视频'],['allCard','商品卡']]},
  {id:'self',label:'自营',carriers:[['live','直播'],['video','短视频'],['card','商品卡']]},
  {id:'partner',label:'合作',carriers:[['partnerLive','直播'],['partnerVideo','短视频'],['partnerCard','商品卡']]},
] as const
const metrics=[
  ['ad','消耗',money],['gmv','成交',money],['gsv','净成交',money],
  ['roi','成交 ROI',ratio],['netRoi','净成交 ROI',ratio],
] as const
const note='单位为元，消耗取店铺绑定投放消耗。零消耗或数据缺失时，ROI 显示为 —。'

export function DouyinTables({report}:{report:DouyinReport}) {
  return saleGroups.map(group=><section key={group.id} className="douyin-group" data-sale={group.id} aria-label={group.label}>
    <h2>{group.label}</h2>
    {group.carriers.map(([key,carrier])=>{
      const rows=report.groups[key]
      return <table className="op-table" data-carrier={carrier} data-segment={key} key={key}>
        <caption>{tradeScopes[key].label}</caption>
        <colgroup><col className="op-label"/><col/><col/><col/></colgroup>
        <thead><tr><th scope="col">{carrier}</th>
          {rows.map(({shop})=><th scope="col" key={shop}>{shortStore(shop)}</th>)}
        </tr></thead>
        <tbody>{metrics.map(([id,label,format])=><tr key={id} data-metric={id}>
          <th scope="row">{label}</th>
          {rows.map(row=><td key={row.shop}>{format(row[id])}</td>)}
        </tr>)}</tbody>
      </table>
    })}
  </section>)
}

export function douyinDocument(report:DouyinReport,period:Period):Extract<Draft,{status:'ready'}> {
  const title=reportTitles.douyin+titles[period]
  const html=renderDocument(title+' '+span(report),hostCss+'\n'+css+'\n'+groupCss+'\n'+wideCss,
    <main className="pc-edition douyin-edition">
      <EditionHeader title={title} report={report} day={period==='day'}/>
      <article id="douyin-page" data-source={tradeSource} className="pc-report op-page">
        <div className="op-comparison"><DouyinTables report={report}/></div>
        <footer className="pc-footer">
          <p>{note}</p>
          <p>成交 ROI = 成交 ÷ 消耗，净成交 ROI = 净成交 ÷ 消耗。</p>
          <div><span>PushCenter</span><span>罗盘 全店成交分析</span><span>最近采集 {timeStamp(report.collectedAt)}</span></div>
        </footer>
      </article>
    </main>)
  const blocks=saleGroups.map(group=>{
    const tables=group.carriers.map(([key,carrier])=>{
      const rows=report.groups[key].map(row=>row.shop+'  '+
        metrics.map(([id,label,format])=>label+' '+format(row[id])).join('  '))
      return [carrier,...rows].join('\n')
    })
    return ['【'+group.label+'】',...tables].join('\n\n')
  })
  const text=[title+'  '+span(report),note,...blocks].join('\n\n')
  return {status:'ready',filename:title+'_'+report.start+'.html',html,text,images:[{kind:'douyin',html}],
    message:span(report)+'，全店、自营和合作各有三种载体。手动导图和推送跟随当前预览版式。'}
}
