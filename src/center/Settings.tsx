import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { KeySettings } from './AssistantPanel.tsx'
import { Startup } from './DailySchedule.tsx'
import { Icon } from './Icon.tsx'
import { Recipients } from './Recipients.tsx'
import { ProfileTransfer } from './ShopBrowserPanel.tsx'
import { SoftwareUpdate } from './SoftwareUpdate.tsx'
import { clean } from './common.ts'
import { shopLabels } from './shops.ts'
import { defaultPreferences, type Preferences, type PreferencesRuntime } from './preferences.ts'
import type { AssistantRuntime, AssistantStatus } from './assistant.ts'
import './settings.css'

type Row = { title:string; detail:string; control?:ReactNode; keywords?:string; below?:ReactNode }
type Section = { title:string; icon:ComponentProps<typeof Icon>['name']; rows:Row[] }
const message=(error:unknown)=>error instanceof Error?clean(error.message):'操作未完成，请重试。'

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

function FolderButton() {
  const [error,setError]=useState('')
  return <>
    <button type="button" onClick={()=>{
      setError('')
      void window.desktopRuntime?.modules.hostPerformance.openFolder().catch(e=>setError(message(e)))
    }}><Icon name="folder"/>打开排班文件夹</button>
    {error && <p role="alert">{error}</p>}
  </>
}

export function Settings({api}:{api:PreferencesRuntime}) {
  const desktop=window.desktopRuntime!
  const [selected,select]=useState('自动化')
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
    let active=true
    void api.read().then(value=>{if(active)setValues(value)},reason=>{if(active)setError(message(reason))})
    void desktop.browser?.state().then(value=>{if(active)setConfigured(value.configured)},
      reason=>{if(active)setShopError(message(reason))})
    void desktop.updates?.state().then(info=>{
      if(active)setVersion('PushCenter '+clean(info.current)+(info.mode==='portable'?' 免安装版':info.mode==='installer'?' 安装版':''))
    },()=>{})
    return ()=>{active=false}
  },[api,desktop])

  async function save(patch:Partial<Preferences>) {
    if (!values) return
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

  const sections:Section[]=[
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
      {title:'软件版本',detail:version||'PushCenter',keywords:'关于 软件更新 GitHub 安装包 免安装版',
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
      {title:'排班文件',keywords:'桌面 数据位置 Excel 下载',detail:'查看从钉钉同步的最新排班表。',control:<FolderButton/>}
    ]},
    {title:'钉钉收件人',icon:'users',rows:[
      {title:'常用联系人和群聊',keywords:'部门 企业 群资料 名单 新增 截图识别',
        detail:'新增或更新群聊时会打开钉钉核验资料。保存资料不会发送消息。',
        below:<Recipients manage/>}
    ]},
  ]
  if(desktop.assistant)sections.push({title:'AI 助手',icon:'sparkle',rows:[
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
