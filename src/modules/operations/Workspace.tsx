import { Icon } from '../../center/Icon.tsx'
import { clean, validDay, type Period } from '../../center/common.ts'
import type { WorkspaceProps } from '../../center/catalog.ts'
import { money, timeStamp } from '../host-performance/display.ts'
import { details, operating, percent, rates, span, type ShopStats } from './display.ts'
import { evaluateReport, periods, rangeFor, titles } from './model.ts'
import { AllIndicators, DailyIndicators } from './Indicators.tsx'
import { DouyinTables } from './DouyinMessage.tsx'
import { useOperations } from './session.tsx'
import { sameCollection } from './runtime.ts'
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

export function OperationsWorkspace(props: WorkspaceProps) {
  return <TradeWorkspace {...props} source="shop" />
}

export function DouyinDailyWorkspace(props: WorkspaceProps) {
  return <TradeWorkspace {...props} source="douyin" />
}

function TradeWorkspace({ date, setDate, preview, selectedTemplate, selectTemplate, source }: WorkspaceProps & {source:'shop'|'douyin'}) {
  const period = selectedTemplate?.period ?? 'day'
  const douyin = source==='douyin'
  const setPeriod = (next: Period) => selectTemplate(source+'-'+next)
  const data = useOperations()
  const { desktop, job, loading, busy, error } = data
  const range = rangeFor(date, period)
  const batch = data.find(range)
  const result = douyin && range ? data.douyin(range) : undefined
  const missing = douyin && period==='day' && batch && !batch.shops[0].segments
  const report = !douyin && batch && evaluateReport(batch)
  const available = report || result?.report
  const fill = douyin && period!=='day'
  const selected = range && job && sameCollection(job,range,source)
  const notice = error || (busy || selected ? job?.message : '')
  return <main className="wrap ops-workspace">
    <header className="ops-top">
      <div><h1>{douyin ? '抖音每日数据' : '运营汇总'}</h1>
        <p>抖音电商罗盘　全店成交分析 / 成交概览</p></div>
      <div className="ops-controls">
        <div className="segmented" role="group" aria-label="报告周期">
          {periods.map(key => <button key={key} aria-pressed={key === period}
            onClick={() => setPeriod(key)}>{titles[key]}</button>)}
        </div>
        <input type="date" aria-label={douyin ? '抖音数据日期' : '运营日期'} min="2000-01-01" max="2099-12-31" value={date}
          onChange={e => { if (e.target.validity.valid && validDay(e.target.value)) setDate(e.target.value) }} />
        {desktop ? busy
          ? <button onClick={() => data.control()} disabled={job?.state !== 'running'}>停止采集</button>
          : <button onClick={() => data.control({date,period,source})} disabled={!range || loading || (fill && !!available)}
            className={available ? '' : 'primary'}><Icon name="refresh" />{fill ? available ? '数据已齐' : '补采缺失日期' : '采集三店'}</button>
          : <label className="picker"><Icon name="upload" />{douyin ? '导入三店归档' : '导入运营归档'}
            <input hidden type="file" accept=".json" disabled={loading} onChange={event => {
              const file = event.target.files?.[0]
              if (file) void data.openFile(file)
              event.target.value = ''
            }} />
          </label>}
        <button className="primary" disabled={!available || loading || busy || !!error} onClick={() => preview(source+'-'+period)}>
          预览{titles[period]}<Icon name="arrow" /></button>
      </div>
    </header>
    <div className="ops-meta">
      <strong>{range ? span(range) : '请选已结束的统计日期'}</strong>
      {available && <small>{desktop ? '最近采集' : '归档于'} {timeStamp(available.collectedAt)}　金额单位为元</small>}
    </div>
    {data.unreadable.length > 0 && <div className="ops-notice is-error" role="status">
      有 {data.unreadable.length} 份归档无法读取，已保留原文件。可重新采集对应周期。
      <details><summary>查看异常归档</summary>{data.unreadable.map(name => <p key={name}>{name}</p>)}</details>
    </div>}
    {notice && <div className={'ops-notice' + (error || job?.state === 'failed' ? ' is-error' : '')} role="status">
      {busy && job && <b>{job.completed} / 3　</b>}{clean(notice)}
      {desktop && error && <button className="plain" onClick={data.refresh}>重新读取</button>}
    </div>}
    {report && <div className="ops-grid">{report.shops.map(shop => <Store key={shop.shop} row={shop} />)}</div>}
    {result?.report && <>
      <div className="douyin-summary"><DouyinTables report={result.report}/></div>
      <p>消耗取店铺绑定投放消耗。成交 ROI = 成交 ÷ 消耗，净成交 ROI = 净成交 ÷ 消耗。</p>
      {period==='day' && batch && <details className="ops-fields daily-raw">
        <summary>查看五组原始指标</summary><DailyIndicators shops={batch.shops}/>
      </details>}
    </>}
    {!available &&
      <section className="ops-empty">
        <Icon name="chart" />
        <h2>{loading ? '正在读取归档' : busy ? '正在采集三店' : missing ? '当前归档缺少自营和合作明细' : '当前周期暂无数据'}</h2>
        {douyin && range && <p>{fill ? '缺少 '+result?.missing.length+' 天三店明细，首个缺失日期为 '+result?.missing[0]+'。' :
          '与运营日报共用三店数据，按自营直播、自营短视频、自营商品卡和合作不限展示。'}</p>}
        <p>{!range ? '运营数据最晚统计到北京时间昨天。' :
          missing ? (desktop ? '请重新采集当天的三店数据。' : '请导入当天包含五组数据的三店归档。') :
          fill ? desktop ? '补采只查询缺失的自然日，已采集的日期会直接复用。' : '请逐日导入缺失的三店归档。' :
          window.desktopRuntime?.browser ? '请先在内置浏览器分别登录三家抖店。需要验证时会打开对应页面。' :
          desktop ? '请在各店的 Chrome 窗口完成登录或验证。出现验证码的窗口会保留，采集结束后可手动关闭。' :
          '在 Windows 桌面版采集三家店，或在此导入本机三店 JSON 归档。'}</p>
      </section>}
    {report && batch && <AllIndicators shops={batch.shops} />}
    {!douyin && <details className="ops-fields">
      <summary>查看 20 项字段来源</summary>
      <ol>{fieldNotes.map(([label, source, note]) => <li key={label}>
        <b>{label}</b><span>{source}</span><p>{note}</p>
      </li>)}</ol>
    </details>}
  </main>
}
