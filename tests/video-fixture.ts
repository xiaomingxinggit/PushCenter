import example from '../electron/collector/shops.example.json' with {type:'json'}
import type { Range } from '../src/center/common.ts'

export const videoShops=example.shops.map((shop,i)=>({...shop,compassId:String(1800+i)}))

export function videoBatch(range:Range,shops=videoShops) {
  return {source:'qianchuan_product_live_video',...range,collectedAt:'2026-09-02T01:30:00.000Z',
    accounts:shops.flatMap(({name:shop,liveName})=>[...new Set([shop,liveName])].map(name=>({shop,name})))
      .map((target,i)=>({...target,accountId:String(800+i),
        materials:Array.from({length:5},(_,rank)=>({
          materialId:'987654321000000000'+rank, title:'示例视频 '+(rank+1), spendFen:120034+i*100-rank*1000,
        })),
        liveMaterials:Array.from({length:5},(_,rank)=>({
          materialId:'987654321000000000'+(4-rank), title:'示例视频 '+(5-rank), spendFen:85642+i*100-rank*1000,
        })),
      }))}
}

export function legacyVideoBatch(range:Range) {
  const batch=videoBatch(range)
  return {...batch,source:'qianchuan_product_video',collectedAt:'2026-09-01T01:30:00.000Z',
    accounts:batch.accounts.map(({liveMaterials,...account})=>account)}
}
