import { BrandMark, renderDocument } from '../../center/html.tsx'
import { intervalLabel, titles, type Period } from '../../center/common.ts'
import type { Draft } from '../../center/catalog.ts'
import { clean, type Detail, type Person, type Store } from './roi.ts'
import { clock, money, ratio, shortStore } from './display.ts'
import type { DailyReport } from './daily.ts'
import css from './daily.css?raw'

export const title = '主播业绩日报'
const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'short' })
const hourName = (hour: number) => (hour >= 24 ? '次日' : '') + hour % 24 + '时'
const period = (hour: number) => clock(hour * 60) + '–' + clock((hour + 1) * 60).replace('次日 ', '')
const hoursText = (minutes: number) => Number((minutes / 60).toFixed(2)) + ' 小时'
const storeName = (store: Store) => shortStore(store).replace(/旗舰店$/, '')

function Hourly({ rows }: { rows: DailyReport['hourly'] }) {
  const peak = rows.reduce((best, row) => row.gmv > best.gmv ? row : best)
  const ticks = rows.length > 3 ? [rows[0], rows[Math.floor((rows.length - 1) / 2)], rows[rows.length - 1]] : rows
  return <figure className="pc-hourly" aria-label="排班内每小时成交额">
    <figcaption>{peak.gmv > 0 ? <>成交峰值 <b>{period(peak.hour)}</b></> : '排班内暂无成交'}</figcaption>
    <div className="pc-bars" style={{ gap: Math.min(3.1, 34 / rows.length).toFixed(2) + '%' }}>
      {rows.map(row => <div key={row.hour} title={period(row.hour) + '  成交 ' + money(row.gmv) + ' 元'}
        className={'pc-column' + (row === peak && peak.gmv > 0 ? ' pc-peak' : '')}>
        <i style={{ height: (peak.gmv > 0 ? Math.max(0, 100 * row.gmv / peak.gmv) : 0).toFixed(3) + '%' }} />
      </div>)}
    </div>
    <div className="pc-axis">{ticks.map(row => <span key={row.hour}>{hourName(row.hour)}</span>)}</div>
  </figure>
}

function Header({ report, name, daily }: { report: DailyReport; name: string; daily: boolean }) {
  const { date, total, hourly } = report
  return <div className="pc-lead">
    <header className="pc-mast">
      <div className="pc-title"><BrandMark className="pc-mark" /><h1>{name}</h1></div>
      {daily ? <time dateTime={date}>{date.replaceAll('-', '.')}<span>{weekday.format(new Date(date))}</span></time>
        : <time>{intervalLabel({start:date,end:report.end}).replaceAll('-', '.')}</time>}
    </header>
    <div className="pc-core">
      <div className="pc-ratio"><span>整体 ROI</span><b>{ratio(total.roi)}</b></div>
      <Hourly rows={hourly} />
    </div>
    <div className="pc-money">
      <div><span>成交金额</span><b><small>¥</small>{money(total.gmv)}</b></div>
      <div><span>投放消耗</span><b><small>¥</small>{money(total.cost)}</b></div>
    </div>
  </div>
}

function Columns({ heading }: { heading: string }) {
  return <>
    <colgroup><col className="pc-first" /><col className="pc-gmv" /><col className="pc-cost" /><col className="pc-roi" /></colgroup>
    <thead><tr><th scope="col">{heading}</th><th scope="col">成交（元）</th><th scope="col">消耗（元）</th><th scope="col">ROI</th></tr></thead>
  </>
}

function Values({ row, max }: { row: DailyReport['total']; max?: number | null }) {
  return <>
    <td>{money(row.matched ? row.gmv : null)}</td>
    <td>{money(row.matched ? row.cost : null)}</td>
    <td className="pc-roi-val"><b>{ratio(row.roi)}</b>
      {max && max > 0 && row.roi != null ? <span className="pc-rule" aria-hidden="true">
        <i style={{ width: Math.max(0, row.roi / max * 100).toFixed(3) + '%' }} />
      </span> : null}
    </td>
  </>
}

function ShiftLine({ detail }: { detail: Detail }) {
  return <small>
    <span>{storeName(detail.store)}</span>{' '}
    <span className="pc-time">{clock(detail.startMinute)}–{clock(detail.endMinute).replace('次日 ', '')}</span>
    {detail.endMinute > 1440 && ' 次日结束'}
    {detail.matched < detail.minutes && (detail.matched ? ' 部分匹配' : ' 未匹配')}
  </small>
}

function Ranking({ rows, matched, compact }: { rows: Person[]; matched: number; compact?: boolean }) {
  return <section className="pc-section pc-people">
    <div className="pc-section-title">
      <h2>主播 ROI 排名</h2><span>{rows.length} 位主播，合计 {hoursText(matched)}</span>
    </div>
    <table aria-label="主播业绩，金额单位元">
      <Columns heading="主播与班次" />
      <tbody>{rows.map((row, i) => <tr key={row.person} className={row.roi == null ? 'pc-null' : i === 0 ? 'pc-winner' : ''}>
        <th scope="row">
          <div className="pc-person">
            <span className="pc-rank">{row.roi == null ? '–' : i + 1}</span>
            <div><b>{clean(row.person)}</b>{compact
              ? <small>{row.details.length} 班 {hoursText(row.matched)}</small>
              : row.details.map((d, j) => <ShiftLine key={j} detail={d} />)}</div>
          </div>
        </th>
        <Values row={row} max={rows[0].roi} />
      </tr>)}</tbody>
    </table>
    <p className="pc-subnote">消耗为 0 或没有匹配数据时，ROI 显示为「—」，不参与排名。</p>
  </section>
}

function Comparison({ rows }: { rows: DailyReport['shops'] }) {
  const [first, second] = rows
  if (!second || first.roi == null || second.roi == null || ratio(first.roi) === ratio(second.roi)) return null
  const change = (delta: number) => Math.abs(delta) < 0.005 ? '相同' :
    <span data-direction={delta > 0 ? '↑' : '↓'}>{delta > 0 ? '多了' : '少了'} <b>{money(Math.abs(delta))} 元</b></span>
  return <div className="pc-takeaway">
    与{shortStore(second.store)}相比，{shortStore(first.store)}的投放消耗{change(first.cost - second.cost)}，成交金额{change(first.gmv - second.gmv)}。
  </div>
}

function Shops({ report }: { report: DailyReport }) {
  return <section className="pc-section pc-stores">
    <div className="pc-section-title"><h2>店铺汇总</h2><span>按主播排班时段统计</span></div>
    <table aria-label="店铺业绩，金额单位元">
      <Columns heading="直播间" />
      <tbody>{report.shops.map(row => <tr key={row.store} className={row.roi == null ? 'pc-null' : ''}>
        <th scope="row">{shortStore(row.store)}</th><Values row={row} />
      </tr>)}</tbody>
    </table>
    {report.total.matched === report.total.minutes && <Comparison rows={report.shops} />}
  </section>
}

export function HostTables({ report, compact }: { report: DailyReport; compact?: boolean }) {
  return <>
    <Ranking rows={report.people} matched={report.total.matched} compact={compact} />
    <Shops report={report} />
  </>
}

export function dailyDraft(report: DailyReport, source: string, sourceWarning = '', cycle: Period = 'day'): Draft {
  const { date, total, people, shifts, shops, conflicts } = report
  const daily = cycle === 'day'
  const name = '主播业绩' + titles[cycle]
  const span = intervalLabel({ start:date, end:report.end })
  if (!shifts) return { status: 'empty', message: '当前周期没有主播排班，请切换日期或检查排班表。' }
  if (!total.matched) return { status: 'empty', message: conflicts ? '请核对重叠班次和千川数据。' : '排班时段没有匹配到千川数据，请先补充小时明细。' }
  const coverage = total.minutes === total.matched ? '' : '排班 ' + hoursText(total.minutes) + '，仅匹配 ' + hoursText(total.matched) + '。'
    + (conflicts ? '重叠班次的争议分钟未计入。' : '')
  const warning = sourceWarning + coverage
  const scope = '仅统计主播排班时段。整体 ROI = 排班内总成交 ÷ 排班内总消耗。'
    + (report.clipped ? '跨夜班只统计周期内的分钟。' : '') + (daily ? '' : '分时图为周期内相同时段的成交合计。')
  const summary = people.length + ' 位主播，' + shops.length + ' 家店铺，' + shifts + ' 个班次'
  const html = renderDocument(name + ' ' + span, daily ? css : css + '\n.pc-mast{flex-wrap:wrap;gap:10px}', <article className="pc-report">
    <Header report={report} name={name} daily={daily} />
    {warning && <p className="pc-warning">{warning}</p>}
    <HostTables report={report} compact={!daily} />
    <footer className="pc-footer">
      <p>{scope}</p>
      <div><span>PushCenter</span><span>排班表 / 巨量千川</span><span>{clean(source)}</span></div>
    </footer>
  </article>)
  const text = [
    name + '  ' + span, warning, '整体 ROI ' + ratio(total.roi) + '，成交 ' + money(total.gmv) + ' 元，消耗 ' + money(total.cost) + ' 元',
    ...people.map(p => clean(p.person) + '  ROI ' + ratio(p.roi) + '  成交 ' + money(p.matched ? p.gmv : null) + '  消耗 ' + money(p.matched ? p.cost : null)),
    scope,
  ].filter(Boolean).join('\n')
  return { status: 'ready', filename: name + '_' + date + '.html', images: [{kind:'studio',html}], html, text, message: summary + (warning ? '。' + warning : '') }
}
