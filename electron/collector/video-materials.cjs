const { setTimeout: delay } = require('node:timers/promises');
const { origin, paths, ReportError } = require('./network.cjs');
const schema = require('./video-schema.json');

const pageSize = 100;
const accountChanged = '素材所属千川账户或店铺已变化，请重新核对。';
const badPage = '千川素材分页不完整或已变化，请重新采集。';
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

function productFilters(filters, account) {
    const list = filters?.Conditions;
    if (!Array.isArray(list)) return false;
    function only(field, expected, optional = false) {
        const hits = list.filter(item => item?.Field === field);
        const values = hits[0]?.Values;
        return (optional && !hits.length) || (hits.length === 1 && Array.isArray(values) &&
            values.length === 1 && String(values[0]) === expected);
    }
    return only('material_type', schema.type) && only('marketing_goal', schema.goal) &&
        only('advertiser_id', account, true);
}

// 只用本次进入视频素材页时捕获的推商品列表。默认打开的直播间列表不能充当请求模板。
function isProductList({ url, pageUrl, account, body }) {
    const api = URL.parse(url);
    const page = URL.parse(pageUrl);
    const valid = value => value?.origin === origin && !value.username && !value.password &&
        sameParam(value, 'aavid', account) && sameParam(value, 'advertiser_id', account, true);
    return valid(page) && page.pathname === schema.page && valid(api) && api.pathname === paths.material &&
        sameParam(api, 'reqFrom', schema.request, true) && (body?.reqFrom ?? api.searchParams.get('reqFrom')) === schema.request &&
        body?.DataSetKey === schema.dataset && [body.aavid, body.advertiser_id].every(id => id == null || String(id) === account) &&
        dateTime.test(body.StartTime) && dateTime.test(body.EndTime) && body.StartTime <= body.EndTime &&
        count(body.PageParams?.Offset) !== null && count(body.PageParams?.Limit) > 0 && productFilters(body.Filters, account);
}

function checkIdentity(json, target, account) {
    const { accountInfo, shopInfo } = json?.data ?? {};
    if (String(json?.status_code) !== '0' || String(accountInfo?.advId) !== account ||
        accountInfo?.advName?.trim() !== target.name || String(shopInfo?.shopId) !== target.shopId ||
        shopInfo?.shopName?.trim() !== target.shop) throw new ReportError(accountChanged);
}

function readPage(result, query, account, previousTotal) {
    if (result?.status === 429) throw new ReportError('千川素材查询限流，请稍后重新采集。');
    if (!(result?.status >= 200 && result.status < 300) || String(result.response?.status_code) !== '0') {
        throw new ReportError('千川素材查询失败，请检查登录、验证或数据权限。');
    }
    const data = result.response.data;
    const stats = data?.StatsData;
    const offset = query.PageParams.Offset;
    for (const meta of [data, stats, data?.PageParams, stats?.PageParams, data?.pagination, stats?.pagination]) {
        if (!meta) continue;
        if ([meta.aavid, meta.advertiser_id].some(id => id != null && String(id) !== account)) throw new ReportError(accountChanged);
        if ((meta.StartTime != null && meta.StartTime !== query.StartTime) || (meta.EndTime != null && meta.EndTime !== query.EndTime)) {
            throw new ReportError('千川素材日期不符，请重新采集。');
        }
        if ((meta.DataSetKey != null && meta.DataSetKey !== schema.dataset) ||
            (meta.Filters != null && (!productFilters(meta.Filters, account) || !meta.Filters.Conditions.every(inScope)))) {
            throw new ReportError('千川素材范围不符。');
        }
        const start = meta.Offset ?? meta.offset;
        const limit = meta.Limit ?? meta.limit ?? meta.PageSize ?? meta.pageSize;
        const page = meta.Page ?? meta.page;
        if ((start != null && count(start) !== offset) || (limit != null && count(limit) !== pageSize) ||
            (page != null && count(page) !== offset / pageSize + 1)) throw new ReportError(badPage);
    }
    const total = count(stats?.TotalCount);
    const rows = total === 0 && stats.Rows == null ? [] : stats?.Rows;
    if (total === null || (previousTotal !== undefined && previousTotal !== total) || !Array.isArray(rows) ||
        rows.length !== Math.min(pageSize, total - offset)) throw new ReportError(badPage);
    return { rows, total };
}

function material(row, account) {
    const dimensions = row?.Dimensions;
    const owner = dimensions?.advertiser_id?.Value;
    if (owner != null && String(owner) !== account) throw new ReportError(accountChanged);
    for (const [field, expected] of [['marketing_goal', schema.goal], ['material_type', schema.type]]) {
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

async function topMaterials(record, range, signal, verify, progress) {
    if (!isProductList(record)) throw new ReportError('未核对推商品卡视频素材列表。');
    const { body, account } = record;
    const query = {
        ...body, StartTime: range.start + ' 00:00:00', EndTime: range.end + ' 23:59:59',
        // 页面可能记住上次搜索的商品、素材或消耗区间，榜单始终查本账户的全部推商品卡视频。
        Filters: { ...body.Filters, Conditions: body.Filters.Conditions.filter(inScope) },
        Metrics: [schema.metric], OrderBy: [{ Field: schema.metric, Type: 2 }],
    };
    const pages = new Set();
    const costs = new Map();
    const top = [];
    let total;
    for (let offset = 0; ; offset += pageSize) {
        signal.throwIfAborted();
        if (offset >= 500 * pageSize) throw new ReportError('千川素材分页过多，请检查排序和查询范围。');
        await verify();
        signal.throwIfAborted();
        const PageParams = { ...body.PageParams, Offset: offset, Limit: pageSize };
        if (Object.hasOwn(PageParams, 'Page')) PageParams.Page = offset / pageSize + 1;
        const payload = { ...query, PageParams };
        const result = await record.replay(payload);
        signal.throwIfAborted();
        await verify();
        const page = readPage(result, payload, account, total);
        total = page.total;
        const materials = page.rows.map(row => material(row, account)).filter(Boolean);
        const key = materials.map(m => m.materialId).sort().join(',');
        if (pages.has(key)) throw new ReportError(badPage);
        pages.add(key);
        for (const item of materials) {
            const existing = costs.get(item.materialId);
            if (existing !== undefined && existing !== item.spendFen) throw new ReportError(badPage);
            if (existing === undefined && item.spendFen > 0) top.push(item);
            costs.set(item.materialId, item.spendFen);
        }
        const scanned = offset + page.rows.length;
        progress(scanned, total);
        top.sort((a, b) => b.spendFen - a.spendFen || a.materialId.localeCompare(b.materialId));
        top.splice(schema.limit);
        // 即使首页已降序，也要确认后续分页完整，避免漏掉跨页同额或排序异常的素材。
        if (scanned === total) return top;
        await delay(250, undefined, { signal });
    }
}

module.exports = { isProductList, topMaterials, checkIdentity };
