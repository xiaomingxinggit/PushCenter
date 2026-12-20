// 只查询「全店成交分析 / 成交概览」。指标来自本店当次配置，无需改写页面上的勾选。
const { ReportError } = require('./network.cjs')
const { source, filters, scopes, required } = require('./trade-schema.json')
const configPath = '/compass_api/config_center/shop/index_config?scene_identity=' + source
const endpoint = '/compass_api/shop/common/trade/core_index_v3'
const units = {price:3, ratio:4, number:5}

function checkedData(body) {
  if (body?.st === 100008) throw new ReportError('罗盘成交概览日期校验失败（100008），请确认该日期已出数后再采集。')
  if (Number.isInteger(body?.httpStatus)) throw new ReportError('罗盘成交概览读取失败（HTTP ' + body.httpStatus + '）。')
  if (Number.isInteger(body?.st) && body.st !== 0) throw new ReportError('罗盘成交概览查询失败（状态码 ' + body.st + '）。')
  if (body?.st !== 0 || !body.data) throw new ReportError('罗盘成交概览查询失败，请检查登录状态和店铺权限。')
  return body.data
}

function configuredIndicators(body) {
  const config = checkedData(body)
  const fields = new Map()
  const invalid = new ReportError('成交概览指标配置不完整或单位异常，未保存。')
  const clean = value => typeof value === 'string' ? value.replace(/\u00b7/g,' ').trim() : ''
  function visit(groups, parent='', depth=0) {
    if (!Array.isArray(groups) || depth>8) throw invalid
    for (const node of groups) {
      const group = parent || clean(node?.group_name)
      const items = node?.index_list ?? []
      if (!Array.isArray(items)) throw invalid
      for (const item of items) {
        if (!item?.is_selected && (item?.disabled || item?.is_disabled || item?.selectable===false)) continue
        const key=item?.index_code, unit=item?.index_unit, label=clean(item?.index_name)
        if (typeof key!=='string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(key) || key in Object.prototype ||
            !Object.hasOwn(units,unit) || !label || label.length>100 || !group || group.length>60) throw invalid
        const known=fields.get(key)
        if (known && (known.unit!==unit || known.label!==label)) throw invalid
        if (!known) fields.set(key,{key,label,unit,group})
        if (fields.size>250) throw invalid
      }
      if (node?.index_group_list) visit(node.index_group_list,group,depth+1)
    }
  }
  visit(config.index_group_list)
  for (const [key,unit] of Object.entries(required)) if (fields.get(key)?.unit!==unit) throw invalid
  return [...fields.values()]
}

const dateType = ({start,end}) => start===end ? '2' : '999'

function scopeFilters(scope) {
  if (!Object.hasOwn(scopes,scope)) throw new ReportError('成交概览筛选条件无效。')
  const {operate_type,content_type}=scopes[scope]
  return {...filters,operate_type,content_type}
}

function tradeQuery(range,indicators,scope='all') {
  const day = value => value.replaceAll('-', '/') + ' 00:00:00'
  return endpoint + '?' + new URLSearchParams({
    begin_date:day(range.start),end_date:day(range.end),date_type:dateType(range),activity_id:'',is_activity:'false',
    ...scopeFilters(scope),index_selected:indicators.map(item=>item.key).join(','),
  })
}

function checkPeriod(data,range,shopId,scope='all') {
  if (!data || !range) return
  if (data.date_type!=null && String(data.date_type)!==dateType(range)) throw new ReportError('罗盘回显日期类型不符，未保存。')
  for (const [key,date] of [['begin_date',range.start],['end_date',range.end]]) {
    if (data[key]!=null && String(data[key]).slice(0,10).replaceAll('/','-')!==date) {
      throw new ReportError('罗盘回显日期与查询不符，未保存。')
    }
  }
  if (shopId && data.shop_id!=null && String(data.shop_id)!==shopId) throw new ReportError('罗盘回显店铺不符。')
  for (const [key,value] of Object.entries(scopeFilters(scope))) {
    if (data[key]!=null && String(data[key])!==value) throw new ReportError('成交概览的筛选条件不符，未保存。')
  }
}

function readCard(body,indicators,range,shopId,scope) {
  const data=checkedData(body)
  // 成交概览的返回结构仍使用 homepage_core_index 作为模块名。
  const mod=data.module_data?.homepage_core_index
  const card=mod?.compass_general_multi_index_card_value
  for (const item of [data,mod,card?.meta]) checkPeriod(item,range,shopId,scope)
  const rows=card?.data
  if (!Array.isArray(rows) || rows.length!==1) throw new ReportError('罗盘成交概览缺少唯一的数据行。')
  const output={indicators,current:{},previous:{}}
  for (const {key,unit,label} of indicators) {
    const cell=rows[0]?.[key]?.index_value
    if (!cell || !Object.hasOwn(cell,'value')) throw new ReportError('罗盘成交概览缺少指标「'+label+'」，未保存。')
    function read(field) {
      if (field?.value==null) return null
      const n=field.value
      // 罗盘的 number 既包含整数单量也包含有小数的投放效率。
      if (field.unit!==units[unit] || !Number.isFinite(n) ||
          (unit==='number' && /(?:^|_)u?cnt(?:_|$)/.test(key) && (!Number.isSafeInteger(n) || n<0))) {
        throw new ReportError('罗盘成交概览指标单位或数值异常「'+label+'」。')
      }
      return unit==='price' ? n/100 : n
    }
    output.current[key]=read(cell.value)
    output.previous[key]=read(cell.last_value)
  }
  return output
}

module.exports={configPath,tradeQuery,configuredIndicators,readCard,checkPeriod}
