// 仅记录成交概览和首页收支的公开指标代码。模拟三家店的值和展示勾选，独立于采集器实现。
const groups = {
  交易指标: 'income_amt pay_amt pay_qc_plat_coupon_amt pay_plat_cost_amt author_subsidy_amt deposit_pay_amt pay_cnt pay_combo_cnt per_usr_pay_amt per_pay_combo_price pay_ucnt net_income_amt net_pay_cnt ship_amt payin3d_pay_ship_amt_rate ad_income_amt ad_income_amt_ratio',
  结算指标: 'settlement_amt_pay_time settlement_amt_pay_time_7d settlement_amt_pay_time_14d settlement_amt refunded_pay_amt_pay_time refund_pay_qc_plat_coupon_amt_pay_time refund_pay_plat_cost_amt_pay_time refund_author_subsidy_amt_pay_amt',
  '退款/支出指标': 'refund_amt_pay_time rfndsuc_amt_pay_time refund_amt_rate saling_refund_amt_rate_pay_time ship_refund_amt_rate_pay_time received_refund_amt_rate_pay_time received_return_good_amt_rate_pay_time refund_order_cnt_pay_time refund_amt rfndsuc_amt refund_order_cnt refund_amt_one_hour_pay_time refund_order_cnt_one_hour_pay_time refund_amt_ratio_one_hour_pay_time ad_costed_amt ad_cost ad_expense_ratio_without_refund overall_ad_expense_ratio_without_refund ad_costed_efficiency_ratio_without_refund ad_cost_efficiency_ratio_without_refund shop_targeted_efficiency_ratio_without_refund shop_bound_efficiency_ratio_without_refund',
  流量指标: 'product_show_ucnt product_click_ucnt product_show_click_ucnt_ratio product_click_pay_ucnt_ratio product_show_pay_ucnt_ratio product_show_cnt product_click_cnt product_show_click_cnt_ratio product_click_pay_cnt_ratio product_show_pay_cnt_ratio gpm',
}
const labels = {
  income_amt:'成交金额', net_income_amt:'净成交金额', ad_cost:'投放消耗（店铺绑定）', ad_costed_amt:'投放消耗（店铺被投）',
  ad_expense_ratio_without_refund:'投放费比（剔除退款、店铺绑定）', overall_ad_expense_ratio_without_refund:'综合费比（剔除退款、店铺绑定）',
  gpm:'千次曝光用户支付金额',
}
const indicators=Object.entries(groups).flatMap(([group,keys])=>keys.split(' ').map(key=>({
  key,group,label:labels[key]??key,
  unit:/cnt|efficiency/.test(key) && !key.endsWith('_ratio') ? 'number' : /ratio|rate/.test(key) ? 'ratio' : 'price',
})))
function config() {
  return {st:0,data:{selected_index_list:['income_amt'],index_group_list:Object.keys(groups).map(group=>({
    group_name:group,index_list:[],index_group_list:[{group_name:'全选',index_list:indicators.filter(v=>v.group===group)
      .map(({key,label,unit})=>({index_code:key,index_name:label,index_unit:unit,is_selected:key==='income_amt'}))}],
  }))}}
}
function card(index=0) {
  const row={}
  for (const {key,unit} of indicators) {
    const value=key.includes('efficiency')?2.75:unit==='ratio'?0.1:key==='ad_cost'?300+index:100+index
    const code={price:3,ratio:4,number:5}[unit]
    row[key]={index_value:{value:{unit:code,value},last_value:{unit:code,value:0}}}
  }
  return {st:0,data:{module_data:{homepage_core_index:{compass_general_multi_index_card_value:{data:[row]}}}}}
}
function summary(incomeCents=100,commissionCents=17) {
  const money=value=>({index_value:{value:{unit:3,value}}})
  const row={income_amt:money(incomeCents),real_commission:money(commissionCents),shop_serv_amt:money(29)}
  return {st:0,data:{module_data:{homepage_core_index:{compass_general_multi_index_card_value:{data:[row]}}}}}
}
function segments(values) {
  return Object.fromEntries(['live','video','card','partnerLive','partnerVideo','partnerCard','allLive','allVideo','allCard'].map((key,i)=>[key,{
    current:{...values,ad_cost:11+i,income_amt:101+i},previous:{...values,ad_cost:i,income_amt:51+i},
  }]))
}
module.exports={config,card,summary,indicators,segments}
