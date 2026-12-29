import { comparison } from './display.ts'

export const metricLabels={
  gmv:'成交金额',gsv:'净成交（GSV）',ad:'消耗',estimatedCommission:'预估达人佣金',
  roi:'成交 ROI',netRoi:'净成交 ROI',marketingRoi:'综合营销 ROI',
} as const
export type HighlightMetric=keyof typeof metricLabels
export type HighlightRule={
  enabled:boolean
  mode:'change'|'value'
  better:'higher'|'lower'
  good:number|null
  bad:number|null
  goodColor:string
  badColor:string
}
export type DouyinHighlights={enabled:boolean;rules:Record<HighlightMetric,HighlightRule>}

const metrics=Object.keys(metricLabels) as HighlightMetric[]
export const defaultHighlights:DouyinHighlights={
  enabled:false,
  rules:Object.fromEntries(metrics.map(key=>[key,{
    enabled:true,mode:'change',better:'higher',good:null,bad:null,goodColor:'#b53528',badColor:'#087553',
  }])) as DouyinHighlights['rules'],
}

const isLimit=(n:unknown)=>n===null || (typeof n==='number' && Number.isFinite(n) && n>=0)
const isColor=(s:unknown)=>typeof s==='string' && /^#[\da-f]{6}$/i.test(s)

export function parseHighlights(input:unknown):DouyinHighlights{
  const {enabled,rules}=(input??{}) as DouyinHighlights
  if(typeof enabled!=='boolean'||!rules||typeof rules!=='object')throw new Error('抖音指标设置格式不正确。')
  const result={} as DouyinHighlights['rules']
  for(const key of metrics){
    const row=rules[key], label=metricLabels[key]
    if(!row || typeof row.enabled!=='boolean' || !['change','value'].includes(row.mode) ||
      !['higher','lower'].includes(row.better) || !isColor(row.goodColor) || !isColor(row.badColor)){
      throw new Error('请检查「'+label+'」的高亮规则和颜色。')
    }
    const {mode,better,good,bad,goodColor,badColor}=row
    if(!isLimit(good)||!isLimit(bad))throw new Error('「'+label+'」的阈值须为非负数。')
    if(mode==='value'){
      if(good===null||bad===null)throw new Error('请填写「'+label+'」的好、差两个阈值。')
      if(better==='higher'?good<=bad:good>=bad){
        throw new Error('「'+label+'」的好值应'+(better==='higher'?'大于':'小于')+'差值。')
      }
    }
    result[key]={enabled:row.enabled,mode,better,good,bad,goodColor,badColor}
  }
  return {enabled,rules:result}
}

export function highlightColor(settings:DouyinHighlights,metric:HighlightMetric,value:number|null,base?:number|null){
  const rule=settings.rules[metric]
  if(!settings.enabled||!rule.enabled||value===null||!Number.isFinite(value))return
  const higher=rule.better==='higher'
  if(rule.mode==='change'){
    // 与报表箭头共用舍入和缺值规则，避免“持平”或无比较基数时出现颜色。
    const arrow=comparison(value,base??null)[0]
    if(arrow!=='↑'&&arrow!=='↓')return
    return (arrow==='↑')===higher ? rule.goodColor : rule.badColor
  }
  if(rule.good===null||rule.bad===null)return
  if(higher?value>=rule.good:value<=rule.good)return rule.goodColor
  if(higher?value<=rule.bad:value>=rule.bad)return rule.badColor
}

export function highlightStyle(settings:DouyinHighlights|undefined,metric:HighlightMetric,value:number|null,base?:number|null){
  const color=settings&&highlightColor(settings,metric,value,base)
  return color?{color}:undefined
}
