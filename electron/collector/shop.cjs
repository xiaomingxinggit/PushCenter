const { setTimeout: delay } = require('node:timers/promises');
const { origin, ReportError } = require('./network.cjs');
const { challengeSelector } = require('./verification.cjs');

const aliases = new Map();
const shops = [];
const switchTimeout = 30000;
function configureShops(rows) {
    aliases.clear();
    shops.splice(0, shops.length, rows[1].name, rows[2].name, rows[0].name);
    for (const { name, liveName } of rows) aliases.set(name, liveName);
}
configureShops(require('./shops.example.json').shops);

function shopName(shop, type) {
    return type === 'performance' ? aliases.get(shop) ?? shop : shop;
}

function shopOrder(name, type) {
    const current = shops.find(shop => shop === name || shopName(shop, type) === name);
    return current ? [current, ...shops.filter(shop => shop !== current)] : [...shops];
}

function loginChoice(names, type, expected) {
    const candidates = expected ? [expected] : shops;
    const name = candidates.flatMap(shop => [shop, aliases.get(shop)])
        .find(target => target && names.includes(target));
    if (name && names.filter(value => value === name).length === 1) return name;
}

function isLogin(href) {
    const url = new URL(href);
    return url.origin === origin && /^\/login\/?$/.test(url.pathname);
}

async function readIdentity(page, requireHeaderId = false, onVerification) {
    const url = new URL(page.url());
    if (url.origin !== origin) return null;
    const ids = url.searchParams.getAll('aavid');
    if (ids.length > 1) return null;
    const info = await page.evaluate(({ compact, challenge }) => {
        const visible = node => node.getClientRects().length && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        if ([...document.querySelectorAll(challenge)].some(visible)) return { verification: true };
        const names = [...document.querySelectorAll('.qc-navigator-account .shop-name:not(.gray)')].filter(visible);
        // 千川会把名称和编号折叠在头像内。仅接受唯一可见头像，并用地址中的唯一编号交叉核对。
        if (!names.length && compact) {
            const slots = [...document.querySelectorAll('.qc-navigator-account [data-auto-id="popover-hover-slot"] .account-info-container')].filter(visible);
            if (slots.length !== 1) return null;
            const titles = slots[0].querySelectorAll('.shop-name:not(.gray)');
            const labels = slots[0].querySelectorAll('.shop-name.gray');
            if (titles.length !== 1 || labels.length !== 1) return null;
            const id = (labels[0].title || labels[0].textContent || '').trim().replace(/^ID\s*[：:]\s*/i, '');
            return { name: titles[0].textContent.trim(), account: id };
        }
        if (names.length !== 1) return null;
        const title = names[0];
        const header = title.closest('.account-info-box') || title.closest('.qc-navigator-account');
        const label = [...header.querySelectorAll('.shop-name.gray')].find(visible);
        const account = (label?.title || label?.textContent || '').trim().replace(/^ID\s*[：:]\s*/i, '');
        return { name: title.textContent.trim(), account };
    }, { compact: requireHeaderId && ids.length === 1, challenge: challengeSelector }).catch(() => null);
    if (info?.verification) return onVerification ? onVerification() : null;
    if (!info?.name || (requireHeaderId && !info.account) || (ids.length && info.account && ids[0] !== info.account) || page.url() !== url.href) return null;
    const account = info.account || ids[0];
    if (!/^\d+$/.test(account)) return null;
    return { name: info.name, account };
}

async function waitForAccount(page, checks, name, previousId, manual = false) {
    const { signal, progress, type, inspect, expected } = checks;
    let start = Date.now();
    let timeout = name && !manual ? switchTimeout : 180000;
    let prompted = false;
    let loading = false;
    while (Date.now() - start < timeout) {
        signal.throwIfAborted();
        if (page.isClosed()) throw new ReportError('千川页面已关闭，请重新连接');
        const info = await inspect(page, paused => {
            start += paused;
            prompted = false;
        });
        const login = isLogin(page.url());
        if (checks.entryAccount && (login || (info && info.account !== checks.entryAccount)))
            throw new ReportError('千川入口账户编号已变化，请检查手动页面后重试。');
        if (!login && info && (!name || name === info.name) && info.account !== previousId) {
            // 先记录实际入口的名称和编号。切换直播账户留给 select，以便中断时也能切回。
            if (expected && info.name !== expected && info.name !== aliases.get(expected)) {
                throw new ReportError('千川账号与目标店铺不符，请在内置浏览器核对登录。');
            }
            if (prompted) progress('已核对千川账号', false);
            return info;
        }
        if (!name && login) {
            const labels = page.locator('.account-list-item .nickname:visible');
            const target = loginChoice((await labels.allTextContents()).map(text => text.trim()), type, expected);
            if (target) {
                progress('正在进入 ' + target);
                const label = labels.and(page.getByText(target, { exact: true }));
                await inspect(page);
                signal.throwIfAborted();
                if (!isLogin(page.url())) continue;
                checks.entering?.(target);
                await label.click({ timeout: 8000 });
                name = target;
                start = Date.now();
                timeout = switchTimeout;
            }
        }
        if (manual && login && !prompted) {
            progress('请在浏览器中重新登录并选择原店铺', true, page);
            prompted = true;
        } else if (!prompted && Date.now() - start > 4000) {
            const needLogin = login || new URL(page.url()).origin !== origin;
            if (needLogin) {
                progress('请在浏览器中登录千川，登录后自动继续', true, page);
                prompted = true;
            } else if (!loading) {
                progress('正在等待千川账户信息加载');
                loading = true;
            }
        }
        await delay(login ? 300 : 75, null, { signal });
    }
    throw new ReportError(name ? '未能确认切换到目标店铺' : '未能确认千川账户，请检查浏览器连接和登录状态');
}

class MenuUnavailable extends ReportError {}

async function switchShop(page, name, checks, previous) {
    checks.signal.throwIfAborted();
    let step = '账户菜单';
    async function checkBeforeClick() {
        checks.signal.throwIfAborted();
        const current = await checks.inspect(page);
        if (current?.account !== previous.account || current.name !== previous.name)
            throw new ReportError('切换过程中千川账户已变化，请核对后继续。');
        checks.signal.throwIfAborted();
    }
    try {
        const menu = page.locator('.qc-navigator-account [data-auto-id="popover-hover-slot"]:visible');
        const change = page.locator('.checkout-account:visible').filter({ hasText: /^\s*切换\s*$/ });
        const target = page.locator('.qc-ui-navigator-account-item .account-name:visible').and(page.getByText(name, { exact: true }));
        await checkBeforeClick();
        // 跨页后指针可能还停在原位置，先离开菜单再触发 mouseenter。
        if (page.mouse) await page.mouse.move(1, 1);
        await menu.hover({ timeout: 10000 });
        step = '账户切换入口';
        // 避免再次激活窗口打断悬停浮层。
        await change.waitFor({ state: 'visible', timeout: 4000 });
        await checkBeforeClick();
        await change.click({ timeout: 3500 });
        step = '店铺列表中的 ' + name;
        await target.waitFor({ state: 'visible', timeout: 6000 });
        await checkBeforeClick();
        checks.switching?.(name);
        await target.click({ timeout: 4000 });
    } catch (error) {
        checks.signal.throwIfAborted();
        if (error instanceof ReportError) throw error;
        const duplicate = error.message?.includes('strict mode violation');
        if (duplicate) throw new ReportError('找到多个' + step + '，请检查当前千川页面。');
        throw new MenuUnavailable('无法操作' + step + '，请检查当前千川页面。');
    }
    return waitForAccount(page, checks, name, previous.account);
}

function createVerificationCheck(signal, progress, read, source = '千川') {
    const waiting = new Map();
    const resume = source === '抖店' ? '正在重新核对抖店入口' : '正在重新核对千川账户';

    async function waitForClear(target) {
        if (!waiting.size) progress('遇到滑块验证码，请在浏览器中完成' + source + '验证', true, target);
        let cleared = false;
        try {
            for (;;) {
                await delay(300, null, { signal });
                if (target.isClosed()) throw new ReportError(source + '页面已关闭，请重新连接');
                const info = await read(target);
                if (info === true) continue;
                cleared = true;
                return info;
            }
        } finally {
            waiting.delete(target);
            if (!waiting.size && !signal.aborted) {
                progress(cleared ? resume : source + '验证已中断', false);
            }
        }
    }

    return async function inspect(target, onPause) {
        signal.throwIfAborted();
        if (!waiting.has(target)) {
            const info = await read(target);
            if (info !== true && !waiting.has(target)) return info;
        }
        const start = Date.now();
        if (!waiting.has(target)) waiting.set(target, waitForClear(target));
        const info = await waiting.get(target);
        signal.throwIfAborted();
        onPause?.(Date.now() - start);
        return info;
    };
}

async function openShops(page, type, signal, progress, expected, { session, entryAccount } = {}) {
    // 沙盒能识别纯文字、拼图等选择器之外的验证。使用原人工接管、暂停计时及身份复核流程。
    const inspect = createVerificationCheck(signal, progress, target => session?.isVerifying?.(target) ||
        readIdentity(target, type === 'performance' || type === 'video', () => true));
    let initial, original, active, switching, manual, foreign = false, held = false, forceClose;
    const close = () => { void Promise.resolve(session?.close?.()).catch(() => {}); };
    const cancel = () => { forceClose = setTimeout(close, 15000); };
    function hold() {
        if (held || !session?.holdForRestore) return;
        session.holdForRestore();
        held = true;
        // 给取消后的收尾留出时间。若采集被卡在页面调用中，仍能释放任务页。
        signal.addEventListener('abort', cancel, { once: true });
    }
    const baseFor = name => shops.find(shop => shop !== name && aliases.get(shop) === name);
    const checks = { signal, type, progress, inspect, expected, switching(name) { hold(); switching = name; } };
    try {
        initial = await waitForAccount(page, { ...checks, entryAccount, entering(name) {
            const base = baseFor(name);
            if (!base) return;
            original = { name: base };
            checks.switching(name);
        } });
    } catch (error) {
        if (switching) await restore();
        throw error;
    }
    // 视频组只在首次进入时限定抖店，随后在同一页按目标账户逐个核对。
    if (type === 'video') checks.expected = undefined;
    // 从抖店进入时，上次残留的直播账户也要还原为本店基础账户。
    // 复用手动千川页面登录态的视频任务则保留原账户，不改动用户的页面。
    const base = baseFor(initial.name);
    original = !entryAccount && base ? { name: base } : initial;
    active = initial;
    switching = undefined;
    if (original !== initial) hold();
    async function home() {
        await verify();
        await page.goto(origin + '/home?aavid=' + active.account, { waitUntil: 'commit', timeout: 30000 });
        const before = await waitForAccount(page, checks, active.name);
        if (before.account !== active.account) throw new ReportError('返回首页后千川账户已变化，请核对后继续。');
    }
    async function change(name) {
        if (/^\/(?:overall-prom|uni-prom)\/detail\/?$/.test(new URL(page.url()).pathname)) await home();
        for (let retry = 0; ; retry++) {
            try {
                return await switchShop(page, name, checks, active);
            } catch (error) {
                if (switching) throw error;
                if (error instanceof MenuUnavailable && expected && type === 'performance' && active.name === expected) {
                    hold();
                    manual = name;
                    progress('请在当前千川页面切换至 ' + name, true, page);
                    const info = await waitForAccount(page, checks, name, active.account, true);
                    progress('已核对千川账号', false);
                    return info;
                }
                if (!(error instanceof MenuUnavailable) || retry >= 2 || page.isClosed()) throw error;
                progress('正在重新核对切店菜单');
                await home();
            }
        }
    }
    async function verify(target = page) {
        signal.throwIfAborted();
        if (isLogin(target.url())) {
            const resumed = await waitForAccount(target, checks, active.name, undefined, true);
            if (resumed.account !== active.account) throw new ReportError('重新登录后千川账户已变化');
        }
        let info = await inspect(target);
        // The header disappears while the single-page app replaces a route.
        for (let i = 0; !info && !target.isClosed() && i < 10; i++) {
            await delay(100, null, { signal });
            info = await inspect(target);
        }
        if (info?.name !== active.name || info.account !== active.account) {
            if (info) foreign = true;
            throw new ReportError('千川账户已切换或无法确认，请核对后继续');
        }
    }
    async function restore() {
        signal.removeEventListener('abort', cancel);
        clearTimeout(forceClose);
        if (!switching && !manual && active.name === original.name && (!original.account || active.account === original.account)) return;
        // 取消只中止统计，收尾使用独立时限。禁止在意外切换、重新登录或验证码页面继续操作。
        // 切回也需要等待千川重新加载账户栏，与进入目标账户使用相同的超时上限。
        const cleanup = AbortSignal.timeout(switchTimeout);
        const read = async target => {
            cleanup.throwIfAborted();
            if (session?.isVerifying?.(target)) throw new ReportError('千川需要验证。');
            if (target.isClosed() || (!switching && isLogin(target.url()))) throw new ReportError('千川页面已关闭或需要登录。');
            return readIdentity(target, true, () => { throw new ReportError('千川需要验证。'); });
        };
        const same = (item, other) => item && other && item.name === other.name && (!other.account || item.account === other.account);
        cleanup.addEventListener('abort', close, { once: true });
        try {
            if (foreign) throw new ReportError('千川账户已被切换。');
            progress('正在切回千川入口账户 ' + original.name, false);
            const back = { signal: cleanup, inspect: read, progress, type };
            // 点击后页头可能还停留在旧账户，等在途切换完成，不能把旧页头当成还原成功。
            let current = switching ? await waitForAccount(page, back, switching, active?.account) : await read(page);
            for (let i = 0; i < 15 && !current; i++) {
                await delay(100, null, { signal: cleanup });
                current = await read(page);
            }
            if (!current || !(same(current, active) || (current.name === (switching || manual) && current.account !== active?.account)))
                throw new ReportError('当前账户已变化。');
            switching = manual = undefined;
            if (!same(current, original)) {
                if (current.name === original.name) throw new ReportError('原账户编号已变化。');
                if (/^\/(?:overall-prom|uni-prom)\/detail\/?$/.test(new URL(page.url()).pathname)) {
                    await page.goto(origin + '/home?aavid=' + current.account, { waitUntil: 'domcontentloaded', timeout: 6000 });
                    const home = await waitForAccount(page, back, current.name);
                    if (!same(home, current)) throw new ReportError('千川首页已切换账户。');
                }
                let clicked = false;
                back.switching = () => { clicked = true; };
                try {
                    current = await switchShop(page, original.name, back, current);
                } catch (error) {
                    // 悬停菜单消失只允许在未点选账户时重新打开。switchShop 会再次验证当前身份。
                    if (!(error instanceof MenuUnavailable) || clicked) throw error;
                    current = await switchShop(page, original.name, back, current);
                }
            }
            if (!same(current, original) || !same(await read(page), current)) throw new ReportError('原账户编号不符。');
            active = current;
            progress('已切回并核对千川入口账户', false);
        } catch {
            const error = new ReportError('未能确认千川已切回 ' + original.name + '，请在对应店铺检查账户。');
            error.code = 'QIANCHUAN_RESTORE_FAILED';
            throw error;
        } finally {
            cleanup.removeEventListener('abort', close);
        }
    }
    return {
        restore,
        async reattach(replacement) {
            await waitForAccount(replacement, checks, active.name);
            await verify(replacement);
            page = replacement;
        },
        order: shopOrder(initial.name, type),
        get current() { return active.name; },
        plansFirst: new URL(page.url()).pathname.startsWith('/overall-prom'),
        async select(shop) {
            const name = shopName(shop, type);
            await verify();
            if (active.name !== name) {
                progress('正在切换至 ' + name);
                active = await change(name);
                switching = manual = undefined;
                if (!original.account && active.name === original.name) original = active;
            }
            await verify();
            return { account: active.account, verify };
        }
    };
}

module.exports = { configureShops, shops, openShops, readIdentity, shopName, shopOrder, loginChoice, isLogin, createVerificationCheck };
