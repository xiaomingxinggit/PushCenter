import { useEffect, useMemo, useState } from 'react'
import { clean, stores, summarize, todayShanghai, validDay, type Period, type Store } from './roi.ts'
import { displayRange, duration, money, ratio, shortStore, stepPeriod, timeStamp } from './display.ts'
import type { Data } from './use-data.ts'
import { useHostData } from './session.tsx'
import { Sources } from './controls.tsx'
import { Icon } from '../../center/Icon.tsx'
import { HostTable, PartTable, StoreTable } from './results.tsx'
import './workspace.css'

const periods = { day: '日', week: '周', month: '月' } as const
const tabs = ['主播业绩', '直播间', '兼职计费'] as const

function Status({ data }: { data: Data }) {
  const { state, pending, busy, message, error } = data
  const action = pending && state
  const shown = error || busy || message || state?.message || state?.warning || ''
  const [hidden, setHidden] = useState('')
  useEffect(() => { setHidden('') }, [shown, state?.id])
  if (!shown || (!pending && !busy && shown === hidden && !error)) return null
  return <section className={'status' + (error || state?.warning || state?.waiting || state?.state === 'paused' ? ' warning' : '')}>
    <div role="status">
      {action && <b>{action.start} 至 {action.end}  已完成 {action.completed}/3 店  {action.shop} </b>}
      {clean(shown)} {state?.warning !== shown && clean(state?.warning || '')}
    </div>
    {action ? <div className="inline">
      {action.state === 'paused' && <button className="primary" disabled={!!busy} onClick={() => data.control('resume')}>继续采集</button>}
      <button disabled={!!busy || !!action.syncing || action.state === 'stopping'} onClick={() => data.control('stop')}>停止</button>
    </div> : !busy && <button className="plain square" aria-label="收起提示" onClick={() => { setHidden(shown); data.dismiss() }}><Icon name="close" /></button>}
  </section>
}

export function Workspace() {
  const data = useHostData()
  const [today, setToday] = useState(() => todayShanghai())
  const [day, setDay] = useState(today)
  const [period, setPeriod] = useState<Period>('month')
  const [store, setStore] = useState<Store>()
  const [tab, setTab] = useState<typeof tabs[number]>('主播业绩')
  const [sources, setSources] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const tick = window.setInterval(() => {
      const next = todayShanghai()
      if (today !== next) {
        if (day === today) setDay(next)
        setToday(next)
      }
    }, 30000)
    return () => clearInterval(tick)
  }, [today, day])
  const range = useMemo(() => displayRange(day, period, today), [day, period, today])
  const { roster, hours, archive } = data
  const report = useMemo(() => summarize(roster.slots.filter(s => s.role === '主播'), hours, range, store), [roster, hours, range, store])
  const { people, total, conflicts, shifts } = report
  const results = people.filter(p => p.person.toLocaleLowerCase().includes(clean(query).toLocaleLowerCase()))
  const manual = Object.keys(data.files).length > 0
  const present = new Set(people.flatMap(p => p.details.filter(d => d.matched).map(d => d.store))).size
  const selection = { data, range, store }
  const future = range.start > today
  const canUpdate = !future && !data.busy && !data.pending && !manual
  const rangeTitle = range.start === range.end ? range.start : range.start + ' 至 ' + range.end
  const open = () => setSources(true)
  return <div className="host-workspace">
    <main className="wrap">
      <header className="workspace-title">
        <h1>主播业绩</h1>
        <div className="actions">
          <button onClick={open}><Icon name="data" />数据来源</button>
          {data.api && <button className="primary" onClick={() => data.update(range)} disabled={!canUpdate}
            title="自动打开钉钉刷新排班，并采集三店千川业绩"><Icon name="refresh" />一键更新</button>}
        </div>
      </header>
      <section className="intro">
        <div className="meta">
          <span className={roster.name ? 'ready' : ''}>{clean(data.sheet) || (roster.manual ? '临时排班' : '排班')} {timeStamp(roster.at)}</span>
          <span className={hours.length ? 'ready' : ''}>千川 {manual ? '手动明细' : timeStamp(archive.collectedAt)}</span>
          {roster.sameContent && <small>排班内容未变</small>}
        </div>
        <div className="filters">
          <div className="segmented" role="group" aria-label="统计周期">
            {(Object.keys(periods) as Period[]).map(k => <button key={k} aria-pressed={k === period}
              onClick={() => setPeriod(k)}>{periods[k]}</button>)}
          </div>
          <div className="date-step">
            <button className="square plain" aria-label="上一期" onClick={() => setDay(stepPeriod(day, period, -1))}><Icon name="left" /></button>
            <input type="date" aria-label="统计日期" value={day} min="2000-01-01" max="2099-12-31"
              onChange={e => { const v = e.currentTarget.value; if (validDay(v) && e.currentTarget.validity.valid) setDay(v) }} />
            <button className="square plain" aria-label="下一期" onClick={() => setDay(stepPeriod(day, period, 1))}><Icon name="right" /></button>
          </div>
          <button onClick={() => setDay(today)}>今天</button>
          <select aria-label="选择店铺" value={store || ''} onChange={e => setStore(stores.find(s => s === e.target.value))}>
            <option value="">全部店铺</option>{stores.map(s => <option key={s} value={s}>{shortStore(s)}</option>)}
          </select>
        </div>
      </section>
      <Status data={data} />
      <section className="summary" aria-label="主播合计">
        <div className="headline">
          <span>整体 ROI</span>
          <strong>{ratio(total.roi)}</strong>
          <small>{rangeTitle}</small>
        </div>
        <div><span>成交金额 (元)</span><strong>{money(total.matched ? total.gmv : null)}</strong>
          <small>{people.length} 位主播，{shifts} 个班次</small></div>
        <div><span>消耗金额 (元)</span><strong>{money(total.matched ? total.cost : null)}</strong>
          <small>{store ? shortStore(store) : present + ' / ' + stores.length + ' 家店匹配排班'}</small></div>
        <div><span>已匹配时长</span><strong>{duration(total.matched)}</strong>
          <small>共排班 {duration(total.minutes)}</small></div>
      </section>
      <div className="hint">
        <Icon name="info" />
        <span>{manual && data.api ? '当前使用手动明细，在数据来源中还原后可采集。' : window.desktopRuntime?.browser ?
          '一键更新会刷新钉钉排班，使用内置浏览器逐店采集千川数据。请先分别登录三家抖店。' : data.api ?
          '一键更新会刷新钉钉排班，并在 Chrome 采集三店数据。采完保留最后一家店。' : '从数据来源导入排班表和各店千川明细，即可在本机计算。'}
          {conflicts > 0 && ' 有 ' + conflicts + ' 个班次重叠，争议分钟未计入。'}
          {data.colorWarning && ' ' + data.colorWarning}</span>
      </div>
      {archive.warning && <p className="status warning" role="alert">{archive.warning}</p>}
      <section className="panel">
        <header className="toolbar">
          <nav aria-label="业绩视图">{tabs.map(name => <button key={name} aria-pressed={tab === name}
            onClick={() => setTab(name)}>{name}</button>)}</nav>
          <div className="actions">
            {tab === '主播业绩' && <label className="search">
              <Icon name="search" /><input aria-label="搜索主播" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索主播" />
            </label>}
            <button disabled={!roster.name || !shifts || !!data.busy || data.running} title="导出选定时段内的日、周、月、各店明细和兼职计费"
              onClick={() => data.exportFile(range, store)}><Icon name="download" />导出报表</button>
          </div>
        </header>
        {!shifts ? <div className="empty">
          <Icon name="chart" />
          <h2>{!roster.name ? data.busy ? '正在读取排班' : '先添加排班表' : '此时段没有排班'}</h2>
          <p>{roster.name ? '请更换统计日期或店铺，或检查最新排班。' : '添加排班和小时明细后，这里会显示每位主播的业绩。'}</p>
          <button onClick={open}>管理数据来源</button>
        </div> : tab === '直播间' ? <StoreTable {...selection} />
          : tab === '兼职计费' ? <PartTable {...selection} />
          : results.length ? <HostTable people={results} />
            : <div className="empty"><h2>没有匹配的主播</h2><button onClick={() => setQuery('')}>清除搜索</button></div>}
        <footer className="note">ROI = 匹配时段的总成交 ÷ 总消耗。跨夜班按开播日归属，消耗为零时显示 —。{range.end === today && ' 当天数据截至采集时，当前小时仍会变化。'}</footer>
      </section>
    </main>
    {sources && <Sources data={data} range={range} future={future} close={() => setSources(false)} />}
  </div>
}
