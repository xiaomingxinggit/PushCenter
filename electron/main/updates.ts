import {createHash} from 'node:crypto'
import {mkdir,mkdtemp,open,readdir,rm,stat} from 'node:fs/promises'
import {join} from 'node:path'
import type {Installation,UpdateState} from '../../src/center/updates.ts'

const repo='xiaomingxinggit/PushCenter'
const releases='https://github.com/'+repo+'/releases'
const maxSize=512*1024*1024
type Request=(url:string,options:RequestInit)=>Promise<Response>
type Asset={version:string;name:string;url:string;sha256:string;size?:number}
type Options={current:string;mode?:Installation;root:string;notify:(state:UpdateState)=>void;fetch?:Request}
type Launch=(mode:Installation,file:string,sha256:string)=>Promise<void>

function versionParts(value:string) {
  if(!/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.test(value)) throw new Error('无法核对正式版版本号。')
  return value.split('.').map(Number)
}

function newer(tag:string,current:string,mode:Installation) {
  if(typeof tag!=='string'||!tag.startsWith('v')) throw new Error('GitHub 正式版标签无效。')
  const version=tag.slice(1)
  const local=versionParts(current), remote=versionParts(version)
  const i=remote.findIndex((n,i)=>n!==local[i])
  if(i<0||remote[i]<local[i]) return
  const name='PushCenter-'+(mode==='installer'?'Setup':'Portable')+'-'+version+'.exe'
  return {version,name,url:releases+'/download/'+tag+'/'+name}
}

const options=(ms:number):RequestInit=>({redirect:'manual',signal:AbortSignal.timeout(ms),
  headers:{'User-Agent':'PushCenter-Desktop','Accept':'application/vnd.github+json'}})
const validSize=(size:number)=>Number.isSafeInteger(size)&&size>0&&size<=maxSize
const digestError='无法核对该版本的更新文件和 SHA-256 校验值。'

// 公网出口共用 API 配额。限流时只认同仓库 latest 的跳转和 GitHub 生成的附件摘要。
async function fallback(mode:Installation,current:string,request:Request) {
  const init={...options(18000),headers:{'User-Agent':'PushCenter-Desktop','Accept':'text/html'}}
  const latest=await request(releases+'/latest',init)
  const location=latest.headers.get('location')
  if(![301,302,307,308].includes(latest.status)||!location) throw new Error('暂时无法连接 GitHub 发布页，请稍后重试。')
  const target=new URL(location,releases).href
  if(!target.startsWith(releases+'/tag/')) throw new Error(digestError)
  const item=newer(target.slice((releases+'/tag/').length),current,mode)
  if(!item)return
  const response=await request(releases+'/expanded_assets/v'+item.version,init)
  if(!response.ok) throw new Error(digestError)
  const html=await response.text()
  const links=html.match(/<clipboard-copy\b[^>]*>/gi)?.filter(s=>s.includes('aria-label="Copy to clipboard digest for '+item.name+'"'))
  const sha256=links?.length===1 && links[0].match(/\bid="clipboard-button-sha256:([0-9a-f]{64})"/i)?.[1]
  if(!sha256||!html.includes('href="'+new URL(item.url).pathname+'"')) throw new Error(digestError)
  return {...item,sha256:sha256.toLowerCase()}
}

export async function checkRelease(mode:Installation,current:string,request:Request=fetch):Promise<Asset|undefined> {
  const res=await request('https://api.github.com/repos/'+repo+'/releases/latest',options(15000)).catch(()=>undefined)
  if(!res||[403,429,502,503,504].includes(res.status)) return fallback(mode,current,request)
  if(!res.ok) throw new Error('GitHub 正式版查询失败，请稍后重试。')
  const info=await res.json()
  if(info.draft!==false||info.prerelease!==false)throw new Error('尚未发布正式版。')
  const item=newer(info.tag_name,current,mode)
  if(!item)return
  if(!Array.isArray(info.assets))throw new Error(digestError)
  const matches=info.assets.filter((a:{name:string})=>a.name===item.name)
  const asset=matches[0]
  if(matches.length!==1||asset.state!=='uploaded'||asset.browser_download_url!==item.url||
    !validSize(asset.size)||!/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) throw new Error(digestError)
  return {...item,sha256:asset.digest.slice(7).toLowerCase(),size:asset.size}
}

async function downloadAsset(item:Asset,file:string,request:Request,progress:(received:number,size?:number)=>void) {
  const init={...options(15*60_000),headers:{'User-Agent':'PushCenter-Desktop','Accept':'application/octet-stream'}}
  let res=await request(item.url,init)
  for(let n=0;n<3 && [301,302,303,307,308].includes(res.status);n++) {
    const url=URL.parse(res.headers.get('location')??'')
    await res.body?.cancel()
    if(!url||url.protocol!=='https:'||url.port||url.username||url.password||
       !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname)) {
      throw new Error('更新文件指向了非预期地址，已停止下载。')
    }
    res=await request(url.href,init)
  }
  if(res.status!==200||!res.body)throw new Error('GitHub 下载失败，请稍后重试。')
  const size=item.size??(Number(res.headers.get('content-length'))||undefined)
  if(size!==undefined&&!validSize(size))throw new Error(digestError)
  const hash=createHash('sha256')
  const writer=await open(file,'wx')
  let received=0,last=0
  try {
    for await (const bytes of res.body) {
      received+=bytes.byteLength
      if(received>(size??maxSize)) throw new Error(digestError)
      hash.update(bytes)
      await writer.writeFile(bytes)
      if(Date.now()-last>120){progress(received,size);last=Date.now()}
    }
    if(!received||(size!==undefined && received!==size)||hash.digest('hex')!==item.sha256) {
      throw new Error('更新文件校验失败，已取消安装。请重新下载。')
    }
    await writer.sync()
  } finally {await writer.close()}
}

function message(reason:unknown,fallback:string) {
  return reason instanceof Error && /[\u4e00-\u9fff]/.test(reason.message) ? reason.message : fallback
}

export class UpdateManager {
  state:UpdateState
  private config:Options
  private asset?:Asset
  private file?:string
  constructor(config:Options) {
    this.config=config
    this.state={current:config.current,mode:config.mode,phase:'idle'}
  }
  private set(patch:Partial<UpdateState>) {
    this.state={...this.state,message:undefined,...patch}
    this.config.notify(this.state)
    return this.state
  }
  async check() {
    const {mode,current,fetch}=this.config
    if(!mode||!['idle','latest','available','error','ready'].includes(this.state.phase))return this.state
    const previous=this.state.phase
    this.set({phase:'checking'})
    try {
      const next=await checkRelease(mode,current,fetch)
      const verified=this.file && next && next.version===this.asset?.version && next.sha256===this.asset.sha256
      if(!verified)this.file=undefined
      this.asset=next
      return this.set({phase:verified?'ready':next?'available':'latest',version:next?.version,size:next?.size})
    } catch(e) {
      return this.set({phase:this.asset?previous:'error',message:message(e,'无法检查更新，请检查网络后重试。')})
    }
  }
  async download() {
    const item=this.asset
    if(!item||!['available','ready'].includes(this.state.phase))return this.state
    this.file=undefined
    this.set({phase:'downloading',received:0,size:item.size})
    let folder:string|undefined
    try {
      await mkdir(this.config.root,{recursive:true})
      folder=await mkdtemp(join(this.config.root,'package-'))
      const file=join(folder,item.name)
      await downloadAsset(item,file,this.config.fetch??fetch,(received,size)=>this.set({received,size}))
      this.file=file
      return this.set({phase:'ready'})
    } catch(e) {
      if(folder)await rm(folder,{recursive:true,force:true}).catch(()=>{})
      return this.set({phase:'available',message:message(e,'下载未完成，请检查网络和磁盘空间后重试。')})
    }
  }
  async install(launch:Launch) {
    const {mode}=this.config
    if(!mode||!this.asset||!this.file||this.state.phase!=='ready')return this.state
    this.set({phase:'installing'})
    try {
      await launch(mode,this.file,this.asset.sha256)
      return this.state
    } catch(e) {
      return this.set({phase:'ready',message:message(e,'无法启动更新，请稍后再试。')})
    }
  }
  async prune() {
    const root=this.config.root
    for(const entry of await readdir(root,{withFileTypes:true}).catch(()=>[])) {
      if(!entry.isDirectory()||!/^package-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
      const path=join(root,entry.name)
      const info=await stat(path).catch(()=>null)
      if(info && info.mtimeMs<Date.now()-86400000) await rm(path,{recursive:true,force:true}).catch(()=>{})
    }
  }
}
