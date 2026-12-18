import type { Draft } from '../../center/catalog.ts'
import type { Period } from '../../center/common.ts'
import { BrandMark, renderDocument } from '../../center/html.tsx'
import { money, shortStore, timeStamp } from '../host-performance/display.ts'
import hostCss from '../host-performance/daily.css?raw'
import { evaluateReport, titles, type Batch, type Report } from './model.ts'
import { comparison, details, operating, percent, promotion, rates, salesDetails, span, type ShopStats } from './display.ts'
import css from './combined.css?raw'

const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'short' })

function Change({ row, name }: { row: ShopStats; name: keyof ShopStats['values'] }) {
  const text = comparison(row.values[name], row.previous[name])
  return <small aria-label={text ? '较上期 ' + text : '上期暂无对比'}>{text || '—'}</small>
}

function Sales({ shops }: Pick<Report, 'shops'>) {
  const max = Math.max(0, ...shops.map(row => row.values.gmv ?? 0))
  return <section className="op-sales" aria-label="各店成交金额">
    <div className="op-guide"><span>店铺</span><span>成交金额 GMV（元）</span><span>较上期</span></div>
    {shops.map(row => {
      const { gmv } = row.values
      const width = gmv && max > 0 ? Math.max(0, gmv / max * 100) : 0
      return <section className="op-store" key={row.shop}>
        <h2>{row.shop}</h2>
        <strong>{money(gmv)}</strong>
        <Change row={row} name="gmv" />
        <div className="op-bar" aria-hidden="true"><i style={{ width: width.toFixed(3) + '%' }} /></div>
      </section>
    })}
  </section>
}

type Stat = readonly [keyof ShopStats['values'], string, (value: number | null) => string]

function ComparisonTable({ title, shops, fields, changes }: Pick<Report, 'shops'> & {
  title: string; fields: readonly Stat[]; changes?: boolean
}) {
  return <table className="op-table" aria-label={title}>
    <colgroup><col className="op-label" /><col /><col /><col /></colgroup>
    <thead><tr><th scope="col">{title}</th>
      {shops.map(row => <th scope="col" key={row.shop}>{shortStore(row.shop)}</th>)}
    </tr></thead>
    <tbody>{fields.map(([key, label, format]) =>
      <tr className={changes ? 'op-rate' : undefined} data-metric={key} key={key}>
        <th scope="row">{key === 'gsv' ? <>净销售额<span> GSV</span></> : label}</th>
        {shops.map(row => <td key={row.shop}>
          {format(row.values[key])}
          {changes && <Change row={row} name={key} />}
        </td>)}
      </tr>)}</tbody>
  </table>
}

const trade = [...operating, ...salesDetails]
const costs = rates.map(([key, label]) => [key, label, percent] as const)

export function Operations({ report }: { report: Report }) {
  const { shops } = report
  return <article id="op-page" aria-label="运营汇总" className="pc-report op-page">
    <Sales shops={shops} />
    <div className="op-comparison">
      <ComparisonTable title="经营概览" shops={shops} fields={trade} />
      <ComparisonTable title="收支统计" shops={shops} fields={costs} changes />
      <ComparisonTable title="推广回报" shops={shops} fields={promotion} />
    </div>
    <footer className="pc-footer">
      <p>金额单位为元，箭头表示较上期变化。净成交单扣除 1 小时内退款单。</p>
      <p>退款按支付时间统计，退款率为实退金额除以实付金额。</p>
      <p>两项费比均剔除退款。净销售额 GSV 为 GMV 减成交退款。</p>
      <p>退前 ROI = GMV ÷ 推广费，退后 ROI = GSV ÷ 推广费。</p>
      <div><span>PushCenter</span><span>抖音电商罗盘</span><span>采集于 {timeStamp(report.collectedAt)}</span></div>
    </footer>
  </article>
}

export function operationText(report: Report) {
  return report.shops.map(({shop,values:v}) => [
    shop + '  GMV ' + money(v.gmv) + ' 元',
    operating.map(([k,label,format]) => label + ' ' + format(v[k])).join('  '),
    rates.map(([k,label]) => label + ' ' + percent(v[k])).join('  '),
    details.map(([k,label,format]) => label + ' ' + format(v[k])).join('  '),
  ].join('\n')).join('\n\n')
}

export function EditionHeader({ title, report, day }: { title: string; report: Report; day: boolean }) {
  return <header className="edition-head">
    <div><BrandMark className="pc-mark" /><h1>{title}</h1></div>
    <span>{span(report).replaceAll('-', '.')}{day && '　' + weekday.format(new Date(report.start))}</span>
  </header>
}

export function shopDocument(batch:Batch, period:Period): {status:'ready'; report:Report; draft:Extract<Draft,{status:'ready'}>} {
  const report = evaluateReport(batch)
  const title = '抖店运营' + titles[period]
  const html = renderDocument(title + ' ' + span(report), hostCss + '\n' + css,
    <main className="pc-edition shop-edition">
      <EditionHeader title={title} report={report} day={period === 'day'} />
      <Operations report={report} />
    </main>)
  const text = [title + '  ' + span(report), '金额单位为元，退款率按支付时间，两项费比均剔除退款。',operationText(report)].join('\n')
  return { status:'ready', report, draft:{
    status:'ready', html, images:[{kind:'shop',html}], text, filename:title + '_' + report.start + '.html',
    message:span(report) + '，按三家店铺分别展示全店经营和收支数据。',
  } }
}
