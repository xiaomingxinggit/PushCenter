import { useState, type FormEvent } from 'react'
import { clean } from '../../center/common.ts'
import { useOperations } from './session.tsx'
import {
  defaultHighlights, highlightColor, metricLabels, parseHighlights,
  type DouyinHighlights, type HighlightMetric, type HighlightRule,
} from './highlights.ts'
import './highlight-settings.css'

const metrics=Object.keys(metricLabels) as HighlightMetric[]

function RuleEditor({metric,settings,update}:{
  metric:HighlightMetric
  settings:DouyinHighlights
  update:(patch:Partial<HighlightRule>)=>void
}) {
  const label=metricLabels[metric]
  const rule=settings.rules[metric]
  const higher=rule.better==='higher'
  const fixed=rule.mode==='value'
  const unit=metric.toLowerCase().endsWith('roi')?'倍':'元'
  const examples=fixed?[rule.good,rule.bad]:[112,92]
  const limits=[['good','好'],['bad','差']] as const
  return <div className="dy-rule dy-rule-grid" role="group" aria-label={label}>
    <label className="dy-rule-name">
      <input type="checkbox" checked={rule.enabled} onChange={e=>update({enabled:e.target.checked})}/>
      {label}
    </label>
    <select aria-label={label+'判断方式'} value={rule.mode}
      onChange={e=>update({mode:e.target.value as HighlightRule['mode']})}>
      <option value="change">较上期变化</option>
      <option value="value">固定数值</option>
    </select>
    <select aria-label={label+'判断方向'} value={rule.better}
      onChange={e=>update({better:e.target.value as HighlightRule['better']})}>
      <option value="higher">越高越好</option>
      <option value="lower">越低越好</option>
    </select>
    <div className="dy-rule-colors">
      {limits.map(([key,text])=><label key={key}>{text}
        <input type="color" aria-label={label+text+'的颜色'} value={rule[`${key}Color`]}
          onChange={e=>update({[key+'Color']:e.target.value})}/>
      </label>)}
    </div>
    <div className="dy-rule-preview" aria-label={label+'效果预览'}>
      {examples.map((value,i)=><b key={i} style={{color:highlightColor(settings,metric,value,100)}}>
        {fixed ? value??'—' : i===0?'↑ 112':'↓ 92'}
      </b>)}
    </div>
    {fixed && <div className="dy-rule-limits">
      {limits.map(([key,text])=><label key={key}>
        {text} {(key==='good')===higher?'≥':'≤'}
        <input aria-label={label+text+'的阈值（'+unit+'）'} type="number" inputMode="decimal" step="any" min="0" required
          value={rule[key]??''} onChange={e=>update({[key]:e.target.value===''?null:e.target.valueAsNumber})}/>
        {unit}
      </label>)}
      <small>两个阈值之间不高亮</small>
    </div>}
  </div>
}

export function HighlightSettings() {
  const {highlights,saveHighlights,highlightsLoading,highlightsError,refresh}=useOperations()
  const [draft,setDraft]=useState<DouyinHighlights>()
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const settings=draft??highlights

  function edit(value:DouyinHighlights) {
    setDraft(value)
    setSaved(false)
    setError('')
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !draft) return
    setSaving(true)
    setError('')
    try {
      await saveHighlights(parseHighlights(draft))
      setDraft(undefined)
      setSaved(true)
    } catch(e) {
      setError(e instanceof Error?clean(e.message):'指标高亮设置保存失败，请重试。')
    } finally { setSaving(false) }
  }

  if (highlightsLoading) return <p role="status">正在读取高亮设置…</p>
  if (highlightsError) return <p role="alert">{clean(highlightsError)}
    <button type="button" className="plain" onClick={refresh}>重新读取</button>
  </p>
  return <form className="dy-highlights" onSubmit={submit} aria-label="指标高亮">
    <fieldset disabled={saving}>
      <div className="dy-rule-bar">
        <label><input className="pref-toggle" type="checkbox" checked={settings.enabled}
          onChange={e=>edit({...settings,enabled:e.target.checked})}/>启用指标高亮</label>
        <button type="button" className="plain" title="所有指标改为较上期变化，上涨红色，下跌绿色"
          onClick={()=>edit({...defaultHighlights,enabled:true})}>一键红涨绿跌</button>
      </div>
      <div className="dy-rule-header dy-rule-grid" aria-hidden="true">
        <span>指标</span><span>判断方式</span><span>判断方向</span><span>高亮颜色</span><span>效果预览</span>
      </div>
      {metrics.map(metric=><RuleEditor key={metric} metric={metric} settings={settings}
        update={patch=>edit({...settings,rules:{...settings.rules,[metric]:{...settings.rules[metric],...patch}}})}/>)}
      <div className="dy-rule-actions">
        <small role="status">{saving?'正在保存…':saved?'高亮设置已保存':draft?'有未保存的更改':''}</small>
        <button type="button" onClick={()=>edit(defaultHighlights)}>恢复默认</button>
        <button type="submit" disabled={!draft} className="primary">保存设置</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </form>
}
