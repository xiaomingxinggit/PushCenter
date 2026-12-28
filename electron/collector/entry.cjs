const { setTimeout: delay } = require('node:timers/promises');
const { origin, ReportError } = require('./network.cjs');
const { createVerificationCheck } = require('./shop.cjs');
const { watchNoticeOverlays } = require('./notice-overlays.cjs');
const { visibleChallenge } = require('./verification.cjs');

const home = new URL('https://fxg.jinritemai.com/ffa/mshop/homepage/index');

// Chrome can detach its debugger when this hidden iframe launches the native app bridge.
function guardDispatch(marker) {
    if (window !== top || location.origin !== 'https://qianchuan.jinritemai.com') return;
    if (marker && !window.__pushCenterDocument) {
        Object.defineProperty(window, '__pushCenterDocument', { value: marker });
    }
    const proto = HTMLIFrameElement.prototype;
    const installed = Symbol.for('PushCenter.qianchuan.dispatch');
    if (proto[installed]) return;
    const isDispatch = value => /^\s*bytedance:\/\/dispatch_message(?:[/?#]|$)/i.test(String(value));
    const src = Object.getOwnPropertyDescriptor(proto, 'src');
    const setAttribute = proto.setAttribute;
    Object.defineProperty(proto, 'src', {
        ...src,
        set(value) {
            if (!isDispatch(value)) src.set.call(this, value);
        }
    });
    Object.defineProperty(proto, 'setAttribute', {
        configurable: true, writable: true,
        value(name, value) {
            if (typeof name === 'string' && name.toLowerCase() === 'src' && isDispatch(value)) return;
            return setAttribute.apply(this, arguments);
        }
    });
    Object.defineProperty(proto, installed, { value: true });
}

async function registerReportScripts(page, marker, embedded = false) {
    await page.addInitScript(guardDispatch, marker);
    // 内置浏览器由隔离 preload 先归档再分析，旧版监听仅用于外部浏览器。
    if (!embedded) await page.addInitScript(watchNoticeOverlays);
}

async function prepareReportPage(page, marker, embedded = false) {
    await registerReportScripts(page, marker, embedded);
    // The popup's initial document can have committed before Playwright delivers the event.
    try {
        await page.evaluate(guardDispatch, marker);
        if (!embedded) await page.evaluate(watchNoticeOverlays);
    } catch (error) {
        if (!error.message.includes('Execution context was destroyed')) throw error;
    }
}

async function enterFromDoudian(page, signal, progress, { embedded = false, activity, isVerifying } = {}) {
    signal.throwIfAborted();
    activity?.(page, '正在打开抖店');
    progress('正在打开抖店');
    if (!embedded) await page.addInitScript(watchNoticeOverlays);
    // 页面提交后就开始检查登录和验证码，避免被无关资源拖住。
    try { await page.goto(home.href, { waitUntil: 'commit', timeout: 30000 }); }
    catch {
        signal.throwIfAborted();
        throw new ReportError('未能加载抖店首页，请检查网络和浏览器连接后继续。');
    }
    const text = page.getByText('巨量千川', { exact: true }).filter({ visible: true });
    // 窄屏顶部仅保留图标。容器内已有可见文字时，仍沿用文字入口，避免重复计算。
    const icons = page.locator('[aria-label="巨量千川"], [title="巨量千川"]').filter({ visible: true, hasNot: text });
    const links = text.or(icons);
    const captcha = page.locator(visibleChallenge).first();
    const inspect = createVerificationCheck(signal, progress, () => isVerifying?.(page) || captcha.isVisible(), '抖店');
    let prompted = false;
    const checkLogin = () => {
        const url = new URL(page.url());
        if (!prompted && (url.origin !== home.origin || /login|passport|signin/i.test(url.pathname))) {
            prompted = true;
            progress('请在浏览器中登录抖店', true, page);
        }
    };
    let deadline = Date.now() + 90000;
    do {
        if (isVerifying?.(page)) await inspect(page, paused => { deadline += paused; });
        checkLogin();
        const timeout = deadline - Date.now();
        if (timeout <= 0) throw new ReportError('未找到巨量千川入口，请确认抖店登录状态和店铺权限');
        try {
            await links.or(captcha).first().waitFor({ state: 'visible', timeout: Math.min(timeout, 1000) });
        } catch {
            signal.throwIfAborted();
            if (!page.isClosed() && timeout > 1000) continue;
            throw new ReportError('未找到巨量千川入口，请确认抖店登录状态和店铺权限');
        }
        await inspect(page, paused => { deadline += paused; });
    } while (!await links.count());
    if (prompted) progress('抖店已登录，正在核对入口', false);
    signal.throwIfAborted();
    // 抖店顶栏可能先显示，首页完成初始化前点击不会打开千川。
    // 慢资源最多等 4 秒。再给菜单一秒完成事件绑定，验证后重新定位唯一的顶部入口。
    try { await page.waitForLoadState('load', { timeout: 4000 }); }
    catch (error) {
        signal.throwIfAborted();
        if (error.name !== 'TimeoutError') throw new ReportError('未能加载抖店首页，请检查网络和浏览器连接后继续。');
    }
    await delay(1000, undefined, { signal });
    await inspect(page);
    signal.throwIfAborted();
    let entry;
    const total = await links.count();
    for (let i = 0; i < total; i++) {
        const link = links.nth(i);
        const box = await link.boundingBox();
        if (!box || box.y < 0 || box.y >= 100) continue;
        if (entry) throw new ReportError('抖店顶部存在多个巨量千川入口');
        entry = link;
    }
    if (!entry) throw new ReportError('无法确认抖店顶部的巨量千川入口');
    const url = new URL(page.url());
    if (url.origin !== home.origin || /login|passport|signin/i.test(url.pathname)) throw new ReportError('抖店页面已切换');
    activity?.(page, '正在从抖店进入千川');
    progress('正在从抖店进入千川');
    signal.throwIfAborted();
    try {
        const [popup] = await Promise.all([
            page.waitForEvent('popup', { timeout: 15000 }),
            entry.click({ timeout: 8000 })
        ]);
        activity?.(popup, '正在打开巨量千川');
        // 授权页可能先停在抖店或抖音域名。普通跳转保持后台，需人工操作时展示实际弹窗。
        let prompted = false, timer;
        if (embedded) {
            await popup.waitForURL(url => url.protocol === 'https:', { waitUntil: 'commit', timeout: 15000 });
            timer = setTimeout(() => {
                if (!signal.aborted && !popup.isClosed() && new URL(popup.url()).origin !== origin) {
                    prompted = true;
                    progress('请在内置浏览器完成千川登录或授权', true, popup);
                }
            }, 1500);
        }
        try {
            await popup.waitForURL(url => url.origin === origin, { waitUntil: 'commit', timeout: embedded ? 180000 : 15000 });
        } finally { clearTimeout(timer); }
        if (prompted) progress('已进入千川，正在核对账号', false);
        signal.throwIfAborted();
        if (new URL(popup.url()).origin !== origin) throw new Error();
        return popup;
    } catch {
        signal.throwIfAborted();
        throw new ReportError('未能从抖店打开千川，请检查弹窗权限和登录状态');
    }
}

module.exports = { guardDispatch, registerReportScripts, prepareReportPage, enterFromDoudian };
