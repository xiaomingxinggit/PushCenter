import example from '../../electron/collector/shops.example.json' with { type:'json' }

export type ShopLabel = { name:string; label:string }

// 静态预览和测试默认使用示例。运行时只向渲染进程提供店名及简称。
export const shopNames:string[] = []
export const stores:string[] = []
const labels=new Map<string,string>()
export function setShopLabels(rows:ShopLabel[]) {
  if (!Array.isArray(rows) || rows.length!==3 || rows.some(r=>!r?.name || !r.label)) throw new Error('三店配置无效。')
  const names=rows.map(row=>row.name)
  shopNames.splice(0,shopNames.length,...names)
  // 沿用直播间模块的店铺顺序，防止旧归档、导入选择和报表位置错位。
  stores.splice(0,stores.length,names[1],names[0],names[2])
  labels.clear()
  for (const {name,label} of rows) labels.set(name,label)
}
setShopLabels(example.shops)
export const shortStore=(name:string)=>labels.get(name) ?? name
export const shopLabels=()=>shopNames.map(name=>({name,label:shortStore(name)}))
