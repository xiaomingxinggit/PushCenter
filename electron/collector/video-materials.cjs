const { origin, paths, ReportError } = require('./network.cjs');
const schema = require('./video-schema.json');

const pageSize = 100;
const accountChanged = '素材所属千川账户或店铺已变化，请重新核对。';
const badPage = '千川素材首页不完整或已变化，请重新采集。';
const badOrder = '千川素材未按消耗降序返回，请重新采集。';
const dateTime = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
const inScope = item => ['material_type', 'marketing_goal', 'advertiser_id', 'adlab_mode_fork'].includes(item?.Field);

function count(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sameParam(url, key, value, optional = false) {
    const values = url.searchParams.getAll(key);
    return (optional && !values.length) || (values.length === 1 && values[0] === value);
}

function matchesScope(data, goal) {
    return (data.marketing_goal == null || String(data.marketing_goal) === goal) &&
        (data.material_type == null || String(data.material_type) === schema.type);
}

function materialFilters(filters, account, goal) {
    const list = filters?.Conditions;
    if (!Array.isArray(list)) return false;
    function only(field, expected, optional = false) {
        const hits = list.filter(item => item?.Field === field);
        const values = hits[0]?.Values;
        return (optional && !hits.length) || (hits.length === 1 && Array.isArray(values) &&
            values.length === 1 && String(values[0]) === expected);
    }
    return only('material_type', schema.type) && only('marketing_goal', goal) &&
        only('advertiser_id', account, true);
}

// 只用当前账户页面实际发出的单目标视频列表，两个目标不能互相代用。
function isMaterialList({ url, pageUrl, account, body }, goal) {
    if (goal !== schema.goals.product && goal !== schema.goals.live) return false;
    const api = URL.parse(url);
    const page = URL.parse(pageUrl);
    const valid = value => value?.origin === origin && !value.username && !value.password &&
        sameParam(value, 'aavid', account) && sameParam(value, 'advertiser_id', account, true);
    return valid(page) && page.pathname === schema.page && valid(api) && api.pathname === paths.material &&
        sameParam(api, 'reqFrom', schema.request, true) && (body?.reqFrom ?? api.searchParams.get('reqFrom')) === schema.request &&
        body?.DataSetKey === schema.dataset && matchesScope(body, goal) &&
        [body.aavid, body.advertiser_id].every(id => id == null || String(id) === account) &&
        dateTime.test(body.StartTime) && dateTime.test(body.EndTime) && body.StartTime <= body.EndTime &&
        count(body.PageParams?.Offset) !== null && count(body.PageParams?.Limit) > 0 && materialFilters(body.Filters, account, goal);
}

function checkIdentity(json, target, account) {
    const { accountInfo, shopInfo } = json?.data ?? {};
    if (String(json?.status_code) !== '0' || String(accountInfo?.advId) !== account ||
        accountInfo?.advName?.trim() !== target.name || String(shopInfo?.shopId) !== target.shopId ||
        shopInfo?.shopName?.trim() !== target.shop) throw new ReportError(accountChanged);
}

function readFirstPage(result, query, account, goal) {
    if (result?.status === 429) throw new ReportError('千川素材查询限流，请稍后重新采集。');
    if (!(result?.status >= 200 && result.status < 300) || String(result.response?.status_code) !== '0') {
        throw new ReportError('千川素材查询失败，请检查登录、验证或数据权限。');
    }
    const data = result.response.data;
    const stats = data?.StatsData;
    for (const meta of [data, stats, data?.PageParams, stats?.PageParams, data?.pagination, stats?.pagination]) {
        if (!meta) continue;
        if ([meta.aavid, meta.advertiser_id].some(id => id != null && String(id) !== account)) throw new ReportError(accountChanged);
        if ((meta.StartTime != null && meta.StartTime !== query.StartTime) || (meta.EndTime != null && meta.EndTime !== query.EndTime)) {
            throw new ReportError('千川素材日期不符，请重新采集。');
        }
        if (!matchesScope(meta, goal) || (meta.DataSetKey != null && meta.DataSetKey !== schema.dataset) ||
            (meta.Filters != null && (!materialFilters(meta.Filters, account, goal) || !meta.Filters.Conditions.every(inScope)))) {
            throw new ReportError('千川素材范围不符。');
        }
        if (meta.OrderBy != null && (meta.OrderBy[0]?.Field !== schema.metric ||
            count(meta.OrderBy[0]?.Type) !== query.OrderBy[0].Type)) throw new ReportError(badOrder);
        const start = meta.Offset ?? meta.offset;
        const limit = meta.Limit ?? meta.limit ?? meta.PageSize ?? meta.pageSize;
        const page = meta.Page ?? meta.page;
        if ((start != null && count(start) !== 0) || (limit != null && count(limit) !== pageSize) ||
            (page != null && count(page) !== 1)) throw new ReportError(badPage);
    }
    const total = count(stats?.TotalCount);
    const rows = total === 0 && stats.Rows == null ? [] : stats?.Rows;
    if (total === null || !Array.isArray(rows) || rows.length !== Math.min(pageSize, total)) throw new ReportError(badPage);
    return { rows, total };
}

function material(row, account, goal) {
    const dimensions = row?.Dimensions;
    const owner = dimensions?.advertiser_id?.Value;
    if (owner != null && String(owner) !== account) throw new ReportError(accountChanged);
    for (const [field, expected] of [['marketing_goal', goal], ['material_type', schema.type]]) {
        const value = dimensions?.[field]?.Value;
        if (value != null && String(value) !== expected) throw new ReportError('千川返回了其他推广类型的素材。');
    }
    const id = dimensions?.material_id?.Value;
    const name = dimensions?.material_name_v2?.Value;
    // 千川将动态创意的集合行也计入总条数。它没有独立的视频编号，不能占用榜单名额。
    if (String(id) === '-2' && dimensions.material_id.ValueStr === '-' &&
        typeof name === 'string' && /动态创意(?:视频)?素材集合$/.test(name.trim())) return null;
    if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !/^\d{1,32}$/.test(String(id))) {
        throw new ReportError('千川素材编号缺失或不准确，请重新采集。');
    }
    const cost = row?.Metrics?.[schema.metric]?.Value;
    if (!Number.isFinite(cost) || cost < 0 || !Number.isSafeInteger(Math.round(cost * 100))) {
        throw new ReportError('千川素材消耗缺失或无效。');
    }
    const title = typeof name === 'string' && name.trim() ? name.trim() : '未命名素材';
    return { materialId: String(id), title, spendFen: Math.round(cost * 100) };
}

async function topMaterials(record, goal, range, signal, verify, progress) {
    if (!isMaterialList(record, goal)) throw new ReportError('未核对推广目标的视频素材列表。');
    const { body, account } = record;
    const query = {
        ...body, StartTime: range.start + ' 00:00:00', EndTime: range.end + ' 23:59:59',
        // 清理上次搜索的商品、素材和消耗区间，保留本次推广目标与投放模式。
        Filters: { ...body.Filters, Conditions: body.Filters.Conditions.filter(inScope) },
        Metrics: [schema.metric], OrderBy: [{ Field: schema.metric, Type: 2 }],
        PageParams: { ...body.PageParams, Offset: 0, Limit: pageSize },
    };
    if (Object.hasOwn(query.PageParams, 'Page')) query.PageParams.Page = 1;
    signal.throwIfAborted();
    await verify();
    signal.throwIfAborted();
    const result = await record.replay(query);
    signal.throwIfAborted();
    await verify();
    const { rows, total } = readFirstPage(result, query, account, goal);

    const costs = new Map();
    const top = [];
    let previous = Infinity;
    for (const row of rows) {
        const item = material(row, account, goal);
        if (!item) continue;
        // 超过一页时必须确认服务端按消耗降序返回，否则无法只凭首页取前五。
        if (total > rows.length && item.spendFen > previous) throw new ReportError(badOrder);
        previous = item.spendFen;
        const existing = costs.get(item.materialId);
        if (existing !== undefined && existing !== item.spendFen) throw new ReportError(badPage);
        if (existing === undefined && item.spendFen > 0) top.push(item);
        costs.set(item.materialId, item.spendFen);
    }
    progress(rows.length);
    top.sort((a, b) => b.spendFen - a.spendFen || a.materialId.localeCompare(b.materialId));
    return top.slice(0, schema.limit);
}

module.exports = { isMaterialList, topMaterials, checkIdentity };
