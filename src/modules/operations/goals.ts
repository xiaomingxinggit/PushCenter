// 三店合计的月目标。净成交金额以元输入，ROI 采用综合营销口径。
export type DouyinGoal = { month:string; gsv:number; roi:number }

function validTarget(value:number) {
  if (!Number.isFinite(value) || value<=0) return false
  const scaled=Math.round(value*100)
  return Number.isSafeInteger(scaled) && scaled/100===value
}

export function parseDouyinGoal(input:unknown):DouyinGoal {
  const {month,gsv,roi}=(input??{}) as DouyinGoal
  if (typeof month!=='string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('请选择有效的目标月份。')
  }
  if (!validTarget(gsv)) throw new Error('净成交金额目标须大于 0，最多保留两位小数。')
  if (!validTarget(roi)) throw new Error('综合营销 ROI 目标须大于 0，最多保留两位小数。')
  return {month,gsv,roi}
}

type MarketingTotals={gsv:number|null;ad:number|null;estimatedCommission:number|null}

// 先合计三店和整个期间的金额再相除，不平均各店或各天的 ROI。
export function marketingRoi(totals:MarketingTotals|null) {
  if (!totals || totals.gsv===null || totals.ad===null || totals.estimatedCommission==null) return null
  const cents=Math.round(totals.ad*100)+Math.round(totals.estimatedCommission*100)
  return cents>0 ? Math.round(totals.gsv*100)/cents : null
}
