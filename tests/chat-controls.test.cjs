const {test} = require('node:test')
const {execFile, execFileSync} = require('node:child_process')
const {promisify} = require('node:util')
const {mkdtempSync, rmSync} = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')

// 只编译会话和图片逻辑。测试替身不含 P/Invoke、真实 UIA 或系统剪贴板。
test('使用合成钉钉窗口核验搜索卡片、会话控件和单次提交', {skip:process.platform !== 'win32', concurrency:4}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-chat-controls-'))
  t.after(() => rmSync(dir, {recursive:true, force:true, maxRetries:3}))
  const exe = join(dir, 'chat.exe')
  const framework = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  execFileSync(join(framework, 'csc.exe'), [
    '/noconfig', '/nologo', '/platform:x64', '/utf8output', '/codepage:65001',
    '/r:System.dll', '/r:System.Core.dll', '/r:System.Drawing.dll', '/r:' + join(framework, 'WPF', 'WindowsBase.dll'),
    '/out:' + exe, ...['ContactMatch', 'Contact', 'StudioGroup', 'PictureSender', 'ChatControls'].map(name => join('native', name + '.cs')),
    join('tests', 'ChatControlsTests.cs'),
  ], {windowsHide:true, stdio:'inherit'})
  const scenarios = ['group', 'ocr', 'conflict', 'wrong-tag', 'wrong-company', 'duplicate', 'draft', 'soft-timeout',
    'direct-contact', 'search-contact', 'copy-contact', 'ocr-contact', 'contact-head', 'send', 'stale-control', 'late-editor',
    'post-paste-change', 'post-click-timeout', 'post-click-change', 'post-click-replace', 'submit-hover-overlay', 'submit-hover-identity',
    ...['paste', 'submit'].flatMap(step => ['identity', 'focus', 'draft', 'clipboard', 'covered', 'offscreen', 'cancel', 'background'].map(reason => step + '-' + reason)),
    'prepare-cancel', 'prepare-identity', 'prepare-draft']
  const run = promisify(execFile)
  const cases = [...scenarios.map(scenario => [scenario]),
    ['send','抖音数据-日报.png'], ['direct-contact','抖音数据-周报.png'], ['copy-contact','抖音数据-月报.png']]
  await Promise.all(cases.map(args => t.test(args.join(' '), async () => {
    const [scenario] = args
    const task = run(exe, args, {windowsHide:true, timeout:12000, env:{...process.env, TEMP:dir, TMP:dir}})
    task.child.stdin.end(scenario.endsWith('contact')
      ? '小林\n林测试\n运营主管\n测试公司-测试部\n' : '测试群\n测试公司\n15\nconfidential\n')
    await task
  })))
})
