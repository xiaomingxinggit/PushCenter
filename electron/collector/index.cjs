// Adapted from the local w-assistant live performance collector. Only read reporting pages.
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { BrowserSettings, connect } = require('./connection.cjs');
const { ReportError } = require('./network.cjs');
const { openShops } = require('./shop.cjs');
const { collectPerformance } = require('./live.cjs');
const { enterFromDoudian, prepareReportPage } = require('./entry.cjs');
const { createCollectionStatus } = require('./collection-status.cjs');
const { activityFor } = require('./activity.cjs');

function createDriver(directory) {
    const settings = new BrowserSettings(path.join(directory, 'settings'));
    return {
        settings: () => settings.view(),
        configure: patch => settings.patch(patch),
        async importConnection(appData) {
            if ((await settings.view()).hasToken) throw new ReportError('PushCenter 已有连接，请先在设置中清除原连接。');
            const legacy = new BrowserSettings(path.join(appData, 'w-assistant', 'settings'));
            const previous = await legacy.view();
            if (!previous.hasToken) throw new ReportError('未检测到本机已配置的 Chrome 扩展连接。');
            await settings.patch({ profile: previous.profile });
            // 只复制当前 Windows 用户加密的密文，不向页面返回令牌。
            await fs.copyFile(legacy.tokenFile, settings.tokenFile, constants.COPYFILE_EXCL);
            return settings.view();
        },

        async collect(job, pending, signal, update, save) {
            let session, shops, current;
            const overlay = createCollectionStatus();
            function progress(message, waiting) {
                if (signal.aborted) return;
                update(message, waiting, current);
                overlay.update({ title: current || '直播业绩', message, state: waiting ? 'waiting' : 'running' });
            }
            async function withPage(operation) {
                for (let retry = 0; ; retry++) {
                    signal.throwIfAborted();
                    try { return await operation(); } catch (error) {
                        signal.throwIfAborted();
                        if (!session.page.isClosed() || retry >= 2) throw error;
                        progress('正在重连千川标签页');
                        await session.recover();
                        overlay.attach(session.page);
                        await shops.reattach(session.page);
                    }
                }
            }
            try {
                progress('正在连接 Chrome');
                session = await connect(await settings.read(signal), signal);
                await session.enter(progress);
                overlay.attach(session.page);
                shops = await openShops(session.page, 'performance', signal, progress);
                for (const shop of shops.order.filter(name => pending.includes(name))) {
                    current = shop;
                    progress('正在核对 ' + shop);
                    const identity = await withPage(() => shops.select(shop));
                    const stageState = {};
                    progress('正在采集直播业绩');
                    const result = await withPage(() => collectPerformance({
                        page: session.page, shop, job, signal, progress, stageState, ...identity,
                        attachPage: page => overlay.attach(page),
                    }));
                    signal.throwIfAborted();
                    await identity.verify(session.page);
                    signal.throwIfAborted();
                    await save({ shop, collectedAt: new Date().toISOString(), data: result.performance });
                }
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof ReportError) throw error;
                throw new ReportError('采集暂停，请检查 Chrome 连接、登录状态和磁盘空间后继续。');
            } finally {
                // 采完最后一家就释放任务标签页，避免为还原店铺发起额外导航。
                overlay.dispose();
                await session?.close().catch(() => {});
            }
        },
    };
}

// 桌面每次只使用目标店的登录会话，断点恢复也只访问未完成的店。
function createEmbeddedDriver(browser) {
    return {
        async collect(job, pending, signal, update, save) {
            for (const shop of pending) {
                signal.throwIfAborted();
                let tab, page, activity;
                const progress = (text, waiting, target) => {
                    if (signal.aborted) return;
                    if (waiting) {
                        const current = target || page || tab.page;
                        tab.show(current);
                        activity?.(current, '等待登录、验证或账户切换');
                    }
                    if (waiting === false) tab?.resume();
                    update(text, waiting, shop);
                };
                try {
                    progress('正在打开内置浏览器 ' + shop);
                    tab = await browser.open(shop, 'live', signal);
                    activity = activityFor(tab, signal);
                    page = await enterFromDoudian(tab.page, signal, progress, { embedded: true, activity });
                    activity?.(page, '正在核对千川直播账户');
                    await prepareReportPage(page);
                    const shops = await openShops(page, 'performance', signal, progress, shop);
                    const identity = await shops.select(shop);
                    activity?.(page, '已核对千川直播账户');
                    progress('正在采集直播业绩', false);
                    const result = await collectPerformance({ page, shop, job, signal, progress, activity, embedded: true, ...identity });
                    signal.throwIfAborted();
                    activity?.(page, '正在复核千川直播账户');
                    await identity.verify(page);
                    signal.throwIfAborted();
                    await save({ shop, collectedAt: new Date().toISOString(), data: result.performance });
                } catch (error) {
                    signal.throwIfAborted();
                    const reason = error instanceof ReportError ? error.message : '千川读取中断，请检查内置浏览器、登录和本机存储。';
                    throw new ReportError(shop + ' ' + reason);
                } finally {
                    await tab?.close();
                }
            }
        },
    };
}

module.exports = { createDriver, createEmbeddedDriver };
