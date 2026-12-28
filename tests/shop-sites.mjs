// 全部 HTTPS 请求由隔离的测试 Session 就地响应。网页只模拟采集器依赖的登录身份和报表控件。
import trade from './trade-fixture.cjs'
const html = body=>new Response('<!DOCTYPE html><meta charset="utf-8">'+body,{
  headers:{'Content-Type':'text/html;charset=utf-8'},
})

export function mockSite(shop,index,options) {
  const account=String(701+index)
  const baseId=String(901+index)
  const separate=shop.liveName!==shop.name
  const plan=String(801+index)
  const detail='/overall-prom/detail?aavid='+account+'&adId='+plan
  const query='/ad/api/data/v1/common/statQuery?reqFrom=compareTrend&aavid='+account+'&adId='+plan
  const identity=(id=account)=>{
    const base=id===baseId
    // 需切换账户的店铺在首页、计划、详情和切回时都只显示头像。
    return '<header class="qc-navigator-account"><button data-auto-id="popover-hover-slot">'+
      '<span class="account-info-container">头像<span class="account-info-box"'+(separate?' hidden':'')+'><span class="shop-name">'+
      (options.wrong===shop.name?'未授权店':base?shop.name:shop.liveName)+'</span><span class="shop-name gray">ID: '+id+
      '</span></span></span></button></header>'+(separate?'<button class="checkout-account">切换</button><div class="qc-ui-navigator-account-item">'+
      '<a class="account-name" href="/home?aavid='+(base?account:baseId)+'">'+(base?shop.liveName:shop.name)+'</a></div>':'')
  }
  return async request=>{
    const url=new URL(request.url)
    if (url.host==='sso.douyin.com' && url.pathname==='/authorize') {
      return html('<button onclick="location.href=\'https://qianchuan.jinritemai.com/home?aavid='+account+'\'">授权</button>')
    }
    if (url.host==='fxg.jinritemai.com') {
      if (options.video) options.video.entries?.push(shop.name)
      if (options.login===shop.name) return html('<div id="captcha_container">需要人工验证</div>')
      if (options.authorize===shop.name) return html('<button onclick="window.open(\'https://sso.douyin.com/authorize\')">巨量千川</button>')
      const entry=separate && !options.video ? baseId : account
      return html('<button onclick="window.open(\'https://qianchuan.jinritemai.com/home?aavid='+entry+'\')">巨量千川</button>')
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
      if (url.pathname==='/compass_api/shop/common/homepage/summary_core_index_v3' &&
          url.searchParams.get('date_type')==='999' && url.searchParams.get('operate_type')==='0') {
        const result=trade.summary(100+index,17+index)
        Object.assign(result.data,Object.fromEntries(url.searchParams),{shop_id:shop.compassId})
        return Response.json(result)
      }
      if (url.pathname==='/compass_api/shop/common/trade/core_index_v3' &&
          url.searchParams.get('index_selected')===trade.indicators.map(m=>m.key).join(',')) {
        const pair=url.searchParams.get('operate_type')+'/'+url.searchParams.get('content_type')
        const scope=['0/0','0/1','0/2','0/3','1/1','1/2','1/3','2/1','2/2','2/3'].indexOf(pair)
        if (scope<0 || url.searchParams.get('date_type')!=='2') return new Response('',{status:400})
        const result=trade.card(index+scope*100)
        Object.assign(result.data,Object.fromEntries(url.searchParams),{shop_id:shop.compassId})
        return Response.json(result)
      }
    }
    if (url.host==='qianchuan.jinritemai.com') {
      if (options.video) {
        const id=url.searchParams.get('aavid')
        const accounts=options.video.stores.flatMap((store,i)=>[
          {store,name:store.liveName,id:String(701+i)},
          ...(store.name===store.liveName?[]:[{store,name:store.name,id:String(901+i)}]),
        ])
        const current=accounts.find(a=>a.id===id)
        if (!current) return new Response('',{status:404})
        const {name,store}=current
        const header='<header class="qc-navigator-account"><button data-auto-id="popover-hover-slot">'+
          '<span class="account-info-container"><span class="qc-navigator-fake-account-avatar">账户</span>'+
          '<span class="account-info-box"'+(options.video.compact?' hidden':'')+'><span class="shop-name">'+name+'</span>'+
          '<span class="shop-name gray">ID：'+id+'</span></span></span></button></header>'+
          '<button class="checkout-account">切换</button><div class="qc-ui-navigator-account-item">'+
          accounts.filter(a=>a.id!==id).map(a=>'<a class="account-name" href="/home?aavid='+a.id+'">'+a.name+'</a>').join('')+'</div>'
        if (url.pathname==='/home') {
          options.video.visits?.push(id)
          return html(header)
        }
        if (url.pathname==='/dataV3/roi2-material-analysis') {
          const productFirst=id==='902'||id==='702'
          const query={DataSetKey:'roi2_video_material_analysis',StartTime:'2026-01-01 00:00:00',EndTime:'2026-01-01 23:59:59',
            PageParams:{Offset:0,Limit:10},Filters:{Conditions:[{Field:'material_type',Values:['3']},{Field:'marketing_goal',Values:['1']}]}}
          return html(header+'<button role="tab" aria-selected="true">视频素材</button>'+
            '<label><input name="mode" value="2" type="radio"'+(productFirst?'':' checked')+'>推直播间</label>'+
            '<label><input name="mode" value="1" type="radio"'+(productFirst?' checked':'')+'>'+(index?'推商品':'推商品卡')+'</label>'+
            '<script>setTimeout(()=>fetch("/ad/api/v1/account/user/info?aavid='+id+'"),'+(options.video.identityDelay??0)+');document.onchange=e=>{'+
            'const q='+JSON.stringify(query)+';q.Filters.Conditions[1].Values=[e.target.value];'+
            'fetch("/ad/api/data/v1/common/statQuery?aavid='+id+'&reqFrom=roi2_material_list",{method:"POST",'+
            'headers:{"Content-Type":"application/json"},body:JSON.stringify(q)})};'+
            (id==='702'||id==='703'?'document.onchange({target:document.querySelector("input:checked")})':'')+'</script>')
        }
        if(url.pathname==='/ad/api/v1/account/user/info') return Response.json({status_code:0,data:{
          accountInfo:{advName:name,advId:id},shopInfo:{shopName:store.name,shopId:options.video.wrong===id?'77':store.compassId},
        }})
        if(url.pathname==='/ad/api/data/v1/common/statQuery') {
          const body=await request.json()
          options.video.queries.push({id,body,session:shop.name})
          const goal=body.Filters?.Conditions.find(c=>c.Field==='marketing_goal')?.Values[0]
          const live=goal==='2'
          if (!body.OrderBy && options.video.slowLive===id) {
            if (live) {
              await new Promise(resolve=>setTimeout(resolve,450))
              options.video.liveReady=true
            } else options.video.switchedAfterLive=options.video.liveReady===true
          }
          if (live && options.video.liveFailure===id && body.OrderBy) return new Response('',{status:403})
          const all=Array.from({length:live?7:107},(_,i)=>({Dimensions:{material_id:{Value:String(200+i)},material_name_v2:{Value:'测试素材 '+i},
            marketing_goal:{Value:goal}},Metrics:{stat_cost_for_roi2:{Value:live?Number(id)+i:Number(id)-i}}}))
          if (live && body.OrderBy?.[0]?.Type===2) all.reverse()
          const {Offset,Limit}=body.PageParams
          const Rows=all.slice(Offset,Offset+Limit)
          return Response.json({status_code:0,data:{StatsData:{TotalCount:all.length,Rows,Offset,Limit}}})
        }
        return new Response('',{status:404})
      }
      if (url.pathname==='/home') {
        const id=url.searchParams.get('aavid')
        if (separate) options.visits?.push(id)
        return html(identity(id))
      }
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
