// 全部 HTTPS 请求由隔离的测试 Session 就地响应。网页只模拟采集器依赖的登录身份和报表控件。
import trade from './trade-fixture.cjs'
const html = body=>new Response('<!DOCTYPE html><meta charset="utf-8">'+body,{
  headers:{'Content-Type':'text/html;charset=utf-8'},
})

export function mockSite(shop,index,options) {
  const account=String(701+index)
  const plan=String(801+index)
  const detail='/overall-prom/detail?aavid='+account+'&adId='+plan
  const query='/ad/api/data/v1/common/statQuery?reqFrom=compareTrend&aavid='+account+'&adId='+plan
  const identity=()=>'<header class="qc-navigator-account"><span class="shop-name">'+
    (options.wrong===shop.name?'未授权店':shop.liveName)+'</span><span class="shop-name gray">ID: '+account+'</span></header>'
  return async request=>{
    const url=new URL(request.url)
    if (url.host==='sso.douyin.com' && url.pathname==='/authorize') {
      return html('<button onclick="location.href=\'https://qianchuan.jinritemai.com/home?aavid='+account+'\'">授权</button>')
    }
    if (url.host==='fxg.jinritemai.com') {
      if (options.login===shop.name) return html('<div id="captcha_container">需要人工验证</div>')
      if (options.authorize===shop.name) return html('<button onclick="window.open(\'https://sso.douyin.com/authorize\')">巨量千川</button>')
      return html('<button onclick="window.open(\'https://qianchuan.jinritemai.com/home?aavid='+account+'\')">巨量千川</button>')
    }
    if (url.host==='compass.jinritemai.com') {
      if (options.signedOut===shop.name) {
        if (url.pathname==='/shop/business-part') return html('<script>fetch("/ecomauth/loginv1/get_account_info").then(()=>setTimeout(()=>location.replace("/login"),850))</script>')
        if (url.pathname==='/ecomauth/loginv1/get_account_info') return Response.json({st:0,data:{}})
        if (url.pathname==='/login') return html('<h1>登录罗盘</h1>')
      }
      if (url.pathname==='/shop/business-part') return html('<div id="compass-shop-header"><div class="ecom-dropdown-trigger"><b>'+shop.name+
        '</b></div></div><script>fetch("/ecomauth/loginv1/get_account_info")</script>'+
        (options.challenge===shop.name?'<div id="captcha_container">验证页面</div>':''))
      if (url.pathname==='/ecomauth/loginv1/get_account_info') return Response.json({st:0,data:{
        account_name:shop.name,account_id:options.mismatch===shop.name?'9999':shop.compassId,
      }})
      if (request.method!=='GET') return new Response('',{status:405})
      if (url.pathname==='/compass_api/config_center/shop/index_config' &&
          url.searchParams.get('scene_identity')==='trade_shop_trade_overview') return Response.json(trade.config())
      if (url.pathname==='/compass_api/shop/common/trade/core_index_v3' &&
          url.searchParams.get('index_selected')===trade.indicators.map(m=>m.key).join(',')) {
        const result=trade.card(index)
        result.data.shop_id=shop.compassId
        return Response.json(result)
      }
    }
    if (url.host==='qianchuan.jinritemai.com') {
      if (url.pathname==='/home') return html(identity())
      if (url.pathname==='/overall-prom') return html(identity()+
        '<div role="tablist"><span role="tab" aria-selected="true" aria-controls="live">直播</span><span role="tab">商品</span></div>'+
        '<div id="live" role="tabpanel"><table><thead><tr><th>抖音号</th></tr></thead><tbody><tr><td>'+
        '<a target="_blank" href="'+detail+'">'+shop.liveName+'</a></td></tr></tbody></table></div>')
      if (url.pathname==='/overall-prom/detail') return html(identity()+
        '<div class="detailHeader-x"><div class="titleRow-x"><span class="title-x">'+shop.liveName+'</span></div></div>'+
        '<div class="aurora-qc-picker-dropdown"><button onclick="load()">昨天</button></div>'+
        '<script>function load(){fetch("'+query+'",{method:"POST",headers:{"Content-Type":"application/json"},'+
        'body:JSON.stringify({StartTime:"2026-02-01 00:00:00",EndTime:"2026-02-01 23:59:59"})})}</script>')
      if (url.pathname==='/ad/api/data/v1/common/statQuery') {
        const body=await request.json()
        return Response.json({status_code:0,data:{StatsData:{TotalCount:1,Rows:[{
          Dimensions:{stat_time_hour:{ValueStr:body.StartTime.slice(0,10)+' 09:00:00'}},
          Metrics:{stat_cost_for_overall_roi2:{ValueStr:'20'},total_pay_order_gmv_include_coupon_for_roi2:{ValueStr:String(80+index)},
            total_refund_order_gmv_for_roi2_1h_rate:{ValueStr:'1%'}},
        }]}}})
      }
    }
    return new Response('',{status:404})
  }
}
