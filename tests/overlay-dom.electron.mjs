import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BaseWindow, session, WebContentsView } from 'electron'

app.setPath('userData', process.argv.at(-1))
app.on('window-all-closed', () => {})
const promotion = '<div role="dialog" id="promo">营销&#183;活动<button>查看详情</button><button onclick="window.hits++;this.parentNode.remove()">我知道了</button></div>'
const mask = '<div class="ant-modal-mask"></div>'
const page = `<!doctype html><meta charset="utf-8"><style>
  .ant-modal-mask,.ant-modal-wrap,.cover {position:fixed; inset:0; z-index:5}
  [role=dialog] {position:relative; z-index:6}
</style><main id="app"><button>查看数据</button></main><section id="host">${mask}${promotion}</section>
<script>window.hits=0</script>`

async function run() {
  const browser = session.fromPartition('overlay-test', { cache: false })
  for (const scheme of ['http', 'https']) browser.protocol.handle(scheme, () => new Response(page, {
    headers: { 'Content-Type': 'text/html;charset=utf-8' },
  }))
  const win = new BaseWindow({ show: false, width: 900, height: 700 })
  const view = new WebContentsView({ webPreferences: {
    session: browser, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    preload: resolve('electron/collector/overlay-preload.cjs'),
  } })
  win.contentView.addChildView(view)
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 })
  const wc = view.webContents
  const js = source => wc.executeJavaScript(source)
  const detections = [], outcomes = [], verification = [], blocked = []
  wc.ipc.handle('overlay:detect', (event, data) => new Promise(accept => {
    assert.equal(event.senderFrame, wc.mainFrame)
    assert.match(data.id, /^[0-9a-f-]{36}$/i)
    assert.ok(!detections.some(item => item.data.id === data.id))
    detections.push({ data, accept, sampleId: detections.length + 1, locked: blocked.at(-1) })
  }))
  wc.ipc.on('overlay:outcome', (_event, data) => outcomes.push(data))
  wc.ipc.on('overlay:verification', (_event, active) => verification.push(active))
  wc.ipc.on('overlay:blocked', (_event, active) => blocked.push(active))
  async function until(get, message) {
    const end = Date.now() + 3600
    while (!get() && Date.now() < end) await delay(20)
    assert.ok(get(), message + JSON.stringify({ detections: detections.slice(-2), outcomes: outcomes.slice(-2) }))
    return get()
  }
  const next = index => until(() => detections[index], '未检测到弹窗 ')
  const waitForState = (active, index) => until(() => verification[index] === active, '未及时更新验证状态 ' + verification)
  const resultOf = async (item, allowed) => {
    const result = await until(() => outcomes.find(o => o.id === item.data.id), '没有处理结果 ')
    assert.deepEqual(result, { id: item.data.id, sampleId: item.sampleId, outcome: result.outcome })
    assert.ok(allowed.includes(result.outcome), JSON.stringify({ result, allowed, data: item.data }))
  }
  const settle = (item, action, button, allowed) => {
    item.accept({ sampleId: item.sampleId, action, button })
    return resultOf(item, allowed)
  }
  const mount = async html => {
    const index = detections.length
    await js('host.innerHTML=' + JSON.stringify(html))
    return next(index)
  }
  await wc.loadURL('https://sample.invalid/?tracking=private')
  const first = await next(0)
  assert.equal(first.locked, true, '发起归档前必须先暂停手动页面工具')
  await js('promo.className="open"; app.textContent="业务页面"')
  await delay(180)
  assert.equal(detections.length, 1, '同一弹窗、遮罩和不相关 DOM 变化只产生一个样本')
  assert.deepEqual(await js('[hits, !!promo, host.children.length, typeof window.ipcRenderer]'), [0, true, 2, 'undefined'])
  assert.deepEqual(Object.keys(first.data).sort(),
    ['id', 'kind', 'guard', 'text', 'buttons', 'hasMask', 'width', 'height', 'safeClose', 'removable'].sort())
  assert.equal(first.data.kind, 'dialog')
  assert.equal(first.data.guard, 'none')
  assert.ok(first.data.width > 0 && first.data.height > 0 && first.data.hasMask && first.data.removable)
  assert.match(first.data.text, /营销 活动/)
  assert.doesNotMatch(JSON.stringify(first.data), /private|https|\u00b7/)
  assert.deepEqual(first.data.buttons, ['查看详情', '我知道了'])
  assert.deepEqual(first.data.safeClose, [1])
  await settle(first, 'click', 1, ['closed'])
  assert.deepEqual(await js('[hits, host.children.length, app.textContent]'), [1, 0, '业务页面'])
  assert.equal(detections.length, 1, '配套遮罩不可另行重复归档')
  await until(() => blocked.at(-1) === false, '弹窗与遮罩均消失后解除暂停')
  assert.deepEqual(blocked, [true, false], '同一弹窗期间只发状态变化')

  await js('app.innerHTML="<p>如何接收验证码</p><a href=#>收不到验证码</a>"')
  await delay(160)
  assert.deepEqual(verification, [], '普通帮助正文提及验证码不能要求人工接管')
  assert.equal(blocked.at(-1), false)
  const beforeProducts = detections.length
  await js('app.innerHTML=' + JSON.stringify('<p>儿童拼图 100 片</p><p>Wooden puzzle</p>' +
    '<div class="puzzle-card"><img width="80" height="40" src="/puzzle/product.png" alt="Puzzle Set"></div>'))
  await delay(160)
  assert.deepEqual(verification, [], '商品名、类名和图片网址中的拼图不能触发人工验证')
  assert.equal(blocked.at(-1), false)
  assert.equal(detections.length, beforeProducts)
  await js('app.innerHTML=' + JSON.stringify('<div style="position:fixed;bottom:8px;right:8px"><button>通知</button></div>' +
    '<div role="toolbar" style="position:fixed;top:0"><button>关注</button><button>活动</button></div>' +
    '<div role="button" class="notice" style="position:fixed;top:100px">通知中心</div>'))
  await delay(160)
  assert.equal(detections.length, beforeProducts, '固定工具栏或常驻按钮不属于弹窗')
  assert.equal(blocked.at(-1), false, '普通工具栏不能阻塞助手')
  assert.equal(await js('app.querySelectorAll("button,[role=button]").length'), 4)
  const real = await mount('<div role="dialog"><button>通知</button></div>')
  assert.equal(real.data.kind, 'dialog')
  assert.equal(blocked.at(-1), true)
  await settle(real, 'keep', undefined, ['kept'])
  await js('host.replaceChildren()')
  await until(() => blocked.at(-1) === false, '常驻通知按钮不得阻止解锁')
  await js('app.textContent="业务页面"')
  const otp = await mount('<div role="dialog"><span>短信验证码</span><button>关闭</button></div>')
  await waitForState(true, 0)
  await settle(otp, 'click', 0, ['blocked'])
  await js('host.replaceChildren()')
  await waitForState(false, 1)
  for (const instruction of ['请将拼图拖到对应位置', '请把拼图移至缺口', '请向右滑动完成拼图']) {
    const index = verification.length
    const verify = await mount('<div role="dialog">' + instruction + '<button>关闭</button></div>')
    await waitForState(true, index)
    await settle(verify, 'click', 0, ['blocked'])
    await js('host.replaceChildren()')
    await waitForState(false, index + 1)
  }

  const retained = await mount(promotion)
  await settle(retained, 'keep', undefined, ['kept'])
  await js('promo.hidden=true')
  await delay(120)
  await js('promo.hidden=false')
  const again = await next(retained.sampleId)
  await settle(again, 'click', 0, ['blocked'])
  assert.deepEqual(await js('[hits, !!promo]'), [1, true])
  const refused = await mount(promotion)
  refused.accept({ action: 'remove', sampleId: 0 })
  await delay(180)
  assert.equal(await js('!!promo'), true, '无归档编号时不处理')
  assert.equal(blocked.at(-1), true, '归档失败后弹窗仍在，不能解锁页面工具')
  await js('host.replaceChildren()')
  await until(() => blocked.at(-1) === false, '人工移除后才能解锁')

  for (const html of [
    '<div role="link" onclick="hits++">领取优惠<span>关闭</span></div>',
    '<div onclick="hits++">领取优惠<button>关闭</button></div>',
    '<span onclick="hits++">关闭</span>',
  ]) {
    const bubble = await mount('<div role="dialog">营销活动' + html + '</div>')
    assert.deepEqual(bubble.data.safeClose, [], '不可点击业务链接或可交互容器内的关闭文字')
    await settle(bubble, 'click', 0, ['blocked'])
  }
  const mutated = await mount(promotion)
  await js('promo.lastElementChild.setAttribute("onclick","hits+=20")')
  await settle(mutated, 'click', 1, ['blocked', 'changed'])
  assert.deepEqual(await js('[hits,!!promo]'), [1, true], '等待期间按钮动作改变，不能再点击')

  for (const type of ['shadow', 'iframe']) {
    const event = verification.length, sample = detections.length
    const content = '<div id="captcha_container">请完成验证</div>'
    const nested = type === 'shadow' ? 'document.querySelector("#nested").shadowRoot' :
      'document.querySelector("#nested").contentDocument.body'
    const child = type === 'shadow' ? '<div id="nested"></div>' : '<iframe id="nested" srcdoc=\'' + content + '\'></iframe>'
    await js('host.innerHTML=' + JSON.stringify(mask + '<div role="dialog">公告<button onclick="hits++">关闭</button>' + child + '</div>') +
      (type === 'shadow' ? ';document.querySelector("#nested").attachShadow({mode:"open"}).innerHTML=' + JSON.stringify(content) : ''))
    await waitForState(true, event)
    const challenge = await until(() => detections.slice(sample).find(item => item.data.guard === 'auth'), '嵌套验证码未保护')
    await settle(challenge, 'remove', undefined, ['blocked'])
    await js(nested + '.firstElementChild.hidden=true')
    await waitForState(false, event + 1)
    const protectedHost = await next(challenge.sampleId)
    await settle(protectedHost, 'click', 0, ['blocked'])
    assert.equal(protectedHost.data.removable, false)
    await js(nested + '.innerHTML=\'<canvas></canvas><div role="slider" style="width:90px;height:24px"></div>\'')
    await waitForState(true, event + 2)
    assert.deepEqual(await js('[hits,host.children.length]'), [1, 2])
    await js('host.replaceChildren()')
    await waitForState(false, event + 3)
  }

  const shadowEvent = verification.length
  const emptyHost = await mount('<div class="cover"></div>')
  await settle(emptyHost, 'remove', undefined, ['blocked'])
  await js('host.firstChild.attachShadow({mode:"open"}).innerHTML=\'<div id="captcha_container">请完成验证</div>\'')
  await waitForState(true, shadowEvent)
  await js('host.replaceChildren()')
  await waitForState(false, shadowEvent + 1)

  const stale = await mount(promotion)
  await js('promo.replaceWith(promo.cloneNode(true))')
  await settle(stale, 'remove', undefined, ['gone', 'changed'])
  assert.equal(await js('!!promo'), true, '相同内容换壳也要重新归档')
  const swapped = await next(stale.sampleId)
  await js('promo.innerHTML="扫码登录<input type=password value=private><button>我知道了</button>"')
  await settle(swapped, 'click', 1, ['changed', 'blocked'])
  assert.deepEqual(await js('[hits, !!promo]'), [1, true])
  const auth = await next(swapped.sampleId)
  assert.equal(auth.data.guard, 'auth')
  await settle(auth, 'remove', undefined, ['blocked'])

  const guards = [
    ['form', '<textarea>private</textarea>'],
    ['business', '确认支付订单'],
    ['business', '推荐活动<button>启用投放</button>'],
    ['business', '切换账户'],
    ['business', '同意用户协议'],
    ['business', '<div class="aurora-qc-picker-dropdown">昨天</div>'],
    ['business', '<div role="menu">查看数据</div>'],
    ['loading', '<div aria-busy="true">加载中</div>'],
    ['auth', '<div id="captcha_container">验证</div>'],
    ['auth', '<img alt="扫码登录">活动推荐'],
    ['auth', '<div role="dialog">活动推荐<button>关闭</button></div><input type="password" value="private">'],
    ['auth', '公告 私钥 private'],
    ['auth', '公告 https://sample.invalid/?key=private'],
  ]
  const start = detections.length
  await mount(guards.map(([, content]) => '<div class="ant-modal">' + content + '<button>关闭</button></div>').join(''))
  await next(start + guards.length - 1)
  const guarded = detections.slice(start)
  assert.deepEqual(guarded.map(item => item.data.guard).sort(), guards.map(([kind]) => kind).sort())
  for (const item of [auth, ...guarded]) {
    const { text, buttons, safeClose, removable } = item.data
    assert.deepEqual({ text, buttons, safeClose, removable }, { text: '', buttons: [], safeClose: [], removable: false })
  }
  await Promise.all(guarded.map(item => settle(item, 'click', 0, ['blocked'])))
  assert.equal(await js('host.children.length'), guards.length)

  const floating = await mount('<div style="position:fixed"><button id="business">查看数据</button>' +
    '<aside style="position:absolute">新功能推荐<button onclick="hits++">跳过</button></aside></div>')
  assert.equal(floating.data.kind, 'floating')
  await settle(floating, 'click', 0, ['removed'])
  assert.deepEqual(await js('[hits,!!business,!!host.querySelector("aside")]'), [2, true, false], '只点击一次，失败后仅移除原浮窗')
  const wrapped = await mount(mask + '<div class="ant-modal-wrap"><div class="ant-modal">营销大促<button>查看活动</button></div></div>')
  assert.equal(wrapped.data.hasMask, true)
  await settle(wrapped, 'remove', undefined, ['removed'])
  assert.deepEqual(await js('[host.children.length,!!app]'), [0, true])
  const empty = await mount('<div class="cover ant-modal-mask" style="opacity:0"></div>')
  assert.equal(empty.data.kind, 'mask')
  await settle(empty, 'remove', undefined, ['removed'])
  assert.equal(await js('host.children.length'), 0)
  const delayed = await mount(mask)
  await js('host.insertAdjacentHTML("beforeend",\'<div role="dialog">安全验证</div>\')')
  await settle(delayed, 'remove', undefined, ['changed', 'blocked'])
  assert.equal(await js('host.children.length'), 2)
  const protectedDialog = await next(delayed.sampleId)
  assert.equal(protectedDialog.data.hasMask, true)
  await settle(protectedDialog, 'remove', undefined, ['blocked'])

  const redacted = await mount('<dialog open>公告 https://private.invalid/path?view=abc ' + '文'.repeat(600) +
    '<button>www.private.invalid/x</button><a href="https://private.invalid/">关闭</a>' +
    '<button disabled>跳过</button><button aria-label="关闭">去看看</button>' +
    '<button>' + '长'.repeat(100) + '</button>' + '<button>查看</button>'.repeat(10) + '</dialog>')
  assert.doesNotMatch(JSON.stringify(redacted.data), /private|https|www\./)
  assert.ok(redacted.data.text.length <= 500 && redacted.data.buttons.length <= 12 && redacted.data.buttons.every(s => s.length <= 60))
  assert.deepEqual(redacted.data.safeClose, [])
  await settle(redacted, 'click', 1, ['blocked'])

  const dashboard = await mount('<div class="cover" role="application">活动日报<nav><button>查看数据</button></nav></div>')
  assert.equal(dashboard.data.removable, false)
  await settle(dashboard, 'remove', undefined, ['blocked'])
  assert.equal(await js('!!host.querySelector("nav")'), true)
  const loading = await mount('<div role="dialog" aria-busy="true">正在加载 1%</div>')
  await settle(loading, 'keep', undefined, ['kept'])
  await js('host.firstElementChild.textContent="正在加载 20%"')
  await delay(150)
  assert.equal(detections.length, loading.sampleId, '持续更新的加载进度仅留一个样本')

  const custom = await mount(mask + '<section style="position:fixed;left:80px;top:80px;z-index:20">最新消息<button>查看详情</button></section>')
  assert.equal(custom.data.kind, 'floating')
  assert.ok(custom.data.hasMask)
  assert.deepEqual(custom.data.safeClose, [])
  await settle(custom, 'remove', undefined, ['removed'])
  const raised = await mount('<div style="position:fixed;left:300px;top:220px;width:200px;height:100px;z-index:100">最新消息<button>查看详情</button></div>')
  assert.equal(raised.data.kind, 'floating')
  assert.equal(raised.data.guard, 'unknown')
  assert.deepEqual(raised.data.safeClose, [])
  await settle(raised, 'remove', undefined, ['removed'])
  const tour = await mount(mask + '<div style="position:absolute">升级店铺投放数据，一屏看清<span>跳过</span><button>下一步</button></div>')
  assert.deepEqual(tour.data.safeClose, [])
  assert.ok(tour.data.removable)
  await settle(tour, 'click', 0, ['blocked'])

  const changed = await mount('<div role="dialog">功能升级<button onclick="this.parentNode.innerHTML=\'确认付款\'">关闭</button></div>')
  await settle(changed, 'click', 0, ['changed'])
  const payment = await next(changed.sampleId)
  assert.equal(payment.data.guard, 'business')
  assert.equal(await js('host.textContent'), '确认付款', '点击后已变为新弹窗，不再回退删除')
  await settle(payment, 'remove', undefined, ['blocked'])

  const topLevel = detections.length
  await js('host.innerHTML="";document.body.insertAdjacentHTML("beforeend",' + JSON.stringify(mask + promotion) + ')')
  const paired = await next(topLevel)
  await delay(150)
  assert.ok(paired.data.hasMask && paired.data.kind === 'dialog')
  assert.equal(detections.length, topLevel + 1, '页面根下的遮罩与弹窗也要合并')
  await settle(paired, 'remove', undefined, ['removed'])
  assert.equal(await js('!!document.querySelector(".ant-modal-mask")'), false)

  const staleButton = await mount(promotion)
  await js('const closeButton=promo.lastElementChild;closeButton.replaceWith(closeButton.cloneNode(true))')
  await settle(staleButton, 'click', 1, ['changed'])
  assert.deepEqual(await js('[!!promo,hits]'), [true, 2])
  const newButton = await next(staleButton.sampleId)
  await settle(newButton, 'keep', undefined, ['kept'])
  const quick = detections.length
  await js('promo.hidden=true')
  await js('promo.hidden=false')
  const reopened = await next(quick)
  await settle(reopened, 'keep', undefined, ['kept'])
  const count = await mount('<div role="dialog">公告 5秒后关闭<button>关闭</button></div>')
  await js('host.firstChild.firstChild.data="公告 4秒后关闭"')
  await settle(count, 'remove', undefined, ['changed'])
  const stable = await next(count.sampleId)
  assert.match(stable.data.text, /4秒/)
  await js('host.firstChild.firstChild.data="公告 3秒后关闭"')
  await settle(stable, 'remove', undefined, ['changed'])
  await delay(1400)
  assert.equal(detections.length, stable.sampleId, '同一次弹窗最多再取一个稳定样本')

  const moved = await mount(mask + '<div role="dialog">公告<button onclick="document.body.append(this.parentNode.previousElementSibling);this.parentNode.remove()">关闭</button></div>')
  await settle(moved, 'click', 0, ['closed', 'changed'])
  assert.equal(await js('!!document.querySelector("body > .ant-modal-mask")'), true, '不得删除等待期间移位的原遮罩')
  const standalone = await next(moved.sampleId)
  await settle(standalone, 'remove', undefined, ['removed'])

  const together = detections.length
  await mount(mask + '<div class="ant-modal">第一条公告</div>' + mask + '<div class="ant-modal">第二条公告</div>')
  await next(together + 1)
  await delay(150)
  const pairs = detections.slice(together)
  assert.equal(pairs.length, 2, '同页两个弹窗及其遮罩只留两个样本')
  assert.ok(pairs.every(pair => pair.data.hasMask && pair.data.kind === 'dialog'))
  await settle(pairs[0], 'remove', undefined, ['removed'])
  assert.equal(await js('host.children.length'), 2)
  await settle(pairs[1], 'remove', undefined, ['removed'])
  assert.equal(await js('host.children.length'), 0)

  const clean = await mount('<div class="notice" style="position:fixed">低效计划清理通知<button onclick="hits++">去删除</button></div>')
  assert.ok(clean.data.removable)
  assert.deepEqual(clean.data.safeClose, [])
  await settle(clean, 'remove', undefined, ['removed'])
  assert.deepEqual(await js('[hits,host.children.length]'), [2, 0])
  const filled = await mount('<div role="dialog">营销提示<button>关闭</button></div>')
  await js('host.firstChild.insertAdjacentHTML("beforeend",\'<input value="private">\')')
  await settle(filled, 'remove', undefined, ['changed', 'blocked'])
  const form = await next(filled.sampleId)
  assert.equal(form.data.guard, 'form')
  assert.doesNotMatch(JSON.stringify(form.data), /private/)
  await settle(form, 'click', 0, ['blocked'])
  const late = detections.length
  await js('host.innerHTML="";document.body.insertAdjacentHTML("beforeend",' + JSON.stringify(mask) + ')')
  const stray = await next(late)
  await js('app.innerHTML=\'<div role="dialog">登录验证</div>\'')
  await settle(stray, 'remove', undefined, ['blocked', 'changed'])
  assert.equal(await js('!!document.querySelector(".ant-modal-mask")'), true, '遮罩等待期间挂载验证面板后必须保留')
  await next(late + 1)
  await js('app.textContent="业务页面";host.replaceChildren();document.querySelector(".ant-modal-mask").remove()')
  await delay(140)
  const baseline = verification.length
  const login = await mount('<div role="dialog">登录<input type="password"></div><div role="slider" aria-label="音量">50%</div>' +
    '<div class="carousel"><div class="slick-slider"><img width="50" height="30"><div class="slider">新品展示</div></div></div>' +
    '<div hidden title="滑块验证码">拖动滑块</div>')
  await settle(login, 'keep', undefined, ['kept'])
  assert.equal(verification.length, baseline, '普通登录、轮播广告、隐藏节点和音量控件不能触发验证码提醒')
  for (const challenge of [
    '<div class="secsdk-captcha-drag-wrapper"><canvas></canvas></div>',
    '<div id="verify_center_box"><img width="150" height="65"></div>',
    '<iframe title="滑动验证" srcdoc="验证页面"></iframe>',
    '<canvas aria-label="完成拼图"></canvas>',
    '<canvas class="puzzle"></canvas>',
    '<div>请拖动拼图完成验证</div>',
    '<div>请向右滑动完成拼图<img width="160" height="80"><div class="slider-handle">向右滑动</div></div>',
    '<div class="puzzle-slider"><img width="160" height="80"><div class="slider-handle">向右滑动</div></div>',
    '<div class="puzzle-slider"><span>向右滑动</span></div>',
    '<span>请向右滑动</span><span>完成拼图</span>',
    '<div>按住滑块，拖动到最右边</div>',
    '<div><img width="160" height="80"><div role="slider" style="width:90px;height:30px"></div></div>',
  ]) {
    const index = verification.length
    const captcha = await mount(mask + '<div role="dialog">公告' + challenge + '<button onclick="hits++">关闭</button></div>')
    await waitForState(true, index)
    assert.equal(captcha.locked, true)
    assert.equal(captcha.data.guard, 'auth')
    assert.deepEqual([captcha.data.text, captcha.data.buttons, captcha.data.safeClose, captcha.data.removable], ['', [], [], false])
    await settle(captcha, 'remove', undefined, ['blocked'])
    assert.deepEqual(await js('[hits,host.children.length]'), [2, 2])
    await js('host.hidden=true')
    await waitForState(false, index + 1)
    assert.deepEqual(verification.slice(index), [true, false])
    await js('host.replaceChildren();host.hidden=false')
  }

  const delayedIndex = verification.length
  const blank = await mount(mask)
  blank.accept({ sampleId: blank.sampleId, action: 'remove' })
  await delay(180)
  await js('app.innerHTML=\'<div id="captcha_box"><canvas></canvas></div>\'')
  await waitForState(true, delayedIndex)
  await resultOf(blank, ['changed', 'blocked'])
  assert.equal(await js('!!host.querySelector(".ant-modal-mask")'), true, '空白遮罩先显示，延迟挂载的验证码也要保留')
  await js('host.replaceChildren();app.replaceChildren()')
  await waitForState(false, delayedIndex + 1)

  const shellIndex = verification.length
  const shell = await mount('<div class="cover"></div>')
  assert.equal(shell.data.removable, false)
  await settle(shell, 'remove', undefined, ['blocked'])
  await delay(1500)
  assert.equal(await js('!!host.firstElementChild'), true, '未知全屏节点没有随时间自动获得删除权限')
  await js('host.firstChild.innerHTML=\'<div id="captcha_container">拖动滑块</div>\'')
  await waitForState(true, shellIndex)
  await js('host.replaceChildren()')
  await waitForState(false, shellIndex + 1)

  const pendingIndex = verification.length
  const pending = await mount(mask + promotion)
  await js('app.innerHTML=\'<div class="geetest_panel"><canvas></canvas></div>\'')
  await waitForState(true, pendingIndex)
  await settle(pending, 'click', 1, ['changed', 'blocked'])
  assert.deepEqual(await js('[hits,host.children.length]'), [2, 2], '验证码出现后不能执行等待中的安全关闭动作')
  await js('host.replaceChildren();app.replaceChildren()')
  await waitForState(false, pendingIndex + 1)

  const transient = verification.length
  const revoked = await mount(promotion)
  await js('app.innerHTML="<span>等待中</span>";app.firstChild.firstChild.data="滑动完成验证"')
  await waitForState(true, transient)
  await js('app.firstChild.firstChild.data="已通过"')
  await waitForState(false, transient + 1)
  await settle(revoked, 'click', 1, ['blocked', 'changed'])
  assert.deepEqual(await js('[hits,!!promo]'), [2, true], '手动验证结束后仍须丢弃此前的关闭授权')

  const fallbackIndex = verification.length
  const fallback = await mount(mask + '<div role="dialog">公告<button onclick="app.innerHTML=\'&lt;canvas title=滑块验证&gt;&lt;/canvas&gt;\'">关闭</button></div>')
  await settle(fallback, 'click', 0, ['changed', 'blocked'])
  await waitForState(true, fallbackIndex)
  assert.deepEqual(await js('[!!app.querySelector("canvas"),host.children.length]'), [true, 2], '点击后出现滑块时冻结删除回退和配套遮罩清理')
  await js('host.replaceChildren();app.replaceChildren()')
  await waitForState(false, fallbackIndex + 1)
  await until(() => blocked.at(-1) === false, '人工验证与面板消失后解除暂停')
  assert.ok(detections.every(item => item.locked === true))
  for (const path of ['login', 'oauth/authorize', 'captcha', '?key=private', '?token=private']) {
    const index = detections.length
    await wc.loadURL('https://sample.invalid/' + path)
    const protectedPage = await next(index)
    assert.deepEqual([protectedPage.data.guard, protectedPage.data.text, protectedPage.data.buttons], ['auth', '', []])
    await settle(protectedPage, 'remove', undefined, ['blocked'])
    assert.equal(await js('!!promo'), true)
  }
  const finalCount = detections.length
  await wc.loadURL('http://sample.invalid/')
  await delay(200)
  assert.equal(detections.length, finalCount, '不监听非 HTTPS 文档')
  wc.close()
  win.destroy()
}

app.whenReady().then(run).then(() => app.quit(), error => { console.error(error); app.exit(1) })
