const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

test('钉钉搜索和会话匹配严格核验个人身份、群名称、企业及标识', {skip:process.platform !== 'win32'}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pc-contact-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const out=join(dir,'verify.exe')
  const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  execFileSync(compiler,['/nologo','/codepage:65001','/utf8output','/out:'+out,join('native','ContactMatch.cs'),join('tests','ContactMatchTests.cs')],{stdio:'inherit'})
  execFileSync(out)
  await t.test('跨进程核对与提交严格分开，普通群显式传入，旧记录按保密群处理',async ()=>{
    const {studioGroup,reportGroup}=await import('../electron/main/dingtalk.ts')
    const legacy={name:'直播测试群',organization:'测试公司',members:18}
    const internal={...legacy,name:'日报 A组（上海）',confidential:false}
    const id='a'.repeat(32)
    await reportGroup(out,internal)
    await reportGroup(out,internal,{id,filename:'抖店-日报.png'})
    await reportGroup(out,internal,{id,filename:'视频组-周报.png'})
    await reportGroup(out,internal,{id,filename:'拼多多-月报.png'})
    await reportGroup(out,legacy,{id,filename:'直播间-日报.png'})
    await studioGroup(out,legacy,{id,filename:'直播间-日报.png'})
  })
})

test('日报群只在提交前明确核验中止时允许撤销防重记录', async ()=>{
  const {deliveryError,StudioGroupBlocked}=await import('../electron/main/dingtalk.ts')
  const blocked=['STUDIO_GROUP_BLOCKED','ERROR 聊天输入框有草稿']
  const classify=(code,lines)=>deliveryError('send-report-group',code,lines)
  assert.ok(classify(1,blocked) instanceof StudioGroupBlocked)
  for (const marker of ['STUDIO_GROUP_VERIFIED','SUBMITTING','PICTURE_SUBMITTED']) {
    assert.ok(!(classify(1,[...blocked,marker]) instanceof StudioGroupBlocked))
  }
  assert.ok(!(classify(null,blocked) instanceof StudioGroupBlocked))
  assert.ok(!(classify(1,['ERROR 核验失败']) instanceof StudioGroupBlocked))
  assert.match(classify(1,['SUBMITTING','ERROR 进程中断']).message,/避免重复发送/)
})

test('启动原生助手前拒绝非日报、错误的群类型和多行身份，主播日报专用入口仍只接收主播图',async ()=>{
  const {studioGroup,reportGroup}=await import('../electron/main/dingtalk.ts')
  const target={name:'测试群',organization:'测试公司',members:18}
  const report={id:'a'.repeat(32),filename:'抖店-日报.png'}
  await assert.rejects(studioGroup('',target,report),/日报/)
  await assert.rejects(studioGroup('',{...target,confidential:false}),/保密/)
  for (const filename of ['../抖店-日报.png','抖店-年报.png','日报.html','直播间-日报.png\n']) {
    await assert.rejects(reportGroup('',target,{...report,filename}),/日报/)
  }
  for (const patch of [{name:'测试群\n其他群'},{organization:'测试公司\n2\n普通'},{confidential:'false'}]) {
    await assert.rejects(reportGroup('',{...target,...patch}),/群/)
  }
})
