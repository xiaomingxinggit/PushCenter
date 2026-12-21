import example from '../../../electron/collector/shops.example.json' with {type:'json'}
import schema from '../../../electron/collector/video-schema.json' with {type:'json'}
import { clean, periodRange, periods, todayShanghai, validDay, type Range } from '../../center/common.ts'

export const videoSource=schema.source
export const videoLimit=schema.limit
export type Material={materialId:string; title:string; spendFen:number}
// 旧版归档只含商品卡。缺少直播榜与已采集但无消耗的空榜必须区分。
export type VideoAccount={shop:string; name:string; accountId:string; materials:Material[]; liveMaterials?:Material[]}
export type VideoBatch=Range & {source:string; collectedAt:string; accounts:VideoAccount[]}

export function videoTargets(shops=example.shops) {
  return shops.flatMap(({name:shop,compassId:shopId,liveName})=>
    [...new Set([shop,liveName])].map(name=>({shop,shopId,name})))
}
export type VideoTarget=ReturnType<typeof videoTargets>[number]

function parseMaterials(rows:Material[]|undefined) {
  const invalid=new Error('素材榜单缺失、重复或消耗排序不符，请重新采集。')
  if (!Array.isArray(rows) || rows.length>videoLimit) throw invalid
  const ids=new Set<string>()
  let previous:Material|undefined
  return rows.map(item=>{
    if (!item || typeof item.materialId!=='string' || !/^\d{1,32}$/.test(item.materialId) ||
        ids.has(item.materialId) || typeof item.title!=='string' || item.title.length>2048 ||
        !Number.isSafeInteger(item.spendFen) || item.spendFen<=0) throw invalid
    const {materialId,spendFen}=item
    if (previous && (spendFen>previous.spendFen ||
        (spendFen===previous.spendFen && previous.materialId.localeCompare(materialId)>0))) throw invalid
    ids.add(materialId)
    previous=item
    return {materialId,title:clean(item.title)||'未命名素材',spendFen}
  })
}

export function parseVideoArchive(raw:unknown,expected?:Range,targets=videoTargets()):VideoBatch {
  const {source,start,end,collectedAt,accounts}=(raw??{}) as VideoBatch
  if (source!==videoSource && source!==schema.legacySource) throw new Error('仅支持千川视频素材归档。')
  if (typeof start!=='string' || typeof end!=='string' || !validDay(start) || !validDay(end) ||
      !periods.some(period=>{
        const range=periodRange(start,period)
        return range.start===start && range.end===end
      }) || (expected && (start!==expected.start || end!==expected.end)) ||
      typeof collectedAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(collectedAt) ||
      !Number.isFinite(Date.parse(collectedAt)) || Date.parse(collectedAt)>Date.now() ||
      end>=todayShanghai(new Date(collectedAt))) throw new Error('视频组归档日期与完整统计周期不符。')
  const invalid=new Error('千川账户不完整或与配置不符，请核对后重新采集。')
  if (!targets.length || !Array.isArray(accounts) || accounts.length!==targets.length) throw invalid
  const ids=new Set<string>()
  return {source,start,end,collectedAt,accounts:targets.map(({name,shop})=>{
    const account=accounts.find(a=>a?.name===name && a.shop===shop)
    if (!account || typeof account.accountId!=='string' || !/^\d{1,32}$/.test(account.accountId) ||
        ids.has(account.accountId)) throw invalid
    ids.add(account.accountId)
    const result:VideoAccount={shop,name,accountId:account.accountId,materials:parseMaterials(account.materials)}
    if (source===videoSource) result.liveMaterials=parseMaterials(account.liveMaterials)
    return result
  })}
}

export function parseVideoBatch(raw:unknown,expected?:Range,targets=videoTargets()):VideoBatch {
  const batch=parseVideoArchive(raw,expected,targets)
  if (batch.source!==videoSource) throw new Error('旧版归档缺少推直播间榜单，请重新采集。')
  return batch
}
