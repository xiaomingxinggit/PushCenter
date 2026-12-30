import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { KeySettings } from './AssistantPanel.tsx'
import { Startup } from './DailySchedule.tsx'
import { Icon } from './Icon.tsx'
import { Recipients } from './Recipients.tsx'
import { ProfileTransfer } from './ShopBrowserPanel.tsx'
import { SoftwareUpdate } from './SoftwareUpdate.tsx'
import { defaultDouyinPictureScale, douyinPictureScales, parseDouyinPictureScale, type DouyinPictureScale } from './attachments.ts'
import { clean } from './common.ts'
import { shopLabels } from './shops.ts'
import { defaultPreferences, type Preferences, type PreferencesRuntime, type ScheduleLocation } from './preferences.ts'
import { useHostData } from '../modules/host-performance/session.tsx'
import { HighlightSettings } from '../modules/operations/HighlightSettings.tsx'
import type { AssistantRuntime, AssistantStatus } from './assistant.ts'
import './settings.css'

type Row = { title:string; detail:string; control?:ReactNode; keywords?:string; below?:ReactNode }
type Section = { title:string; icon:ComponentProps<typeof Icon>['name']; rows:Row[] }
const message=(error:unknown)=>error instanceof Error?clean(error.message):'操作未完成，请重试。'

const pictureScaleKey='pushcenter.douyinPictureScale'

function PictureScaleSettings({status}:{status:(value:string)=>void}) {
  const api=window.desktopRuntime?.modules.operations
  const [scale,setScale]=useState<DouyinPictureScale>()
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    async function read(){
      try {
        const value=api?await api.getPictureScale():Number(window.localStorage.getItem(pictureScaleKey)??defaultDouyinPictureScale)
        if(active)setScale(parseDouyinPictureScale(value))
      } catch(reason) {
        if(active)setError(api?message(reason):'无法读取图片清晰度，请重新选择。')
      } finally { if(active)setBusy(false) }
    }
    void read()
    return ()=>{active=false}
  },[api])

  async function save(next:DouyinPictureScale){
    if(busy||next===scale)return
    setBusy(true)
    setError('')
    status('正在保存…')
    try {
      if(api)setScale(parseDouyinPictureScale(await api.savePictureScale(next)))
      else {
        window.localStorage.setItem(pictureScaleKey,String(next))
        setScale(next)
      }
      status('已保存到本机')
    } catch(reason) {
      setError(api?message(reason):'无法保存图片清晰度，请允许浏览器使用本地存储。')
      status('')
    } finally { setBusy(false) }
  }
  return <>
    <div className="segmented" role="group" aria-label="图片清晰度" aria-busy={busy}>
      {douyinPictureScales.map(value=><button type="button" key={value} disabled={busy}
        aria-pressed={scale===value} onClick={()=>void save(value)}>{value} 倍</button>)}
    </div>
    {error&&<p role="alert">{error}</p>}
  </>
}

function AssistantKey({api}:{api:AssistantRuntime}) {
  const [state,update]=useState<AssistantStatus>()
  const [editing,setEditing]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    void api.status().then(value=>{if(active)update(value)},e=>{if(active)setError(message(e))})
    return ()=>{active=false}
  },[api])
  if (error) return <p role="alert">{error}</p>
  if (!state) return <small>正在读取密钥状态…</small>
  return editing?<KeySettings api={api} status={state} update={update} close={()=>setEditing(false)}/>:
    <div className="pref-key">
      <span>{state.configured?'已设置':state.available?'未设置':'本机加密不可用'}</span>
      <button type="button" onClick={()=>setEditing(true)}><Icon name="key"/>{state.configured?'管理密钥':'设置密钥'}</button>
    </div>
}

function ScheduleFolder({api}:{api:PreferencesRuntime}) {
  const data=useHostData()
  const [location,setLocation]=useState<ScheduleLocation>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    void api.scheduleFolder().then(value=>{if(active)setLocation(value)},e=>{if(active)setError(message(e))})
    return ()=>{active=false}
  },[api])

  async function run(action:'open'|'choose'|'reset') {
    setBusy(true)
    setError('')
    try {
      if (action==='open') return await data.api!.openFolder()
      const next=await api.scheduleFolder(action)
      setLocation(next)
      if (next.directory!==location?.directory && !data.roster.manual && !await data.resetFile()) {
        setError('目录已更改，未能刷新排班表。请检查文件后重新同步。')
      }
    } catch(e) {setError(message(e))}
    finally {setBusy(false)}
  }
  const locked=busy || !!data.busy || data.pending
  return <div className="pref-roster" aria-busy={busy}>
    <output aria-label="当前排班目录">{location?clean(location.directory):'正在读取排班目录…'}</output>
    <div>
      <button type="button" disabled={busy} onClick={()=>void run('open')}><Icon name="folder"/>打开排班文件夹</button>
      <button type="button" disabled={locked} onClick={()=>void run('choose')}>更改目录</button>
      <button type="button" className="plain" disabled={locked || (location?.isDefault && !location.warning)}
        onClick={()=>void run('reset')}>恢复默认目录</button>
    </div>
    {data.pending && <p>请在主播采集结束后更改目录。</p>}
    {(error || location?.warning) && <p role="alert">{error || location?.warning}</p>}
  </div>
}

export function Settings({api,douyin}:{api?:PreferencesRuntime;douyin:boolean}) {
  const desktop=window.desktopRuntime
  const [selected,select]=useState(douyin||!api?'抖音数据':'自动化')
  const [query,setQuery]=useState('')
  const search=useRef<HTMLInputElement>(null)
  const [values,setValues]=useState<Preferences>()
  const revision=useRef(0)
  const [status,setStatus]=useState('')
  const [error,setError]=useState('')
  const [configured,setConfigured]=useState<boolean>()
  const [shopError,setShopError]=useState('')
  const [version,setVersion]=useState('')
  useEffect(()=>{
    if(!api||!desktop)return
    let active=true
    void api.read().then(value=>{if(active)setValues(value)},reason=>{if(active)setError(message(reason))})
    void desktop.browser?.state().then(value=>{if(active)setConfigured(value.configured)},
      reason=>{if(active)setShopError(message(reason))})
    void desktop.updates?.state().then(info=>{
      if(active)setVersion('PushCenter '+clean(info.current)+(info.mode==='installer'?' 安装版':''))
    },()=>{})
    return ()=>{active=false}
  },[api,desktop])

  async function save(patch:Partial<Preferences>) {
    if (!values||!api) return
    const current=++revision.current
    setValues({...values,...patch})
    setError('')
    setStatus('正在保存…')
    try {
      const saved=await api.save(patch)
      if(current!==revision.current)return
      setValues(saved)
      setStatus('已保存到本机')
    } catch(reason) {
      const saved=await api.read().catch(()=>values)
      if(current!==revision.current)return
      setValues(saved)
      setStatus('')
      setError(message(reason))
    }
  }
  function toggle(key:'followAutomation'|'maximizeOnAutomation'|'autoCheckUpdates',title:string,detail:string,keywords=''):Row {
    return {title,detail,keywords,control:<input type="checkbox" className="pref-toggle" aria-label={title}
      disabled={!values} checked={(values??defaultPreferences)[key]} onChange={event=>void save({[key]:event.target.checked})}/>}
  }

  const reportSettings:Section={title:'抖音数据',icon:'chart',rows:[
    {title:'图片清晰度',detail:'抖音日报、周报和月报的整图复制、图片导出和推送共用此设置。默认 3 倍，倍率越高，图片越清晰，文件越大。',
      keywords:'分辨率 倍率 2倍 3倍 4倍 PNG 截图',control:<PictureScaleSettings status={setStatus}/>},
    {title:'指标高亮',detail:'抖音日报、周报和月报的涨跌幅始终红涨绿跌。指标数值默认灰色，开启后按规则高亮。',
      keywords:'颜色 好 差 涨跌 阈值 成交金额 净成交 GSV ROI 消耗 预估达人佣金 综合营销',
      below:<HighlightSettings/>}
  ]}
  const sections:Section[]=api&&desktop?[
    {title:'自动化',icon:'automation',rows:[
      toggle('followAutomation','跟随自动化','采集开始时打开内置浏览器，跟随当前店铺的操作和请求进度。关闭后留在原页面。','主播业绩 运营汇总 千川 罗盘'),
      toggle('maximizeOnAutomation','自动化开始时最大化窗口','采集、排班同步或钉钉任务开始时，最大化 PushCenter。关闭跟随也可单独使用。','窗口大小 全屏'),
      {title:'定时任务',detail:'管理日报的发送时间、收件人和启用状态。',keywords:'推送 计划 排班',
        control:<a href="#/schedule">管理任务<Icon name="right"/></a>},
      {title:'钉钉窗口',detail:'操作时主窗口居中，排班文档最大化。下载后关闭文档，任务结束后恢复钉钉原来的大小和位置，再最小化。',keywords:'还原 文档标签'}
    ]},
    {title:'启动与更新',icon:'refresh',rows:[
      {title:'登录 Windows 后自动运行',keywords:'开机 自启动',detail:'登录后在系统托盘运行，关闭主窗口时仍可执行定时任务。',control:<Startup settings/>},
      toggle('autoCheckUpdates','自动检查更新','启动时和运行期间每小时检查 GitHub 正式版。发现新版本后提醒你，由你决定何时安装。','通知 升级'),
      {title:'软件版本',detail:version||'PushCenter',keywords:'关于 软件更新 GitHub 安装包 安装版',
        control:desktop.updates && <SoftwareUpdate api={desktop.updates} settings/>}
    ]},
    {title:'店铺与数据',icon:'shop',rows:[
      {title:'店铺登录',keywords:'抖店 登录 千川 罗盘 内置浏览器 账号 切换',
        detail:configured?shopLabels().map(shop=>clean(shop.name)).join('、'):'在内置浏览器里分别登录三家店铺。',
        control:<a href="#/browser">管理店铺<Icon name="right"/></a>},
      {title:'三店配置',keywords:'导入 导出 配置文件 迁移 备份',
        detail:'迁移店铺和收件人资料。登录状态、历史报表和密钥保留在原电脑。',
        control:shopError?<span role="alert">{shopError}</span>:configured===undefined?<small>正在读取配置…</small>:
          desktop.browser && <ProfileTransfer api={desktop.browser} configured={configured} compact/>},
      {title:'排班表下载目录',keywords:'桌面 文件夹 数据位置 Excel 钉钉 保存 路径',
        detail:'手动同步和定时采集共用此目录。更改时会复制当前排班表，保留原件。',below:<ScheduleFolder api={api}/>}
    ]},
    reportSettings,
    {title:'钉钉收件人',icon:'users',rows:[
      {title:'常用联系人和群聊',keywords:'部门 企业 群资料 名单 新增 截图识别 删除联系人 删除群聊 移除 解绑',
        detail:'新增或更新群聊时会打开钉钉核验资料，不会发送消息。删除收件人只影响本机名单。',
        below:<Recipients manage/>}
    ]},
  ]:[reportSettings]
  if(desktop?.assistant)sections.push({title:'AI 助手',icon:'sparkle',rows:[
    {title:'默认模型',detail:'打开内置浏览器时使用该模型，当前对话也可以单独切换。',keywords:'DeepSeek Flash V4 Pro',
      control:<select aria-label="默认模型" value={values?.assistantModel??'deepseek-flash'} disabled={!values}
        onChange={e=>void save({assistantModel:e.target.value as Preferences['assistantModel']})}>
        <option value="deepseek-flash">DeepSeek Flash</option>
        <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
      </select>},
    {title:'DeepSeek API 密钥',detail:'密钥由系统加密保存在本机，导出配置时不会包含密钥。',keywords:'API Key 删除 替换',
      below:<AssistantKey api={desktop.assistant}/>}
  ]})

  const words=clean(query).toLowerCase().split(' ').filter(Boolean)
  const matches=sections.map(group=>({...group,rows:words.length?group.rows.filter(row=>{
    const content=[group.title,row.title,row.detail,row.keywords].join(' ').toLowerCase()
    return words.every(word=>content.includes(word))
  }):group.title===selected?group.rows:[]})).filter(group=>group.rows.length)
  return <main className="wrap pref-page" aria-label="设置">
    <header className="pref-heading">
      <h1>设置</h1>
      <div className="pref-search"><Icon name="search"/>
        <input ref={search} type="search" placeholder="搜索设置" aria-label="搜索设置" value={query}
          onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setQuery('')}}/>
      </div>
    </header>
    <div className="pref-layout">
      <aside>
        <nav aria-label="设置分类">
          {sections.map(group=><button key={group.title} type="button"
            aria-pressed={!words.length && group.title===selected} onClick={()=>{select(group.title);setQuery('')}}>
            <Icon name={group.icon}/>{group.title}
          </button>)}
        </nav>
        <small role="status" className="pref-status">
          <Icon name={status==='已保存到本机'?'check':'monitor'}/>{status||'本机设置'}
        </small>
      </aside>
      <div className="pref-content">
        {error && <p role="alert">{error}</p>}
        {words.length>0 && <div className="pref-results">
          <strong role="status">{matches.length?'找到 '+matches.reduce((count,g)=>count+g.rows.length,0)+' 项设置':'没有匹配的设置'}</strong>
          <button type="button" className="plain" onClick={()=>{setQuery('');search.current?.focus()}}>清除搜索</button>
        </div>}
        {matches.map(group=><section key={group.title} aria-label={group.title}>
          <h2>{group.title}</h2>
          {group.rows.map(row=><div className="pref-item" key={row.title}>
            <div className="pref-line">
              <div><h3>{row.title}</h3><p>{row.detail}</p></div>
              {row.control && <div className="pref-control">{row.control}</div>}
            </div>
            {row.below}
          </div>)}
        </section>)}
      </div>
    </div>
  </main>
}
