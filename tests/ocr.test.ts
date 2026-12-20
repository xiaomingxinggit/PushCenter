import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as ding from '../electron/main/dingtalk.ts'
import { parseScreenshot } from '../src/center/ocr.ts'

const person = { nickname:'小林', realName:'林测试', role:'运营主管', department:'测试公司-运营部-一组C' }
const group = { name:'直播测试群', organization:'测试公司', members:18 }

test('从单聊标题、副标题与搜索卡片中分别提取四项身份，部门保留完整公司路径', () => {
  for (const lines of [
    ['小林','林测试（测试公司-运营部-一组C | 运营主管）'],
    ['小林 林测试(测试公司-运营部-一组C｜运营主管)'],
    ['小林（姓名：林测试）','运营主管','测试公司-运营部-一组C'],
    ['小林 姓名 林测试','运营主管','测试公司-运营部-一组C'],
  ]) assert.deepEqual(parseScreenshot(lines,'person'),person)
})

test('名片允许标签和值分行或同一行，识别不同职位和完整部门标签', () => {
  assert.deepEqual(parseScreenshot([
    '钉钉昵称：小林 真实姓名：林测试','职位：','运营主管','完整部门：测试公司 / 运营部 / 一组C',
  ],'person'),person)
  assert.deepEqual(parseScreenshot([
    '昵 称 ： 小 林','姓 名 ： 林 测 试','职 务 ： 运 营 主 管','部门：测试公司 > 运营部 > 一组C',
  ],'person'),person)
})

test('群卡片分开人数和名称中的括号，保留名字中的空格并识别明确的保密状态', () => {
  assert.deepEqual(parseScreenshot(['直播测试群（18）内部群 保密','归属于 测试公司'],'group'),{...group,confidential:true})
  assert.deepEqual(parseScreenshot(['运营 A组（上海）-01_B (18人)','内部群','保密','归属于测试公司'],'group'),
    {...group,name:'运营 A组（上海）-01_B',confidential:true})
  assert.deepEqual(parseScreenshot(['群名称：直播测试群','所属企业：测试公司','群人数：18人','群类型：普通内部群'],'group'),
    {...group,confidential:false})
  assert.deepEqual(parseScreenshot(['直播测试群','内部群','归属于 测试公司','群成员（18）'],'group'),group)
  assert.deepEqual(parseScreenshot(['直播测试群 内部群 保密','归属于 测试公司','18人'],'group'),{...group,confidential:true})
  assert.deepEqual(parseScreenshot(['群名：直播测试群','归属于 测试公司 内部群 保密','人数：18'],'group'),
    {...group,confidential:true})
  assert.deepEqual(parseScreenshot(['群名：直播测试群','保密：否'],'group'),{name:group.name,confidential:false})
  assert.deepEqual(parseScreenshot(['群名称：运营组（2026）','群成员：18人'],'group'),{name:'运营组（2026）',members:18})
  assert.deepEqual(parseScreenshot(['群名称：直播测试群（18人）','所属公司：测试公司','保密标记：是'],'group'),
    {...group,confidential:true})
  assert.deepEqual(parseScreenshot(['群名：直播测试群（18）内部群 保密','归属于 测试公司'],'group'),{...group,confidential:true})
})

test('未展示的字段不能凭空补齐，资料冲突、外部群或无关文本不能混合回填', () => {
  assert.deepEqual(parseScreenshot(['真实姓名：林测试'],'person'),{realName:'林测试'})
  assert.deepEqual(parseScreenshot(['小林（姓名：林测试）'],'person'),{nickname:'小林',realName:'林测试'})
  assert.deepEqual(parseScreenshot(['群名：直播测试群','人数：1人','内部群'],'group'),{name:'直播测试群'})
  assert.deepEqual(parseScreenshot(['群名：保密资料群'],'group'),{name:'保密资料群'})
  assert.deepEqual(parseScreenshot(['内部群','归属于 测试公司'],'group'),{organization:group.organization})
  assert.deepEqual(parseScreenshot(['内部群','保密'],'group'),{confidential:true})
  assert.deepEqual(parseScreenshot(['群人数：18','群名称：','内部群','所属企业：测试公司'],'group'),
    {members:18,organization:group.organization})
  assert.deepEqual(parseScreenshot(['群类型：普通内部群','保密'],'group'),{})
  assert.deepEqual(parseScreenshot(['群名：直播测试群','外部群'],'group'),{})
  assert.deepEqual(parseScreenshot(['直播测试群（18）','其他群（18）'],'group'),{})
  assert.deepEqual(parseScreenshot(['小林（姓名：林测试）','小马（姓名：马测试）'],'person'),{})
  for (const kind of ['person','group'] as const) {
    assert.deepEqual(parseScreenshot(['下午开会','已读','发送'],kind),{})
  }
})

test('同名搜索卡片只在两项名称都可见时填入昵称和姓名，省略的部门层级不推断', () => {
  assert.deepEqual(parseScreenshot(['林测试 林测试','运营主管','测试公司-运营部-一组C'],'person'),{...person,nickname:'林测试'})
  assert.deepEqual(parseScreenshot(['林测试'],'person'),{})
  assert.deepEqual(parseScreenshot(['小林（姓名：林测试）','运营主管','测试公司-...-一组C'],'person'),
    {nickname:'小林',realName:'林测试'})
})

test('截图在启动 OCR 前校验 PNG、字节上限和解码像素数', async () => {
  const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415408d763f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082','hex')
  const large=Buffer.from(png)
  large.writeUInt32BE(9000,16)
  large.writeUInt32BE(9000,20)
  for (const data of [Buffer.alloc(0),Buffer.from('image.png'),png.subarray(0,12),large,Buffer.concat([png,Buffer.alloc(8*1024*1024)])]) {
    await assert.rejects(ding.recognizeScreenshot('',data),/PNG|截图/)
  }
})

test('本机 OCR 通过标准输入读取合成中文截图，不启动钉钉也不留下截图文件', { skip:process.platform!=='win32' }, async t => {
  const dir=await mkdtemp(join(tmpdir(),'pc-ocr-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}))
  execFileSync(process.execPath,['scripts/build-native.mjs',dir],{stdio:'inherit',windowsHide:true})
  const exe=join(dir,'ReadRoster.exe')
  const sample=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',String.raw`
    $ErrorActionPreference='Stop'
    if (-not ([Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]::AvailableRecognizerLanguages |
      Where-Object { $_.LanguageTag -like 'zh-*CN' })) {exit 0}
    Add-Type -AssemblyName System.Drawing
    $image=New-Object System.Drawing.Bitmap(780,250)
    $g=[System.Drawing.Graphics]::FromImage($image)
    $g.Clear([System.Drawing.Color]::White)
    $font=New-Object System.Drawing.Font('Microsoft YaHei',24)
    $g.DrawString('群名称：直播测试群',$font,[System.Drawing.Brushes]::Black,20,15)
    $g.DrawString('所属企业：测试公司',$font,[System.Drawing.Brushes]::Black,20,70)
    $g.DrawString('群人数：18人',$font,[System.Drawing.Brushes]::Black,20,125)
    $g.DrawString('部门：测试公司-运营部-一组C',$font,[System.Drawing.Brushes]::Black,20,180)
    $memory=New-Object System.IO.MemoryStream
    $image.Save($memory,[System.Drawing.Imaging.ImageFormat]::Png)
    [Console]::Write([Convert]::ToBase64String($memory.ToArray()))
  `],{cwd:dir,windowsHide:true,encoding:'utf8'})
  if (!sample) return t.skip('本机未安装 Windows 简体中文 OCR')
  const png=Buffer.from(sample,'base64')
  const lines=await ding.recognizeScreenshot(exe,png)
  assert.match(lines.join(''),/直播测试群.*测试公司.*18/)
  assert.match(lines.join(''),/测试公司-运营部-一组C/)
  assert.deepEqual(parseScreenshot(lines,'group'),group)
  assert.deepEqual(parseScreenshot(lines,'person'),{department:'测试公司-运营部-一组C'})
  const broken=Buffer.concat([png.subarray(0,33),png.subarray(-12)])
  await assert.rejects(ding.recognizeScreenshot(exe,broken),/PNG|截图/)
  assert.deepEqual(await readdir(dir),['ReadRoster.exe'])
})
