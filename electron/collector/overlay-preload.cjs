'use strict'

// 运行在内置网页的隔离世界。页面拿不到 IPC、样本编号或动作入口。
const { ipcRenderer } = require('electron')
if (window === window.top && location.protocol === 'https:') watch()

function watch() {
    const roots = 'html,body,main,#app,#root,#__next,#__nuxt,[role=main]'
    const dialogs = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[popover]:popover-open'
    const areas = 'div,section,aside,article,' + dialogs
    const controls = 'button,[role=button],a,[role=link]'
    const interactive = controls + ',label,form,[role=menuitem],[onclick],[onmousedown],[onpointerdown],[data-action],[href]'
    const secret = /私钥|private[ _-]?key|(?:[?&]|\b)(?:key|auth|token|password|secret|access[-_]?(?:token|key)|signature|session|credential|api[-_]?key)\s*[:=]/i
    const authPage = () => /(?:^|[/#])(?:login|signin|sign-in|oauth2?|authorize|passport|sso|captcha|verify|verification)(?:[/#?.-]|$)/i
        .test(location.pathname + location.hash) || secret.test(location.search + location.hash)
    const auth = 'input[type=password],[autocomplete=one-time-code],[id*="captcha" i],[class*="captcha" i],' +
        '[class*="qrcode" i],[class*="verify" i],[class*="login" i],[id*="login" i]'
    const forms = 'iframe,form,input,textarea,select,[contenteditable]:not([contenteditable=false]),' +
        '[role=textbox],[role=combobox],[role=slider],[role=checkbox],[role=radio],[role=switch]'
    const business = '[role=menu],[role=listbox],[role=tree],[role=grid],[role=tablist],[role=alertdialog],' +
        '.account-list-item,.qc-ui-navigator-account-item,.qc-navigator-account,[class*="picker" i],[class*="calendar" i]'
    const busy = '[aria-busy=true],[role=progressbar],[class*="loading" i],[class*="spinner" i],[id*="loading" i]'
    const safety = [auth, forms, business, busy].join(',')
    const dismiss = /^(?:关闭(?:弹窗|窗口|引导|提示)?|我?知道了|跳过(?:引导)?|暂不(?:需要|使用)?|以后再说|稍后再说|下次再说|明白了|不感兴趣|忽略|关闭按钮|[x×✕✖]|close|dismiss|skip|got it|not now)$/i
    const notice = /活动|大促|营销|促销|优惠|升级|公告|新功能|推荐|引导|新手|体验新版|通知|为提升计划跑量及探索空间|promotion|what.s new|tutorial/i
    const layerName = /(?:mask|backdrop|overlay|shade|cover|modal-wrap(?:per)?)(?:$|[\s_-])/i
    const backdrop = node => /(?:mask|backdrop|遮罩)(?:$|[\s_-])/i.test(name(node))
    const normalize = value => (value || '').replace(/[\s\u00b7]+/g, ' ').trim()
    const redact = value => value.replace(/(?:[a-z]{1,15}:\/\/|www\.|\/\/|mailto:|data:)\S+|[a-z\d+/_-]{28,}|(?:\d[ -]?){7,}/gi, '[已隐藏]')
    const label = node => normalize(node.innerText || node.getAttribute('aria-label') || node.title)
    const name = node => node.id + ' ' + node.className
    const panel = node => node.matches(dialogs) || /(?:modal|dialog|popup|pop-up|drawer)(?:$|\s)/i.test(name(node))
    const contains = (node, selector) => node.closest(selector) || node.querySelector(selector)
    const visible = (node, transparent = false) => {
        if (!node.isConnected || !node.checkVisibility({ opacityProperty: !transparent, visibilityProperty: true })) return false
        const box = node.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 &&
            box.left < innerWidth && box.top < innerHeight
    }
    const explicitChallenge = /滑[块动].{0,8}验证|(?:拖动|拖拽|移动|按住|向[左右]滑动|滑动完成).{0,8}(?:滑块|拼图)|拼图.{0,5}(?:验证|拖[到至动拽]|移[到至动])|请完成拼图|captcha|geetest|yidun|verify[_-]?(?:center|box|container|slide|code|img|frame)|(?:slide|slider|drag|puzzle)[_-]?verif|slide to verify|drag the slider|(?:drag|slide) (?:the )?puzzle/i
    const challenge = new RegExp('验证码|' + explicitChallenge.source, 'i')
    const puzzle = /拼图|puzzle/i
    const puzzleParts = 'canvas,[role=slider],[class*="slider-handle" i],[class*="slider_handle" i]'
    const slideInstruction = /(?:向[左右]|往[左右]|请)滑动|slide (?:to the )?(?:right|left)/i
    const codeControl = 'input[autocomplete=one-time-code],input[placeholder*="验证码"]'
    function verificationSurface(node) {
        if (node.matches('img,canvas,iframe,' + codeControl)) return true
        for (let item = node; item && !item.matches(roots); item = item.parentElement) {
            if (panel(item) || layerName.test(name(item)) || item.querySelector(codeControl) ||
                ['absolute', 'fixed'].includes(getComputedStyle(item).position)) return true
        }
        return false
    }
    const challengeAttrs = ['aria-label', 'aria-description', 'title', 'alt', 'src']
    const markers = codeControl + ',[role=slider],[aria-label],[aria-description],[title],[alt],img,iframe,' +
        ['captcha', 'geetest', 'yidun', 'verif', 'puzzle', '验证', '滑块', '拼图']
            .map(word => '[id*="' + word + '" i],[class*="' + word + '" i]').join(',')
    const evidence = new Set()
    const inserted = new Set([document])
    const owners = new WeakMap()
    const frames = new WeakSet()
    const pendingHosts = new Set()
    let hostTimer
    let verifying = false, epoch = 0
    // 只从公开的影子树和同源文档读取验证证据，不操作内部节点。跨域 frame 由浏览器返回 null。
    function observeInner(host) {
        if (host.localName === 'iframe' && !frames.has(host)) {
            frames.add(host)
            host.addEventListener('load', () => { observeInner(host); schedule() })
        }
        const root = host.shadowRoot || (host.localName === 'iframe' && host.contentDocument)
        if (!root || owners.has(root)) return
        owners.set(root, host)
        observer.observe(root, options)
        inserted.add(root)
    }
    function outerHost(proof) {
        let node = proof
        while (node.getRootNode() !== document) {
            const root = node.getRootNode()
            const host = owners.get(root)
            if (!host?.isConnected || (host.shadowRoot || host.contentDocument) !== root) {
                evidence.delete(proof)
                return
            }
            if (host.localName === 'iframe' && !visible(host)) return
            node = host
        }
        return node
    }
    // attachShadow 本身不会产生普通 DOM 变动，只复查受管弹窗和遮罩中的空宿主。
    function checkHosts() {
        hostTimer = undefined
        for (const node of pendingHosts) {
            if (node.shadowRoot && node.isConnected) {
                observeInner(node)
                schedule()
            }
            if (node.shadowRoot || !node.isConnected) pendingHosts.delete(node)
        }
        if (pendingHosts.size) hostTimer = setTimeout(checkHosts, 600)
    }
    function included(root, group) {
        if (!root.isConnected) return true
        if (root.nodeType === 1 && group.has(root.getRootNode())) return true
        for (let parent = root.parentElement; parent; parent = parent.parentElement) if (group.has(parent)) return true
        return false
    }
    function verification() {
        const records = observer.takeRecords()
        if (records.length) changed(records)
        // 只索引新插入的子树，保留隐藏的验证节点用于后续显隐检测。
        for (const root of inserted) {
            if (included(root, inserted)) continue
            if (root.nodeType === 1) observeInner(root)
            for (const node of root.querySelectorAll('*')) {
                if (node.shadowRoot || node.localName === 'iframe') observeInner(node)
            }
            if (root.matches?.(markers)) evidence.add(root)
            for (const node of root.querySelectorAll(markers)) evidence.add(node)
            const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            for (let text = texts.nextNode(); text; text = texts.nextNode()) {
                if (challenge.test(text.data) || puzzle.test(text.data)) evidence.add(text.parentElement)
            }
        }
        inserted.clear()
        const proofs = []
        for (const node of evidence) {
            if (!node?.isConnected || node.matches('script,style,template,noscript')) { evidence.delete(node); continue }
            const host = outerHost(node)
            if (!host) continue
            const slider = node.matches('[role=slider]')
            const text = challengeAttrs.map(key => node.getAttribute(key)?.slice(0, 512)).join(' ') + ' ' +
                Array.from(node.childNodes, child => child.nodeType === 3 ? child.data : '').join(' ')
            const mentionsCode = text.includes('验证码')
            // 商品名和图片路径也可能含“拼图”。只在同一面板内结合控件或滑动指令判断。
            const mentionsPuzzle = puzzle.test(name(node)) || puzzle.test(text)
            const puzzleArea = mentionsPuzzle && (node.closest(dialogs) || node)
            const explicit = challenge.test(name(node)) || explicitChallenge.test(text) || node.matches(codeControl) ||
                (puzzleArea && (node.matches(puzzleParts) || puzzleArea.querySelector(puzzleParts) ||
                    slideInstruction.test(puzzleArea.innerText))) ||
                (mentionsCode && verificationSurface(node))
            if (!explicit) {
                if (!slider) {
                    if (!mentionsCode && !mentionsPuzzle) evidence.delete(node)
                    continue
                }
                if (!node.parentNode?.querySelector('img,canvas') || (host === node && !node.closest(dialogs)) ||
                    node.closest('[class*=carousel i],[class*=slick i],[class*=swiper i]')) continue
            }
            if (visible(node) || Array.from(node.querySelectorAll('img,iframe,canvas,[role=slider]')).some(n => visible(n))) proofs.push(host)
        }
        const active = proofs.length > 0
        if (active !== verifying) {
            verifying = active
            epoch++
            ipcRenderer.send('overlay:verification', active)
        }
        return proofs
    }
    const covers = node => {
        const box = node.getBoundingClientRect()
        return box.left <= 1 && box.top <= 1 && box.right >= document.documentElement.clientWidth - 1 &&
            box.bottom >= document.documentElement.clientHeight - 1
    }
    const raised = node => {
        const box = node.getBoundingClientRect()
        return Number(getComputedStyle(node).zIndex) > 0 && box.width < innerWidth * 0.9 && box.height < innerHeight * 0.9 &&
            box.left < innerWidth * 0.65 && box.right > innerWidth * 0.35 && box.top < innerHeight * 0.65 && box.bottom > innerHeight * 0.35
    }
    function emptyMask(node) {
        if (!node?.matches('div,section,aside') || node.matches(roots) || node.childElementCount ||
            node.shadowRoot || node.textContent.trim() || !visible(node, true)) return false
        const style = getComputedStyle(node)
        return ['absolute', 'fixed'].includes(style.position) && covers(node) &&
            style.pointerEvents !== 'none' && !(Number(style.zIndex) < 0)
    }
    function kindOf(node) {
        if (node.matches(roots) || !node.isConnected) return
        const dialog = panel(node)
        if (!dialog && !['absolute', 'fixed'].includes(getComputedStyle(node).position)) return
        if (emptyMask(node)) return 'mask'
        if (!visible(node)) return
        if (dialog) return 'dialog'
        if (node.matches(safety) || emptyMask(node.previousElementSibling) || emptyMask(node.nextElementSibling)) return 'floating'
        const buttons = Array.from(node.querySelectorAll(controls)).filter(button => visible(button))
        const close = buttons.some(button => dismiss.test(label(button)))
        const full = covers(node)
        // 固定工具条中的“通知”“活动”是按钮名，不能因此锁住整个网页。
        if (!full && !close && !node.querySelector('canvas,iframe,[role=slider]') &&
            (node.matches(controls + ',[role=toolbar],[role=navigation]') ||
                (buttons.length && node.innerText.replace(/\s/g, '') === buttons.map(button => button.innerText).join('').replace(/\s/g, '')))) return
        if (close || layerName.test(name(node)) || /popup|popover|tour|guide|notice|dialog|toast/i.test(name(node)) ||
            ((full || raised(node)) && node.textContent.trim()) || notice.test(node.innerText)) return 'floating'
    }
    // 千川的升级公告有一个「不再展示」偏好。只允许移除这条公告，不能点击按钮或提交偏好。
    function upgradeNotice(node, raw) {
        if (location.origin !== 'https://qianchuan.jinritemai.com' || !raw.includes('乘方全面升级通知') ||
            !raw.includes('不再展示') || !raw.includes('我知道了') || node.closest(forms)) return false
        const fields = node.querySelectorAll(forms)
        if (fields.length !== 1 || !fields[0].matches('input[type=checkbox],div[role=checkbox],span[role=checkbox]') ||
            fields[0].matches('[form],[contenteditable]')) return false
        const preference = fields[0].closest('label') || fields[0]
        return visible(preference) && label(preference) === '不再展示' && Array.from(node.querySelectorAll(controls)).every(button =>
            /^(?:我知道了|查看升级指南|关闭|×)$/.test(label(button)))
    }
    function guardFor(node, text, upgrade = false) {
        if (authPage() || secret.test(text)) return 'auth'
        if (node.shadowRoot || Array.from(node.querySelectorAll('*')).some(child => child.shadowRoot)) return 'form'
        if (contains(node, auth) || /验证|滑块|登录|登陆|授权|扫码|二维码|密码|安全|风险|风控|权限|实名|认证|密钥|令牌|口令|凭据|手机号|邮箱|captcha|sign[ -]?in|log[ -]?in|verify|password|token|secret|bearer|authorization|session[ _-]?id|(?:access|api)[ _-]?key|cookie|[\w.+-]{1,64}@[\w.-]+|\d{11,}/i.test(text)) return 'auth'
        if (!upgrade && contains(node, forms)) return 'form'
        if (contains(node, business) || node.closest('button,a,[role=button],[role=toolbar],[role=navigation]') || node.matches('[role=application]') ||
            node.querySelector(roots + ',nav,table,[role=toolbar],[role=application]')) return 'business'
        // 千川的两类通知提及投放和删除。仅豁免完整的说明文案，按钮仍须单独满足关闭白名单。
        const businessText = text.replace(/升级店铺投放数据[，,]?一屏看清|(?:低效计划清理通知|为提升计划跑量及探索空间，平台将分批清理删除)\s*去删除/g, '')
        if (/确认|确定|是否|同意|协议|条款|隐私|支付|付款|交易|转账|充值|扣款|退款|订单|购买|订阅|续费|签约|签署|下单|提现|提交|保存|删除|投放|计划|预算|出价|编辑|创建|发布|发送|开通|启用|绑定|账号|账户|(?:选择|切换)店铺|日期|confirm|consent|agree|pay(?:ment)?|checkout|purchase|submit|delete|account|billing/i.test(businessText)) return 'business'
        if (contains(node, busy) || /加载中|请稍候|正在加载|loading|please wait/i.test(text)) return 'loading'
    }

    // 只关联紧邻的独占遮罩和单子节点的全屏定位层。清理时还必须再次确认其已空。
    function layersOf(node) {
        const layers = []
        for (let item = node; item.parentElement; item = item.parentElement) {
            const parent = item.parentElement
            const sibling = [item.previousElementSibling, item.nextElementSibling].find(emptyMask)
            if (sibling && (parent.childElementCount === 2 || layerName.test(name(sibling)))) layers.push(sibling)
            if (parent.matches(roots) || parent.childElementCount !== 1 || parent.matches(safety) ||
                parent.tagName !== 'DIV' || parent.textContent.trim() !== item.textContent.trim()) break
            if (layerName.test(name(parent)) && covers(parent)) layers.push(parent)
        }
        return layers
    }
    function freeMask(node, paired = false) {
        if (!emptyMask(node) || (!paired && !backdrop(node)) || node.closest(safety) || node.matches('[role],[tabindex],[onclick],[aria-label]')) return false
        for (const sibling of node.parentElement.children) {
            if (sibling === node || sibling.matches('script,style,link')) continue
            const otherMask = sibling.previousElementSibling
            if (otherMask !== node && emptyMask(otherMask) && sibling.matches(areas) && kindOf(sibling)) continue
            if (Array.from(sibling.querySelectorAll(dialogs + ',' + auth + ',iframe')).some(item => visible(item))) return false
            if (sibling.matches(roots)) continue
            if (sibling.matches(dialogs + ',' + safety) || (!node.parentElement.matches(roots) && !emptyMask(sibling)) ||
                (sibling.matches(areas) && kindOf(sibling) && !emptyMask(sibling))) return false
        }
        return true
    }
    function snapshot(node, kind, proofs = []) {
        const layers = kind === 'mask' ? [] : layersOf(node)
        const raw = normalize(node.innerText)
        const actions = [...node.querySelectorAll(controls)].filter(button => visible(button))
        const names = actions.map(label)
        const labels = [node, ...node.querySelectorAll('img[alt],[aria-label],[title]')].map(item =>
            [item.getAttribute('aria-label'), item.getAttribute('alt'), item.getAttribute('title')].join(' ')).join(' ')
        const text = raw + ' ' + labels
        const upgrade = upgradeNotice(node, raw)
        let guard = proofs.some(proof => node.contains(proof)) || challenge.test(text) ? 'auth' : guardFor(node, text, upgrade)
        for (let parent = node.parentElement; parent && !guard && !parent.matches(roots); parent = parent.parentElement) {
            if (panel(parent)) guard = guardFor(parent, parent.innerText)
        }
        guard ||= verifying ? 'auth' : layers.map(layer => guardFor(layer, layer.getAttribute('aria-label') || '')).find(Boolean) ||
            ((kind === 'mask' && backdrop(node)) || notice.test(raw) ? 'none' : 'unknown')
        const protectedPage = guard !== 'none' && guard !== 'unknown'
        const safeClose = []
        const buttons = protectedPage ? [] : names.slice(0, 12).map((title, i) => {
            const button = actions[i]
            if (!upgrade && button.matches('button,[role=button]') && !button.parentElement.closest(interactive) &&
                !button.matches('a,[role=link],[href],[type=submit],[type=reset],[form],[formaction],[commandfor],[popovertarget]') &&
                dismiss.test(title) && [button.getAttribute('aria-label'), button.title].every(value => !value || dismiss.test(normalize(value))) &&
                !button.closest('[inert],[aria-disabled=true],:disabled') &&
                getComputedStyle(button).pointerEvents !== 'none' && typeof button.click === 'function') safeClose.push(i)
            return redact(title).slice(0, 60)
        })
        const box = node.getBoundingClientRect()
        const removable = !protectedPage && !node.querySelector(roots + ',' + dialogs) && (kind === 'mask' ? freeMask(node) :
            !!raw && (kind === 'dialog' || upgrade || layers.length > 0 || safeClose.length > 0 || raised(node) ||
                (guard === 'none' && /popup|popover|tour|guide|notice|dialog|toast/i.test(name(node)))))
        const payload = {
            kind, guard, text: protectedPage ? '' : redact(raw).slice(0, 500), buttons, hasMask: !!layers.length || kind === 'mask',
            width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)), safeClose, removable,
        }
        const key = JSON.stringify([location.href, kind, guard, text, names, safeClose, removable, layers.map(name)])
        const occurrence = protectedPage ? kind + guard : key.replace(/\d+/g, '#')
        // 动作属性只在本地复核，不进入 IPC 或归档。
        const handlers = JSON.stringify(actions.map(button => Array.from(button.attributes)
            .filter(attr => /^(?:on|data-|href|form|role|type|id|name|target)/i.test(attr.name)).map(attr => [attr.name, attr.value])))
        return { node, parent: node.parentElement, payload, actions, layers, key, handlers, occurrence, epoch, firstSeen: performance.now() }
    }

    const seen = new Map()
    const held = new Set()
    const candidates = new Set()
    const changes = new Set([document])
    let timer, blocked = false
    function schedule() { timer ??= setTimeout(scan, 65) }
    function scan() {
        timer = undefined
        const proofs = verification()
        for (const root of changes) {
            if (included(root, changes)) continue
            for (let node = root; node?.matches && !node.matches(roots); node = node.parentElement) {
                if (node.matches(areas)) candidates.add(node)
            }
            for (const node of root.querySelectorAll(areas)) candidates.add(node)
        }
        changes.clear()
        const current = new Map()
        for (const node of candidates) {
            const kind = kindOf(node)
            if (!kind) { candidates.delete(node); continue }
            current.set(node, kind)
        }
        // 外层定位容器和面板属于同一次出现。并列的多个面板分别留样。
        for (const node of current.keys()) {
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                if (current.get(parent) === 'floating' || current.get(node) === 'dialog') current.delete(parent)
                else if (current.get(parent) === 'dialog') current.delete(node)
            }
        }
        for (const proof of proofs) {
            if (!proof.matches(roots) && !Array.from(current.keys()).some(node => node.contains(proof))) current.set(proof, 'floating')
        }
        const samples = new Map()
        for (const [node, kind] of current) {
            if (kind === 'mask') continue
            const item = snapshot(node, kind, proofs)
            samples.set(node, item)
            for (const layer of item.layers) current.delete(layer)
        }
        for (const [node, kind] of current) {
            if (kind === 'mask' && !held.has(node)) samples.set(node, snapshot(node, kind))
        }
        // 页面工具按实际可见状态暂停。归档或分析失败都不能提前解除暂停。
        const active = verifying || samples.size > 0 || Array.from(held).some(emptyMask)
        if (active !== blocked) {
            blocked = active
            ipcRenderer.send('overlay:blocked', active)
        }
        pendingHosts.clear()
        for (const node of samples.keys()) {
            if (node.matches(':empty') && !node.shadowRoot) pendingHosts.add(node)
            for (const child of node.querySelectorAll('div:empty,section:empty,span:empty')) {
                if (!child.shadowRoot) pendingHosts.add(child)
            }
        }
        if (!hostTimer && pendingHosts.size) hostTimer = setTimeout(checkHosts, 600)
        for (const node of seen.keys()) if (!samples.has(node)) seen.delete(node)
        for (const [node, item] of samples) {
            if (seen.get(node)?.occurrence === item.occurrence) continue
            seen.set(node, item)
            void detect(item)
        }
    }
    const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])
    function stale(item) {
        const { node, parent, actions, layers, key } = item
        const kind = kindOf(node)
        if (!kind) return 'gone'
        const now = snapshot(node, kind)
        if (node.ownerDocument !== document || seen.get(node) !== item || parent !== now.parent ||
            key !== now.key || item.handlers !== now.handlers || !same(actions, now.actions) || !same(layers, now.layers)) return 'changed'
    }
    // 倒计时或框架重建等价按钮可能使首个决定过期。仅在从未操作时等待稳定，最多重新归档分析一次。
    async function resample(item) {
        let previous
        for (let i = 0; i < 6; i++) {
            if (i) await new Promise(resolve => setTimeout(resolve, 1100))
            verification()
            const { node } = item
            if (verifying || epoch !== item.epoch || seen.get(node) !== item || kindOf(node) !== item.payload.kind ||
                item.parent !== node.parentElement) return
            const now = snapshot(node, item.payload.kind)
            if (now.handlers !== item.handlers || !same(now.layers, item.layers) || now.occurrence !== item.occurrence ||
                !['none', 'unknown'].includes(now.payload.guard)) return
            if (previous?.key === now.key && same(previous.actions, now.actions)) {
                now.retried = true
                seen.set(node, now)
                return detect(now)
            }
            previous = now
        }
    }
    async function execute(item, decision) {
        if (decision.action === 'keep') return 'kept'
        const { node, payload, actions, layers } = item
        if (!['remove', 'click'].includes(decision.action) || (decision.action === 'remove' && !payload.removable) ||
            (decision.action === 'click' && !payload.safeClose.includes(decision.button))) return 'blocked'
        // 空遮罩可能先于验证码挂载。验证出现后，此前任何未完成的授权均失效。
        const frozen = () => {
            verification()
            return verifying || epoch !== item.epoch
        }
        const grace = payload.kind === 'mask' ? 1000 : layers.length ? 300 : 0
        const wait = grace - (performance.now() - item.firstSeen)
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
        if (frozen()) return 'blocked'
        const before = stale(item)
        if (before === 'changed' && !item.retried && payload.kind !== 'mask') void resample(item)
        if (before) return before
        const original = layers.map(layer => ({ layer, parent: layer.parentElement, name: name(layer) }))
        for (const layer of layers) held.add(layer)
        try {
            let closed = false
            if (decision.action === 'click') {
                actions[decision.button].click()
                await new Promise(resolve => setTimeout(resolve, 500))
                if (frozen()) return 'blocked'
                const after = stale(item)
                if (after === 'changed') return after
                closed = after === 'gone'
                if (!closed && !payload.removable) return 'failed'
            }
            if (!closed) node.remove()
            for (const entry of original) {
                if (frozen()) return 'blocked'
                const { layer, parent } = entry
                if (layer.parentElement === parent && name(layer) === entry.name && freeMask(layer, true)) layer.remove()
            }
            return closed ? 'closed' : 'removed'
        } finally {
            for (const layer of layers) held.delete(layer)
            schedule()
        }
    }
    async function detect(item) {
        const id = crypto.randomUUID()
        let decision
        try { decision = await ipcRenderer.invoke('overlay:detect', { id, ...item.payload }) }
        catch { return }
        const sampleId = decision?.sampleId
        if (!Number.isSafeInteger(sampleId) || sampleId < 1) return
        let outcome = 'failed'
        try { outcome = await execute(item, decision) } catch { /* 页面可能已卸载 */ }
        ipcRenderer.send('overlay:outcome', { id, sampleId, outcome })
    }
    function changed(records) {
        for (const record of records) {
            const target = record.target.nodeType === 1 ? record.target : record.target.parentElement
            for (const child of record.addedNodes) if (child.nodeType === 1) inserted.add(child)
            if (record.target.getRootNode() !== document) {
                if (target) evidence.add(target)
                continue
            }
            if (!target) continue
            evidence.add(target)
            if (record.type === 'attributes') {
                changes.add(target)
                for (const [node, item] of seen) {
                    if (target.contains(node) && !visible(node, item.payload.kind === 'mask')) seen.delete(node)
                }
            }
            else {
                for (let node = target; node && !node.matches(roots); node = node.parentElement) {
                    if (node.matches(areas)) candidates.add(node)
                }
                for (const removed of record.removedNodes) {
                    if (removed.nodeType === 1) for (const node of seen.keys()) if (removed.contains(node)) seen.delete(node)
                }
                for (const child of record.addedNodes) {
                    if (child.nodeType !== 1) continue
                    changes.add(child)
                }
            }
        }
        schedule()
    }
    const options = { childList: true, subtree: true, characterData: true,
        attributeFilter: ['open', 'hidden', 'role', 'aria-busy', 'aria-modal', 'aria-disabled',
            'disabled', 'inert', 'contenteditable', 'class', 'id', 'style', 'type', 'autocomplete', 'placeholder', ...challengeAttrs],
    }
    const observer = new MutationObserver(changed)
    observer.observe(document, options)
    for (const event of ['resize', 'animationend', 'transitionend', 'toggle', 'pageshow']) {
        window.addEventListener(event, event => {
            changes.add(event.target?.matches ? event.target : document)
            schedule()
        }, true)
    }
    schedule()
}
