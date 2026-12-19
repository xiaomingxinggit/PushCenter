import { Icon } from '../../center/Icon.tsx'
import { clean, validDay, type Period } from '../../center/common.ts'
import type { WorkspaceProps } from '../../center/catalog.ts'
import { money, shortStore, timeStamp } from '../host-performance/display.ts'
import { count, details, operating, percent, rates, span, type ShopStats } from './display.ts'
import { evaluateReport, periods, rangeFor, titles, type Batch, type Indicator } from './model.ts'
import { useOperations } from './session.tsx'
import { fieldNotes } from './fields.ts'

function Store({ row: { shop, values: v } }: { row: ShopStats }) {
  return <section className="ops-shop">
    <h2><Icon name="shop" />{shop}</h2>
    <div className="ops-main"><span>成交金额 GMV（元）</span><strong>{money(v.gmv)}</strong></div>
    <dl>
      {operating.map(([k, label, format]) => <div key={k}><dt>{label}</dt><dd>{format(v[k])}</dd></div>)}
      {rates.map(([k, label]) => <div key={k}><dt>{label}{k === 'refundRate' ? '（支付时间）' : '（剔除退款）'}</dt>
        <dd className="ops-rate">{percent(v[k])}</dd></div>)}
      {details.map(([k, label, format]) => <div key={k}><dt>{label}{k==='ad' && '（店铺绑定）'}</dt><dd>{format(v[k])}</dd></div>)}
    </dl>
  </section>
}

function AllIndicators({shops}: Pick<Batch,'shops'>) {
  const fields = new Map<string,Indicator>()
  for (const shop of shops) for (const field of shop.indicators) fields.set(field.key,field)
  const groups = new Map<string,Indicator[]>()
  for (const field of fields.values()) {
    if (!groups.has(field.group)) groups.set(field.group,[])
    groups.get(field.group)!.push(field)
  }
  const format = {price:money,ratio:percent,number:count}
  return <details className="ops-fields ops-overview">
    <summary>查看成交概览全部指标（{fields.size} 项）</summary>
    <p>全店　载体不限　投放时段不限　全部终端</p>
    {[...groups].map(([group,items]) => <div key={group} className="ops-table-wrap">
      <table>
        <caption>{group}</caption>
        <thead><tr><th scope="col">指标</th>
          {shops.map(({shop}) => <th scope="col" key={shop}>{shortStore(shop)}</th>)}
        </tr></thead>
        <tbody>{items.map(({key,label,unit}) => <tr key={key}>
          <th scope="row">{label}</th>
          {shops.map(({shop,current}) => <td key={shop}>{format[unit](current[key] ?? null)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>)}
  </details>
}

export function OperationsWorkspace({ date, setDate, preview, selectedTemplate, selectTemplate }: WorkspaceProps) {
  const period = selectedTemplate?.period ?? 'day'
  const setPeriod = (next: Period) => selectTemplate(selectedTemplate?.scope === 'shop' ? 'shop-' + next : next)
  const data = useOperations()
  const { desktop, job, loading, busy, error } = data
  const range = rangeFor(date, period)
  const batch = data.find(range)
  const report = batch && evaluateReport(batch)
  const selected = range && job?.range?.start === range.start && job.range.end === range.end
  const notice = error || (busy || selected ? job?.message : '')
  return <main className="wrap ops-workspace">
    <header className="ops-top">
      <div><h1>运营汇总</h1><p>抖音电商罗盘　全店成交分析 / 成交概览</p></div>
      <div className="ops-controls">
        <div className="segmented" role="group" aria-label="报告周期">
          {periods.map(key => <button key={key} aria-pressed={key === period}
            onClick={() => setPeriod(key)}>{titles[key]}</button>)}
        </div>
        <input type="date" aria-label="运营日期" min="2000-01-01" max="2099-12-31" value={date}
          onChange={e => { if (e.target.validity.valid && validDay(e.target.value)) setDate(e.target.value) }} />
        {desktop ? busy
          ? <button onClick={() => data.control()} disabled={job?.state !== 'running'}>停止采集</button>
          : <button onClick={() => data.control({date,period})} disabled={!range || loading}
            className={report ? '' : 'primary'}><Icon name="refresh" />采集三店</button>
          : <label className="picker"><Icon name="upload" />导入运营归档
            <input hidden type="file" accept=".json" disabled={loading} onChange={event => {
              const file = event.target.files?.[0]
              if (file) void data.openFile(file)
              event.target.value = ''
            }} />
          </label>}
        <button disabled={!report || loading || busy || !!error} onClick={() => preview('shop-' + period)}>
          抖店{titles[period]}</button>
        <button className="primary" disabled={!report || loading || busy || !!error} onClick={() => preview(period)}>
          预览{titles[period]}<Icon name="arrow" /></button>
      </div>
    </header>
    <div className="ops-meta">
      <strong>{range ? span(range) : '请选已结束的统计日期'}</strong>
      {report && <small>{desktop ? '采集于' : '归档于'} {timeStamp(report.collectedAt)}　金额单位为元</small>}
    </div>
    {data.unreadable.length > 0 && <div className="ops-notice is-error" role="status">
      有 {data.unreadable.length} 份归档无法读取，已保留原文件。可重新采集对应周期。
      <details><summary>查看异常归档</summary>{data.unreadable.map(name => <p key={name}>{name}</p>)}</details>
    </div>}
    {notice && <div className={'ops-notice' + (error || job?.state === 'failed' ? ' is-error' : '')} role="status">
      {busy && job && <b>{job.completed} / 3　</b>}{clean(notice)}
      {desktop && error && <button className="plain" onClick={data.refresh}>重新读取</button>}
    </div>}
    {report ? <div className="ops-grid">{report.shops.map(shop => <Store key={shop.shop} row={shop} />)}</div> :
      <section className="ops-empty">
        <Icon name="chart" />
        <h2>{loading ? '正在读取归档' : busy ? '正在采集三店' : '当前周期暂无数据'}</h2>
        <p>{!range ? '运营数据最晚统计到北京时间昨天。' :
          window.desktopRuntime?.browser ? '请先在内置浏览器分别登录三家抖店。需要验证时会打开对应页面。' :
          desktop ? '请在各店的 Chrome 窗口完成登录或验证。出现验证码的窗口会保留，采集结束后可手动关闭。' :
          '在 Windows 桌面版采集三家店，或在此导入本机三店 JSON 归档。'}</p>
      </section>}
    {batch && <AllIndicators shops={batch.shops} />}
    <details className="ops-fields">
      <summary>查看 20 项字段来源</summary>
      <ol>{fieldNotes.map(([label, source, note]) => <li key={label}>
        <b>{label}</b><span>{source}</span><p>{note}</p>
      </li>)}</ol>
    </details>
  </main>
}
