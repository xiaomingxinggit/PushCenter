// 拼多多商品明细、推广概览的字段口径（均由已登录后台的只读接口返回）。
import type {Range} from '../../src/center/common.ts'
import type {PddGoods,PddGoodsRow,PddMetric,PddPromotionMetric} from '../../src/modules/pdd/model.ts'
import {tradeQuery} from './pdd-api.ts'

export const pddGoodsPageSize=50

// 商品数据「商品明细」勾选全部 11 项时的列顺序与接口字段。最后一项在页面列配置中被渲染为流量损失指数。
export const pddGoodsFields=[
  ['goodsUv','商品访客数','goodsUvPpr'], ['goodsPv','商品浏览量','goodsPvPpr'],
  ['payOrdrAmt','成交金额','payOrdrAmtPpr'], ['payOrdrGoodsQty','成交件数','payOrdrGoodsQtyPpr'],
  ['payOrdrCnt','成交订单数','payOrdrCntPpr'], ['payOrdrUsrCnt','成交买家数','payOrdrUsrCntPpr'],
  ['goodsVcr','成交转化率','goodsVcrPpr'], ['goodsFavCnt','商品收藏用户数','goodsFavCntPpr'],
  ['ordrVstrRto','下单率','ordrVstrRtoPpr'], ['payOrdrRto','成交率','payOrdrRtoPpr'],
  ['imprUsrCnt','流量损失指数','imprUsrCntPpr'],
] as const

export type PddGoodsQuery={startDate:string;endDate:string;queryType:number;sortCol:number;sortType:number;pageSize:number;pageNum:number;actVs:number;crawlerInfo:string}

export function goodsQuery(range:Range,pageNum:number,crawlerInfo:string,sortCol=8,sortType=1):PddGoodsQuery {
  const query=tradeQuery(range)
  return {startDate:range.start,endDate:range.end,queryType:query.queryType,sortCol,sortType,
    pageSize:pddGoodsPageSize,pageNum,actVs:1,crawlerInfo}
}

function valueText(value:unknown):string|undefined {
  if (typeof value==='string' && value.trim()) return value.trim()
  if (typeof value==='number' && Number.isFinite(value)) return String(value)
}

function percentChange(value:unknown):string|undefined {
  const n=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN
  if (!Number.isFinite(n)) return
  if (n===0) return '持平'
  return (n>0?'↑ ':'↓ ')+(Math.abs(n)*100).toFixed(2)+'%'
}

// 数据来自 queryGoodsDetailVOListV2ForMMS 的 goodsDetailList 行；按 成交金额 倒序由请求 sortCol=8,sortType=1 指定。
export function buildPddGoodsMetrics(row:unknown):PddMetric[] {
  if (!row || typeof row!=='object' || Array.isArray(row)) throw new Error('拼多多商品明细行无效。')
  const data=row as Record<string,unknown>
  return pddGoodsFields.map(([key,label,pprKey])=>{
    const value=valueText(data[key])
    if (value===undefined) throw new Error('拼多多商品明细缺少指标：'+label+'。')
    const change=percentChange(data[pprKey])
    return {label,value,...(change===undefined?{}:{change})}
  })
}

export function buildPddGoods(total:unknown,list:unknown):PddGoods {
  if (!Number.isSafeInteger(total) || (total as number)<0) throw new Error('拼多多商品总数无效。')
  if (!Array.isArray(list)) throw new Error('拼多多商品明细列表无效。')
  const seen=new Set<string>()
  const rows:PddGoodsRow[]=list.map(item=>{
    if (!item || typeof item!=='object') throw new Error('拼多多商品明细行无效。')
    const data=item as Record<string,unknown>
    const goodsId=data.goodsId===undefined||data.goodsId===null?'':String(data.goodsId)
    if (!/^[0-9]{1,32}$/.test(goodsId) || seen.has(goodsId)) throw new Error('拼多多商品编号无效或重复。')
    seen.add(goodsId)
    const name=valueText(data.goodsName)
    if (!name) throw new Error('拼多多商品名称无效。')
    return {goodsId,name,metrics:buildPddGoodsMetrics(data)}
  })
  return {total:total as number,rows}
}

// sumReport 字段顺序：和页面 queryReportCustomConfig 的 defaultSortedDataItem 一致。
export const pddPromotionFields=[
  ['spend','花费(元)','总花费数据'], ['netGmv','净交易额(元)','净成交数据'],
  ['orderSpendNetRoi','净实际投产比','净成交数据'], ['netOrderNum','净成交笔数','净成交数据'],
  ['gmv','交易额(元)','原始成交数据'], ['orderSpendRoiUnified','实际投产比','原始成交数据'],
  ['orderSpendNetCostPerOrder','每笔净成交花费(元)','净成交数据'], ['netGmvRate','净交易额占比','净成交数据'],
  ['netOrderNumRate','净成交笔数占比','净成交数据'], ['settlementGmv','结算交易额(元)','结算成交数据'],
  ['settlementRoi','结算投产比','结算成交数据'], ['settlementOrder','结算成交笔数','结算成交数据'],
  ['costPerSettlementOrderForDeal','每笔结算成交花费(元)','结算成交数据'], ['settlementGmvRate','交易额结算率','结算成交数据'],
  ['settlementOrderRate','订单结算率','结算成交数据'], ['orderNum','成交笔数','原始成交数据'],
  ['costPerOrder','每笔成交花费(元)','原始成交数据'], ['impression','曝光量','其他数据'],
  ['click','点击量','其他数据'], ['ctr','点击率','其他数据'], ['cvr','点击转化率','其他数据'],
] as const

export function buildPddPromotionMetrics(sumReport:unknown):PddPromotionMetric[] {
  if (!sumReport || typeof sumReport!=='object' || Array.isArray(sumReport)) throw new Error('拼多多推广概览汇总无效。')
  const data=sumReport as Record<string,unknown>
  const metrics=[] as PddPromotionMetric[]
  for (const [key,label,category] of pddPromotionFields) {
    const raw=data[key]
    if (raw===undefined || raw===null) continue
    let value:string|undefined, unit:string|undefined
    if (typeof raw==='object' && !Array.isArray(raw)) {
      const item=raw as {value?:unknown;unit?:unknown}
      value=valueText(item.value)
      unit=typeof item.unit==='string'?item.unit:undefined
    } else value=valueText(raw)
    if (value===undefined) continue
    metrics.push({key,label,category,value,...(unit===undefined?{}:{unit})})
  }
  if (!metrics.length) throw new Error('拼多多推广概览没有可读指标。')
  return metrics
}

export function promotionMetric(metrics:PddPromotionMetric[],key:string) {return metrics.find(item=>item.key===key)}
