import {useEffect,useId,useRef,useState} from 'react'
import {clean} from './common.ts'
import {Icon} from './Icon.tsx'
import type {UpdateRuntime,UpdateState} from './updates.ts'
import './updates.css'

const mb=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB'

export function SoftwareUpdate({api,settings=false}:{api:UpdateRuntime;settings?:boolean}) {
  const heading=useId()
  const dialog=useRef<HTMLDialogElement>(null)
  const [info,setInfo]=useState<UpdateState>()
  const [error,setError]=useState('')
  useEffect(()=>{
    let stale=false
    const off=api.onChange(value=>{stale=true;setInfo(value);setError('')})
    void api.state().then(value=>{if(!stale)setInfo(value)},()=>{if(!stale)setError('无法读取当前版本。')})
    return ()=>{stale=true;off()}
  },[api])
  const {phase,mode,current,version,received=0,size}=info??{}
  const available=!!version
  const percent=size?Math.floor(received/size*100):undefined
  const title=settings?'查看版本与更新':available?'软件更新，有新版本':'软件更新'
  const label=phase==='downloading'?'正在下载':phase==='ready'?'更新就绪':available?'有新版本':'软件更新'
  async function action(key:'check'|'download'|'install') {
    setError('')
    try {setInfo(await api[key]())}
    catch {setError('更新操作未完成，请稍后重试。')}
  }
  return <>
    <button type="button" className={'update-button'+(available?' available':'')} aria-haspopup="dialog"
      aria-label={title} title={title} onClick={()=>dialog.current?.showModal()}>
      <Icon name={available?'download':'refresh'}/><span>{settings?title:label}</span>
    </button>
    <dialog ref={dialog} className="update-dialog" aria-labelledby={heading}>
      <header>
        <h2 id={heading}>软件更新</h2>
        <button className="plain square" aria-label="关闭软件更新" onClick={()=>dialog.current?.close()}><Icon name="close"/></button>
      </header>
      <p>PushCenter {current} {mode==='portable'?'免安装版':mode==='installer'?'安装版':'本地运行'}</p>
      <div className="update-summary" role="status">
        <strong>{!info?'正在读取版本':!mode?'当前运行方式不支持就地更新':phase==='checking'?'正在检查 GitHub 正式版':
          phase==='latest'?'已是最新版本':phase==='error'?'未能检查更新':phase==='installing'?'正在准备重启':
          phase==='ready'?'已校验版本 '+version:phase==='downloading'?'正在下载 '+version:
          available?'发现新版本 '+version:'从 GitHub 获取正式版'}</strong>
        {phase==='downloading'?<>
          <progress aria-label="下载更新进度" value={size?received:undefined} max={size??1}/>
          <small>{percent===undefined?'已下载 '+mb(received):percent+'%  '+mb(received)+' / '+mb(size!)}</small>
        </>:<p>{!mode?'请从安装版或免安装版启动软件。':phase==='ready'?'请先保存临时内容。更新会保留本机配置和历史数据。':
          phase==='available'?'下载后会核对 SHA-256，确认重启后才会安装。':
          '可在设置中管理自动检查。安装前会先征求你的确认。'}</p>}
      </div>
      {(error||info?.message) && <p role="alert">{clean(error||info?.message||'')}</p>}
      <footer>
        <button onClick={()=>dialog.current?.close()}>{phase==='downloading'?'后台下载':'关闭'}</button>
        {phase==='ready' && info?.message ? <button onClick={()=>action('download')}>重新下载</button>:
          (phase==='available'||phase==='ready') && <button onClick={()=>action('check')}>检查更新</button>}
        {mode && phase!=='downloading' && (phase==='ready'?<button className="primary" onClick={()=>action('install')}>重启并更新</button>:
          phase==='available'?<button className="primary" onClick={()=>action('download')}><Icon name="download"/>下载更新</button>:
          <button className="primary" disabled={phase==='checking'||phase==='installing'}
            onClick={()=>action('check')}>检查更新</button>)}
      </footer>
    </dialog>
  </>
}
