import { useEffect, useMemo, useState } from 'react'
import { useHostData } from '../modules/host-performance/session.tsx'
import { useOperations } from '../modules/operations/session.tsx'
import { usePdd } from '../modules/pdd/session.tsx'
import { useVideo } from '../modules/video/session.tsx'
import { videoSource } from '../modules/video/model.ts'
import type { Scope } from './attachments.ts'
import type { Catalog } from './catalog.ts'
import { addDays, calendarDays, clean, intervalLabel, periodRange, todayShanghai, validDay, type Range } from './common.ts'
import { Icon } from './Icon.tsx'
import { manualRangeError } from './manual.ts'
import { stores } from './shops.ts'
import './manual.css'

const descriptions = {
  studio: '采集三店千川小时明细，沿用本机排班。今天只采集已产生的数据。',
  shop: '逐日采集三店成交概览，与抖音每日数据共用归档。',
  douyin: '逐日采集三店成交和分渠道明细，同时更新运营汇总。',
  video: '逐日采集各千川账户的推商品卡和推直播间素材榜单。',
  pdd: '逐日采集已配置店铺的交易、售后、商品和推广数据。',
}

// 只标记当前来源的单日数据，整周或整月的汇总不能替代日归档。
function useArchivedDays(scope?: Scope) {
  const host = useHostData()
  const ops = useOperations()
  const video = useVideo()
  const pdd = usePdd()
  const days = useMemo(() => {
    if (!scope) return new Set<string>()
    if (scope === 'studio') {
      const shops = new Map<string, Set<string>>()
      for (const {date, store} of host.archive.hours) {
        if (!shops.has(date)) shops.set(date, new Set())
        shops.get(date)!.add(store)
      }
      return new Set([...shops].filter(([,names]) => names.size === stores.length).map(([day]) => day))
    }
    const batches = scope === 'video' ? video.batches.filter(b => b.source === videoSource)
      : scope === 'pdd' ? pdd.batches
      : scope === 'douyin' ? ops.batches.filter(b => b.shops.every(row => row.segments)) : ops.batches
    return new Set(batches.filter(b => b.start === b.end).map(b => b.start))
  }, [scope, host.archive.hours, ops.batches, video.batches, pdd.batches])
  const source = scope === 'video' ? video : scope === 'pdd' ? pdd : ops
  const busy = scope === 'studio' ? host.pending || !!host.busy : source.busy || source.loading
  const job = source.job
  const failed = scope !== 'studio' && (job?.state === 'failed' || job?.state === 'stopped') &&
    job.range?.start === job.range?.end ? job.range?.start : undefined
  return { days, busy, failed }
}

function Calendar({ month, setMonth, range, max, archived, pick, busy }: {
  month:string; setMonth:(day:string)=>void; range:Range; max:string; archived:Set<string>
  pick:(day:string)=>void; busy:boolean
}) {
  const {start,end} = periodRange(month, 'month')
  const offset = (new Date(start).getUTCDay() + 6) % 7
  return <section className="manual-calendar" aria-label="采集日历">
    <header>
      <h2 aria-live="polite">{start.slice(0,4)} 年 {Number(start.slice(5,7))} 月</h2>
      <div>
        <button className="plain square" aria-label="上个月" disabled={start <= '2000-01-01'}
          onClick={() => setMonth(addDays(start,-1))}><Icon name="left"/></button>
        <button className="plain" onClick={() => setMonth(todayShanghai())}>本月</button>
        <button className="plain square" aria-label="下个月" disabled={end >= max}
          onClick={() => setMonth(addDays(end,1))}><Icon name="right"/></button>
      </div>
    </header>
    <div className="manual-grid">
      {Array.from('一二三四五六日', name => <span key={name} aria-hidden="true">{name}</span>)}
      {calendarDays({start,end}).map((day,index) => {
        const saved = archived.has(day)
        const edge = day === range.start || day === range.end
        const selected = edge || (day > range.start && day < range.end)
        return <button key={day} aria-pressed={selected} disabled={day > max || busy}
          className={edge ? 'is-edge' : undefined} style={index === 0 ? {gridColumnStart:offset+1} : undefined}
          aria-label={day + (saved ? ' 已归档' : '')} onClick={() => pick(day)}>
          {Number(day.slice(8))}{saved && <Icon name="check"/>}
        </button>
      })}
    </div>
    <footer><span><Icon name="check"/>已归档</span><span>选中日期</span></footer>
  </section>
}

type Props = {
  catalog:Catalog; active:boolean; scope:Scope; setScope:(scope:Scope)=>void
  preview:(key:string, day:string)=>void
}

// 跟随自动化会切到浏览器，返回时保留手动日期，与推送模板的日期分开。
export function ManualCollection({ catalog, active, scope, setScope, preview }: Props) {
  const [multiple,setMultiple] = useState(false)
  const [range,setRange] = useState(() => {
    const day = addDays(todayShanghai(),-1)
    return {start:day,end:day}
  })
  const [month,setMonth] = useState(range.start)
  const [today,setToday] = useState(() => todayShanghai())
  const { days, busy, failed } = useArchivedDays(active ? scope : undefined)
  useEffect(() => {
    if (!active) return
    setToday(todayShanghai())
    const timer = window.setInterval(() => setToday(todayShanghai()), 30000)
    return () => window.clearInterval(timer)
  }, [active])
  if (!active || !catalog.Collection) return null
  const yesterday = addDays(today,-1)
  const max = scope === 'studio' ? today : yesterday
  const dates = manualRangeError(range, today, scope === 'studio') ? [] : calendarDays(range)
  const saved = dates.filter(day => days.has(day)).length
  const sources = catalog.templates.filter(item => item.template.period === 'day' && item.template.scope)
  const item = sources.find(row => row.template.scope === scope)
  function change(next: Range, focus: string) {
    setRange(next)
    if (validDay(focus) && focus >= '2000-01-01' && focus <= today) setMonth(focus)
  }
  function pick(day:string) {
    if (!multiple) change({start:day,end:day},day)
    else if (range.end || !range.start) change({start:day,end:''},day)
    else change(day < range.start ? {start:day,end:range.start} : {...range,end:day},day)
  }
  function preset(count:number) {
    setMultiple(count > 1)
    change({start:addDays(yesterday,1-count),end:yesterday},yesterday)
  }
  return <main className="wrap manual-page">
    <header>
      <h1>手动采集</h1>
      <p>按北京时间选择日期，单次最多 31 天。数据保存在本机，不会自动推送。</p>
    </header>
    <section className="manual-form" aria-label="采集设置">
      <div className="manual-source">
        <label htmlFor="manual-source">采集内容</label>
        <select id="manual-source" value={scope} onChange={e => setScope(e.target.value as Scope)}>
          {sources.map(({module,template}) => <option key={module.id} value={template.scope}>{clean(module.name)}</option>)}
        </select>
      </div>
      <p>{descriptions[scope]}</p>
      <fieldset disabled={busy} aria-label="选择日期">
        <div className="segmented" role="group" aria-label="采集方式">
          <button aria-pressed={!multiple} onClick={() => {
            setMultiple(false)
            change({start:range.start,end:range.start},range.start)
          }}>单日</button>
          <button aria-pressed={multiple} onClick={() => setMultiple(true)}>日期范围</button>
        </div>
        <div className="manual-dates">
          <label>{multiple ? '开始日期' : '采集日期'}
            <input type="date" min="2000-01-01" max={max} value={range.start} required
              onChange={({target:{value}}) => change({start:value,end:multiple ? range.end : value},value)} />
          </label>
          {multiple && <label>结束日期
            <input type="date" min="2000-01-01" max={max} value={range.end} required
              onChange={({target:{value}}) => change({...range,end:value},value)} />
          </label>}
        </div>
        <div className="manual-presets">
          <button className="plain" onClick={() => preset(1)}>昨天</button>
          {[7,30].map(n => <button key={n} className="plain" onClick={() => preset(n)}>近 {n} 天</button>)}
        </div>
      </fieldset>
      <div className="manual-summary">
        {dates.length > 0 && <><strong>{intervalLabel(range)}</strong>
          <p>{dates.length > 1 && '共 '+dates.length+' 天，'}
            {saved ? saved+' 天已有归档，采集成功后会更新。' : '所选日期暂无归档。'}</p></>}
      </div>
      <catalog.Collection scope={scope} manualRange={range}/>
      {item && !busy && dates.length === 1 && saved === 1 && failed !== range.start &&
        <button className="plain" onClick={() => preview(item.key,range.start)}>预览日报<Icon name="arrow"/></button>}
    </section>
    <Calendar month={month} setMonth={setMonth} range={range} max={max} archived={days} pick={pick} busy={busy}/>
  </main>
}
