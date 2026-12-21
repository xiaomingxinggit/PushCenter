// Playwright 在任务标签页内单独执行此函数，不共享 Node.js 作用域。
function watchNoticeOverlays() {
    if (window !== top || ![
        'https://fxg.jinritemai.com', 'https://qianchuan.jinritemai.com', 'https://compass.jinritemai.com'
    ].includes(location.origin)) return;
    const installed = Symbol.for('PushCenter.notice-overlays');
    if (window[installed]) return;

    const panels = ['ant', 'aurora-qc', 'arco', 'semi', 'ws-arrival'].map(prefix => '.' + prefix + '-modal');
    const modal = ['[role="dialog"][aria-modal="true"]', 'dialog[open]', ...panels].join(', ');
    const layers = panels.flatMap(panel => [panel + '-mask', panel + '-wrap', panel + '-wrapper']).join(', ');
    const protectedContent = '#captcha_container, iframe, form, input:not([type="hidden"], [type="checkbox"]), textarea, select, ' +
        '[contenteditable="true"], [role="slider"], [role="combobox"], [role="alertdialog"], [aria-busy="true"], ' +
        '.account-list-item, .qc-ui-navigator-account-item, .qc-navigator-account, .aurora-qc-picker-dropdown, .ovui-range-picker__popper--show, ' +
        '[role="menu"], [role="listbox"], [role="grid"], [role="tree"], [role="tablist"], ' +
        '[id*="captcha" i], [class*="captcha" i], [class*="verify" i], [class*="qrcode" i], ' +
        '[id*="verify" i], [class*="geetest" i], [class*="puzzle" i], [aria-label*="滑块"], [title*="滑块"], [alt*="滑块"]';
    const roots = 'html, body, main, #root, #app, [role="main"]';
    const actions = 'button, [role="button"], a';
    const qianchuan = location.origin === 'https://qianchuan.jinritemai.com';
    const required = /验证|滑块|拼图|登录|登陆|授权|扫码|二维码|密码|安全|风险|风控|权限|实名|认证|确认|确定|是否|同意|协议|选择(?:店铺|账号|账户)|切换(?:店铺|账号|账户)|加载中|captcha|sign in|login|verify|slider|puzzle|consent/i;

    function isNotice(dialog) {
        if (!dialog.checkVisibility() || dialog.matches(roots) || dialog.closest(protectedContent) ||
            dialog.querySelector(protectedContent + ', ' + roots + ', ' + modal)) return false;
        // 保留必要的交互及尚未挂载内容的空框，其他弹窗只移除节点，不触发业务按钮。
        const text = dialog.innerText.trim();
        const boxes = dialog.querySelectorAll('input[type="checkbox"], [role="checkbox"]:not(:has(input))');
        if (boxes.length) {
            // 千川公告自带“不再展示”，只清理这条公告，不勾选偏好或更改其他表单。
            if (!qianchuan || boxes.length !== 1 || !text.includes('乘方全面升级通知') ||
                !text.includes('不再展示') || !text.includes('我知道了')) return false;
            for (const action of dialog.querySelectorAll(actions)) {
                const label = action.innerText.trim() || action.getAttribute('aria-label') || '';
                if (!/^(我知道了|关闭|查看升级指南|不再展示)?$/.test(label)) return false;
            }
        }
        return !!text && !required.test(text) && !required.test(dialog.getAttribute('aria-label') || '');
    }

    // 首页新手引导没有 dialog 角色，“跳过”也可能只是文本。只处理对应标题的独立定位层。
    function guideNotice(marker) {
        for (let panel = marker.parentElement; panel && !panel.matches(roots); panel = panel.parentElement) {
            if (!panel.matches('div, section, aside') || !['absolute', 'fixed'].includes(getComputedStyle(panel).position)) continue;
            const text = panel.innerText.replace(/\s+/g, '');
            if (!/升级店铺投放数据[，,]?一屏看清/.test(text) || !text.includes('下一步')) continue;
            if (text.includes('跳过') && isNotice(panel)) return panel;
            return;
        }
    }

    // 千川也会把提示挂在普通浮层中。仅从明确的提醒按钮向上找最小浮层，不删除工具栏。
    function floatingNotice(button) {
        if (!/^(我?知道了|去删除)$/.test(button.textContent.trim()) ||
            button.closest(modal + ', ' + protectedContent) || !button.checkVisibility()) return;
        for (let node = button.parentElement; node && !node.matches(roots); node = node.parentElement) {
            if (!['fixed', 'absolute'].includes(getComputedStyle(node).position)) continue;
            if (!node.matches('div, section, aside') || !isNotice(node)) return;
            const text = node.innerText.trim();
            const cleanup = /低效计划清理通知|为提升计划跑量及探索空间/.test(text);
            if (text === button.innerText.trim()) return;
            for (const action of node.querySelectorAll(actions)) {
                const label = action.innerText.trim() || action.getAttribute('aria-label') || '';
                if (!/^(我?知道了|关闭|查看详情|查看升级指南)$/.test(label) && !(cleanup && label === '去删除')) return;
            }
            return node;
        }
    }

    function isMask(node) {
        if (!node || node.childElementCount || node.textContent.trim() || node.matches(protectedContent + ', ' + roots) ||
            /captcha|verify|loading|spinner/i.test(node.id + ' ' + node.className) || !coversPage(node)) return false;
        const parent = node.parentElement;
        if (parent.tagName !== 'DIV' || parent.childElementCount !== 2 || parent.matches('#root, #app, [role="main"]')) return false;
        if (node.matches(layers)) return true;
        const style = getComputedStyle(node);
        return style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backdropFilter !== 'none';
    }

    function coversPage(node) {
        if (node.tagName !== 'DIV' || !['absolute', 'fixed'].includes(getComputedStyle(node).position)) return false;
        const box = node.getBoundingClientRect();
        return box.left <= 1 && box.top <= 1 && box.right >= document.documentElement.clientWidth - 1 &&
            box.bottom >= document.documentElement.clientHeight - 1;
    }

    function removeNotice(dialog) {
        let target = dialog;
        // 遮罩可能包住面板，也可能与面板的定位层并列。只沿通知独占的容器向上查找。
        for (let node = dialog; node && node !== document.body; node = node.parentElement) {
            const parent = node.parentElement;
            if (!parent || parent.matches(protectedContent + ', ' + modal)) break;
            const mask = [node.previousElementSibling, node.nextElementSibling].find(isMask);
            mask?.remove();
            if (parent.childElementCount !== 1 || parent.tagName !== 'DIV' || parent.matches(roots)) break;
            if (coversPage(parent)) target = parent;
        }
        target.remove();
    }

    // 框架可能在关闭后留下一层全屏透明节点。等待内容挂载后仅回收空的独占遮罩。
    const waiting = new Set();
    function checkLayer(layer) {
        if (waiting.has(layer) || layer.childElementCount || layer.textContent.trim()) return;
        waiting.add(layer);
        setTimeout(() => {
            waiting.delete(layer);
            if (!layer.isConnected || layer.childElementCount || layer.textContent.trim() ||
                layer.matches(roots) || layer.closest(protectedContent + ', ' + modal) || !coversPage(layer)) return;
            for (const sibling of layer.parentElement.children) {
                if (sibling === layer) continue;
                if (sibling.matches(modal + ', ' + protectedContent)) return;
                if (sibling.matches(layers) && (sibling.childElementCount || sibling.textContent.trim())) return;
                if (!layer.parentElement.matches(roots) && !sibling.matches(layers)) return;
            }
            layer.remove();
        }, 80);
    }

    const candidates = modal + ', ' + actions + ', ' + layers;
    const changed = new Set();
    function scan() {
        for (const node of changed) {
            if (!node.isConnected) continue;
            if (node.matches(modal)) {
                if (isNotice(node)) removeNotice(node);
            } else if (node.matches(layers)) {
                checkLayer(node);
            } else {
                const notice = qianchuan && /^(跳过|下一步)$/.test(node.textContent.trim()) ?
                    guideNotice(node) : floatingNotice(node);
                if (notice) removeNotice(notice);
            }
        }
        changed.clear();
    }

    function collect(root) {
        if (root.matches?.(candidates)) changed.add(root);
        for (const item of root.querySelectorAll(candidates)) changed.add(item);
        if (qianchuan && (root.documentElement || root).textContent?.includes('跳过')) {
            const texts = document.evaluate('.//text()[normalize-space(.)="跳过"]', root, null,
                XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            for (let i = 0; i < texts.snapshotLength; i++) changed.add(texts.snapshotItem(i).parentElement);
        }
    }

    // 首次检查整个页面，随后只处理插入的子树和发生变化的弹窗。
    const observer = new MutationObserver(records => {
        const scheduled = changed.size > 0;
        for (const change of records) {
            const node = change.target.nodeType === 1 ? change.target : change.target.parentElement;
            if (!node) continue;
            const candidate = node.closest(candidates);
            if (candidate) changed.add(candidate);
            if (qianchuan && !node.childElementCount && /^(跳过|下一步)$/.test(node.textContent.trim())) changed.add(node);
            if (change.removedNodes.length) {
                for (const sibling of node.children) if (sibling.matches(layers)) changed.add(sibling);
            }
            if (change.type === 'attributes' && !node.matches(roots)) collect(node);
            for (const child of change.addedNodes) if (child.nodeType === 1) collect(child);
        }
        if (!scheduled && changed.size) setTimeout(scan, 0);
    });
    window[installed] = true;
    observer.observe(document, {
        subtree: true, childList: true, characterData: true,
        attributeFilter: ['role', 'aria-modal', 'aria-label', 'aria-busy', 'open', 'class', 'hidden', 'style']
    });
    collect(document);
    scan();
}

module.exports = { watchNoticeOverlays };
