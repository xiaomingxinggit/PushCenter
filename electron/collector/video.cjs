const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { BrowserSettings, connect } = require('./connection.cjs');
const { activityFor } = require('./activity.cjs');
const { enterFromDoudian, prepareReportPage } = require('./entry.cjs');
const { visibleChallenge } = require('./verification.cjs');
const { createCollectionStatus } = require('./collection-status.cjs');
const { observe, origin, ReportError } = require('./network.cjs');
const { openShops } = require('./shop.cjs');
const { isMaterialList, checkIdentity, topMaterials } = require('./video-materials.cjs');
const schema = require('./video-schema.json');

const infoPath = '/ad/api/v1/account/user/info';

// 切换推广目标时页面可能取消前一个请求。先等当前列表完成，再选择尚未获取的分类。
async function materialLists(page, records, verify, signal) {
    const tab = page.getByRole('tab', { name: '视频素材', exact: true });
    const labels = page.locator('label:visible');
    const radio = (goal, hasText) => labels.filter({ hasText })
        .or(labels.filter({ has: page.locator('input.aurora-qc-radio-button-input[value="' + goal + '"]') }));
    const { product, live } = schema.goals;
    const modes = [
        { goal: product, name: '推商品卡', button: radio(product, /^\s*推商品(?:卡)?\s*$/) },
        { goal: live, name: '推直播间', button: radio(live, /^\s*推直播(?:间)?\s*$/) },
    ];
    let selectedTab = false, pending;
    for (let attempt = 0; ; attempt++) {
        await verify();
        for (const mode of modes) {
            mode.record = records.findLast(record => isMaterialList(record, mode.goal));
            const record = mode.record;
            if (record && record.status !== undefined &&
                (!(record.status >= 200 && record.status < 300) || String(record.response?.status_code) !== '0')) {
                throw new ReportError(mode.name + '视频素材列表请求失败，请检查账户权限和验证提示。');
            }
        }
        const waiting = modes.find(mode => mode.record?.status === undefined);
        if (!waiting) return modes;
        if (attempt === 120) {
            throw new ReportError('未取得千川' + waiting.name + '视频素材列表，请检查账户权限和验证提示。');
        }
        if (!selectedTab && await tab.isVisible() && await tab.getAttribute('aria-selected') !== 'true') {
            await tab.click({ timeout: 8000 });
            selectedTab = true;
        } else if ((!pending || pending.record) && !modes.some(mode => mode.record && mode.record.status === undefined)) {
            // 默认选中的单选框可能没有发出请求，先取另一类，随后再切回来。
            const missing = modes.filter(mode => !mode.record);
            for (const mode of missing) {
                if (await mode.button.count() !== 1 || await mode.button.locator('input:checked').count()) continue;
                await mode.button.click({ timeout: 8000 });
                pending = mode;
                break;
            }
        }
        await delay(150, undefined, { signal });
    }
}

// 在当前任务页面内复用本站发出的身份请求。地址、请求头与登录信息只在该页有效。
async function queryIdentity({ account, path, report, site, href }) {
    const scoped = (url, pathname) => url.origin === site && url.pathname === pathname &&
        !url.username && !url.password && url.searchParams.getAll('aavid').length === 1 &&
        url.searchParams.get('aavid') === account && (!url.searchParams.has('advertiser_id') ||
            (url.searchParams.getAll('advertiser_id').length === 1 && url.searchParams.get('advertiser_id') === account));
    if (!scoped(new URL(location.href), report)) return null;
    const url = href ? new URL(href) : performance.getEntriesByType('resource')
        .filter(entry => ['fetch', 'xmlhttprequest'].includes(entry.initiatorType))
        .map(entry => new URL(entry.name)).find(entry => scoped(entry, path));
    if (!url || !scoped(url, path)) return null;
    const result = await fetch(url, { redirect: 'error', mode: 'same-origin', credentials: 'same-origin',
        signal: AbortSignal.timeout(15000) });
    if (!result.ok) return null;
    const json = await result.json();
    const { accountInfo, shopInfo } = json?.data ?? {};
    return { status_code: json.status_code, data: {
        accountInfo: { advId: accountInfo?.advId, advName: accountInfo?.advName },
        shopInfo: { shopId: shopInfo?.shopId, shopName: shopInfo?.shopName },
    } };
}

async function collectAccount(page, target, identity, range, signal, progress, activity, isVerifying) {
    const { account } = identity;
    const report = origin + schema.page + '?aavid=' + account;
    const observer = observe(page, account, signal);
    let href;
    function remember(request) {
        if (request.method() !== 'GET' || request.redirectedFrom()) return;
        const url = URL.parse(request.url());
        if (url?.origin !== origin || url.pathname !== infoPath || url.searchParams.get('aavid') !== account) return;
        try { if (request.frame() === page.mainFrame()) href = url.href; } catch { /* 已脱离的页面 */ }
    }
    async function verify() {
        await identity.verify(page);
        const url = new URL(page.url());
        if (url.origin !== origin || url.pathname !== schema.page || url.searchParams.getAll('aavid').length !== 1 ||
            url.searchParams.get('aavid') !== account) throw new ReportError('千川素材页或账户已变化，请重新采集。');
    }
    async function verifyOwner() {
        await verify();
        const json = await page.evaluate(queryIdentity, { account, path: infoPath, report: schema.page, site: origin, href });
        await verify();
        if (!json) throw new ReportError('未取得千川账户身份，请检查登录和网络后重试。');
        checkIdentity(json, target, account);
    }
    page.on('request', remember);
    try {
        activity?.(page, '正在打开千川视频素材');
        await page.goto(report, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const header = page.locator('.qc-navigator-account .shop-name:not(.gray):visible, .qc-navigator-account .account-info-container:visible, ' + visibleChallenge).first();
        const deadline = Date.now() + 15000;
        // 页面可能只显示滑块，账户栏尚未出现。交由下方 verify 等待人工接管，不能让加载超时关闭验证页。
        while (!isVerifying?.(page)) {
            signal.throwIfAborted();
            const timeout = deadline - Date.now();
            try {
                await header.waitFor({ state: 'visible', timeout: Math.max(1, Math.min(isVerifying ? 750 : 15000, timeout)) });
                break;
            } catch (error) {
                if (isVerifying?.(page)) break;
                if (!isVerifying || page.isClosed() || timeout <= 750 || error.name !== 'TimeoutError') throw error;
            }
        }
        const [product, live] = await materialLists(page, observer.records, verify, signal);
        // 素材列表与账户接口独立加载，慢网下列表可能先返回。
        for (let attempt = 0; !href && attempt < 100; attempt++) {
            await verify();
            await delay(150, undefined, { signal });
        }
        async function rank({ record, goal, name }) {
            activity?.(page, '正在查询' + name + '素材消耗', { http: true });
            try {
                return await topMaterials(record, goal, range, signal, verify, completed => {
                    const message = '已读取' + name + '素材首页';
                    progress(message + ' ' + completed + ' 条');
                    activity?.(page, message, { http: true, completed, total: completed, unit: '条' });
                });
            } catch (error) {
                if (error instanceof ReportError) throw new ReportError(name + ' ' + error.message);
                throw error;
            }
        }
        activity?.(page, '正在核对素材所属账户及店铺', { http: true });
        await verifyOwner();
        const materials = await rank(product);
        const liveMaterials = await rank(live);
        await verifyOwner();
        return { shop: target.shop, name: target.name, accountId: account, materials, liveMaterials };
    } finally {
        page.off('request', remember);
        observer.dispose();
    }
}

// 千川的切换菜单涵盖多个店铺。在同一页采集全部已配置账户，再按配置顺序输出。
async function collectVideoPage(page, targets, range, signal, update, session, overlay, entryAccount, entryShop) {
    const saved = new Map();
    const activity = activityFor(session, signal);
    let current = '';
    function progress(message, waiting, target) {
        if (signal.aborted) return;
        if (waiting) session.show?.(target || page);
        if (waiting === false) session.resume?.();
        overlay?.update({ title: current || '视频组', message, state: waiting ? 'waiting' : 'running' });
        update((current ? current + ' ' : '') + message, saved.size);
    }
    const switcher = await openShops(page, 'video', signal, progress, entryAccount ? undefined : entryShop, { session, entryAccount });
    const first = switcher.current;
    const order = targets.toSorted((a, b) => Number(b.name === first) - Number(a.name === first));
    try {
        for (const target of order) {
            current = target.name;
            progress('正在核对千川账户');
            try {
                const identity = await switcher.select(target.name);
                const result = await collectAccount(page, target, identity, range, signal, progress, activity, session?.isVerifying);
                signal.throwIfAborted();
                saved.set(target.name, result);
                progress('已完成素材消耗排名', false);
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof ReportError) throw new ReportError(current + ' ' + error.message);
                throw error;
            }
        }
    } finally {
        current = '';
        await switcher.restore();
    }
    signal.throwIfAborted();
    return { source: schema.source, ...range, collectedAt: new Date().toISOString(),
        accounts: targets.map(({ name }) => saved.get(name)) };
}

function createVideoCollector(directory, browser, targets) {
    const settings = new BrowserSettings(join(directory, 'settings'));
    return async function collect(range, signal, update) {
        let session, page, entry, entryShop;
        const overlay = browser ? undefined : createCollectionStatus();
        function progress(message, waiting, target) {
            if (signal.aborted) return;
            if (waiting) session?.show?.(target || page || session.page);
            if (waiting === false) session?.resume?.();
            overlay?.update({ title: '视频组', message, state: waiting ? 'waiting' : 'running' });
            update(message, 0);
        }
        try {
            signal.throwIfAborted();
            progress(browser ? '正在打开千川' : '正在连接 Chrome');
            if (browser) {
                entry = browser.videoEntry?.();
                entryShop = entry?.shop ?? targets[0].shop;
                session = await browser.open(entryShop, 'video', signal);
                const activity = activityFor(session, signal);
                if (entry?.account) {
                    page = session.page;
                    activity?.(page, '正在复用已登录的千川会话');
                    await prepareReportPage(page, undefined, true);
                    await page.goto(origin + '/home?aavid=' + entry.account, { waitUntil: 'commit', timeout: 30000 });
                } else {
                    page = await enterFromDoudian(session.page, signal, progress, { embedded: true, activity, isVerifying: session.isVerifying });
                    await prepareReportPage(page, undefined, true);
                }
            } else {
                session = await connect(await settings.read(signal), signal);
                await session.enter(progress);
                page = session.page;
                overlay.attach(page);
            }
            return await collectVideoPage(page, targets, range, signal, update, session, overlay, entry?.account, entryShop);
        } catch (error) {
            if (error?.code === 'QIANCHUAN_RESTORE_FAILED') throw error;
            signal.throwIfAborted();
            if (error instanceof ReportError) throw error;
            throw new ReportError('千川视频素材采集未完成，请检查登录和页面状态。');
        } finally {
            overlay?.dispose();
            await session?.close();
        }
    };
}

module.exports = { createVideoCollector, collectVideoPage };
