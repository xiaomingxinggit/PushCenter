import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {checkRelease,UpdateManager} from '../electron/main/updates.ts'

const repo='https://github.com/xiaomingxinggit/PushCenter'
const version='0.10.0'
const body='fake-update'
const hash=createHash('sha256').update(body).digest('hex')
const files=['Setup','Portable'].map(mode=>{
  const name='PushCenter-'+mode+'-'+version+'.exe'
  return {name,browser_download_url:repo+'/releases/download/v'+version+'/'+name,size:body.length,digest:'sha256:'+hash,state:'uploaded'}
})
const release={tag_name:'v'+version,prerelease:false,draft:false,assets:files}
const source=(data:unknown)=>async()=>Response.json(data)

test('更新按数字比较正式版，只从原仓库选择与当前安装方式匹配的附件',async()=>{
  for (const [index,mode] of (['installer','portable'] as const).entries()) {
    const item=await checkRelease(mode,'0.9.2',source(release))
    assert.equal(item?.url,files[index].browser_download_url)
    assert.equal(item?.sha256,hash)
    for(const current of ['1.0.0',version]) assert.equal(await checkRelease(mode,current,source(release)),undefined)
    const invalid=[{draft:true},{prerelease:true},{tag_name:'v1.0.0-rc.1'},{assets:[]},
      {assets:[{...files[index],digest:null}]},{assets:[{...files[index],size:2**31}]},
      {assets:[{...files[index],browser_download_url:'https://example.com/f.exe'}]}]
    for (const patch of invalid) await assert.rejects(checkRelease(mode,'0.1.0',source({...release,...patch})))
  }
})

test('接口限流仅接受同仓库发布页上绑定当前文件名的校验值',async()=>{
  const html=(name:string)=>async(url:string)=>{
    if(url.startsWith('https://api.github.com/')) return new Response(null,{status:403})
    if(url===repo+'/releases/latest') return Response.redirect(repo+'/releases/tag/v'+version)
    assert.equal(url,repo+'/releases/expanded_assets/v'+version)
    return new Response('<a href="'+new URL(files[1].browser_download_url).pathname+'"></a>'+
      '<clipboard-copy id="clipboard-button-sha256:'+hash+'" aria-label="Copy to clipboard digest for '+name+'"></clipboard-copy>')
  }
  assert.equal((await checkRelease('portable','0.2.0',html(files[1].name)))?.sha256,hash)
  await assert.rejects(checkRelease('portable','0.2.0',html(files[0].name)))
})

test('下载校验成功才允许本机确认。并发只下载一次，忙时保留已核验文件，失败不会退出',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pc-update-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  let downloads=0,launches=0,busy=true
  const manager=new UpdateManager({current:'0.9.0',mode:'installer',root,notify:()=>{},fetch:async url=>{
    if(url.startsWith('https://api.github.com/'))return Response.json(release)
    if(url===files[0].browser_download_url)return Response.redirect('https://release-assets.githubusercontent.com/test')
    assert.equal(url,'https://release-assets.githubusercontent.com/test')
    downloads++
    return new Response(body)
  }})
  assert.equal((await manager.check()).phase,'available')
  await Promise.all([manager.download(),manager.download()])
  assert.equal(downloads,1)
  assert.equal(manager.state.phase,'ready')
  const install=()=>manager.install(async(mode,file,digest)=>{
    if(busy)throw new Error('采集中')
    assert.equal(mode,'installer')
    assert.equal(await readFile(file,'utf8'),body)
    assert.equal(digest,hash)
    launches++
  })
  await install()
  assert.equal(manager.state.phase,'ready')
  assert.match(manager.state.message??'',/采集中/)
  await manager.install(async()=>{throw new Error('更新包校验失败，请重新下载。')})
  assert.equal((await manager.download()).phase,'ready')
  assert.equal(downloads,2)
  assert.equal((await manager.check()).phase,'ready')
  busy=false
  await Promise.all([install(),install()])
  assert.equal(launches,1)
})

test('下载拒绝错误内容、错误长度和外站重定向，清除临时文件',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pc-reject-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  for(const response of [new Response('junk-update'),new Response(body+'!'),Response.redirect('https://github.com.example.org/bad')]){
    const manager=new UpdateManager({current:'0.1.0',mode:'portable',root,notify:()=>{},fetch:async url=>{
      if(url.startsWith('https://api.github.com/'))return Response.json(release)
      assert.equal(url,files[1].browser_download_url)
      return response
    }})
    await manager.check()
    await manager.download()
    assert.equal(manager.state.phase,'available')
    assert.ok(manager.state.message)
    await manager.install(async()=>assert.fail('不允许安装'))
    assert.deepEqual(await readdir(root),[])
  }
})
