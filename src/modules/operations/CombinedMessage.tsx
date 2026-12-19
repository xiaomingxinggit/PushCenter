import type { Draft } from '../../center/catalog.ts'
import { clean, type Period } from '../../center/common.ts'
import { renderDocument } from '../../center/html.tsx'
import type { DailyReport } from '../host-performance/daily.ts'
import { HostTables } from '../host-performance/DailyMessage.tsx'
import { money, ratio } from '../host-performance/display.ts'
import hostCss from '../host-performance/daily.css?raw'
import { type shopDocument, Operations, operationText, EditionHeader } from './ShopMessage.tsx'
import { titles } from './model.ts'
import { span, tradeNote } from './display.ts'
import css from './combined.css?raw'

type Studio = { report:DailyReport; source:string; warning:string; draft:Extract<Draft,{status:'ready'}> }

export function combinedDocument(store:ReturnType<typeof shopDocument>, host:Studio, period:Period): Extract<Draft,{status:'ready'}> {
  const range = store.report
  const {report, source} = host
  const title = titles[period]
  const isDay = period === 'day'
  const warning = host.warning + (report.total.matched < report.total.minutes
    ? '部分排班缺少明细或有重叠，仅统计已匹配的时段。' : '')
  const ops = store.report
  const who = report.people.length + ' 位主播，' + report.shifts + ' 个班次'
  const scope = '只计算主播排班时段。个人 ROI 为排班内成交金额除以同期投放消耗。'
    + (report.clipped ? '跨夜班只计入本报告周期内的分钟。' : '')
  const html = renderDocument(title + ' ' + span(range), hostCss + '\n' + css, <main className="pc-edition">
    <EditionHeader title={title} report={ops} day={isDay} />
    <input className="edition-toggle" type="radio" name="view" id="show-ops" defaultChecked aria-controls="op-page" />
    <input className="edition-toggle" type="radio" name="view" id="show-hosts" aria-controls="host-page" />
    <div className="edition-tabs">
      <label htmlFor="show-ops">运营汇总</label>
      <label htmlFor="show-hosts">主播业绩</label>
    </div>
    <Operations report={ops} />
    <article id="host-page" className="pc-report host-page" aria-label="主播业绩">
      <div className="op-intro"><b>主播业绩</b><span>{who}</span></div>
      {warning && <p className="pc-warning">{clean(warning)}</p>}
      <HostTables report={report} compact={!isDay} />
      <footer className="pc-footer">
        <p>{scope}</p>
        <div><span>PushCenter</span><span>排班表 / 巨量千川</span><span>{clean(source)}</span></div>
      </footer>
    </article>
  </main>)
  const text = [
    title + '  ' + span(range), '运营汇总  全店成交分析 成交概览  金额单位为元，退款按支付时间统计。',tradeNote,
    operationText(ops), '主播业绩  ' + who, clean(warning),
    ...report.people.map(p => clean(p.person) + '  ROI ' + ratio(p.roi) + '  成交 ' +
      money(p.matched ? p.gmv : null) + '  消耗 ' + money(p.matched ? p.cost : null)), scope,
  ].filter(Boolean).join('\n')
  return { status: 'ready', html, text, images:[{kind:'studio', html:host.draft.html}, {kind:'shop', html:store.draft.html}], filename: title + '.html',
    message: span(range) + '，三店分别展示。' + who + '，仅统计排班内业绩。' + warning }
}
