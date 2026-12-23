import { useState } from 'react'
import { money, shortStore } from '../host-performance/display.ts'
import { count, percent } from './display.ts'
import { scopeKeys, tradeScopes, type Batch, type Indicator, type TradeScope } from './model.ts'

type Shops = Batch['shops']
type Side = 'current' | 'previous'
const format = {price:money,ratio:percent,number:count}

function indicatorGroups(shops: Shops) {
  const fields = new Map<string,Indicator>()
  for (const shop of shops) for (const field of shop.indicators) fields.set(field.key,field)
  const groups = new Map<string,Indicator[]>()
  for (const field of fields.values()) {
    if (!groups.has(field.group)) groups.set(field.group,[])
    groups.get(field.group)!.push(field)
  }
  return {fields,groups}
}

function ShopHeader({shops,title}: {shops:Shops; title:string}) {
  return <thead><tr><th scope="col">{title}</th>
    {shops.map(({shop}) => <th scope="col" key={shop}>{shortStore(shop)}</th>)}
  </tr></thead>
}

function cells(shops: Shops, scope: TradeScope, side: Side, field: Indicator) {
  return shops.map(row => {
    const values = scope === 'all' ? row : row.segments?.[scope]
    return <td key={row.shop}>{format[field.unit](values?.[side][field.key] ?? null)}</td>
  })
}

function IndicatorTables({shops,groups,scope,side}: {
  shops:Shops; groups:Map<string,Indicator[]>; scope:TradeScope; side:Side
}) {
  return [...groups].map(([group,items]) => <div key={group} className="ops-table-wrap">
    <table>
      <caption>{group}</caption>
      <ShopHeader shops={shops} title="指标" />
      <tbody>{items.map(field => <tr key={field.key}>
        <th scope="row">{field.label}</th>
        {cells(shops,scope,side,field)}
      </tr>)}</tbody>
    </table>
  </div>)
}

export function AllIndicators({shops}: Pick<Batch,'shops'>) {
  const {fields,groups} = indicatorGroups(shops)
  return <details className="ops-fields ops-overview">
    <summary>查看成交概览全部指标（{fields.size} 项）</summary>
    <p>全店　载体不限　投放时段不限　全部终端</p>
    <IndicatorTables shops={shops} groups={groups} scope="all" side="current" />
  </details>
}

export function DailyIndicators({shops}: Pick<Batch,'shops'>) {
  const [scope,setScope] = useState<TradeScope>('all')
  const [side,setSide] = useState<Side>('current')
  const [metric,setMetric] = useState('ad_cost')
  const {fields,groups} = indicatorGroups(shops)
  const field = fields.get(metric) ?? fields.get('ad_cost')!
  return <>
    <section className="ops-fields ops-overview daily-comparison">
      <div className="daily-controls">
        <h2>分组对比</h2>
        <select aria-label="对比指标" value={field.key} onChange={e => setMetric(e.target.value)}>
          {[...groups].map(([group,items]) => <optgroup key={group} label={group}>
            {items.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
          </optgroup>)}
        </select>
        <div className="segmented" role="group" aria-label="查看期间">
          <button aria-pressed={side==='current'} onClick={()=>setSide('current')}>本期</button>
          <button aria-pressed={side==='previous'} onClick={()=>setSide('previous')}>上期</button>
        </div>
      </div>
      <div className="ops-table-wrap">
        <table aria-label="分组对比">
          <ShopHeader shops={shops} title="售卖类型 / 载体" />
          <tbody>{scopeKeys.map(key => <tr key={key}>
            <th scope="row"><button aria-pressed={key===scope}
              aria-controls="daily-details" onClick={()=>setScope(key)}>{tradeScopes[key].label}</button></th>
            {cells(shops,key,side,field)}
          </tr>)}</tbody>
        </table>
      </div>
      <p>选择分组查看下方明细。全店不限含图文等其他载体，全店各载体分别取自罗盘。</p>
    </section>
    <section id="daily-details" className="ops-fields ops-overview daily-indicators">
      <h2 aria-live="polite">{tradeScopes[scope].label}　{side==='current'?'本期':'上期'}全部指标（{fields.size} 项）</h2>
      <IndicatorTables shops={shops} groups={groups} scope={scope} side={side} />
    </section>
  </>
}
