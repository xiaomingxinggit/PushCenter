// 离线复现钉钉文档的标签栏。只读取本测试进程的窗口，不触发关闭动作。
const {app,BrowserWindow}=require('electron')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')

const dir=process.argv.at(-1)
app.setPath('userData',dir)
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,skipTaskbar:true,focusable:false,opacity:0,width:880,height:220})
  const title='全新直播间排班表.xlsx'
  const tab=active=>'<div role="group" aria-label="'+title+'"><span>'+title+'</span>'+
    (active?'<button style="width:18px;height:18px"><svg></svg></button>':'')+'</div>'
  const html='<title>appName</title><div role="group" aria-label="文档首页"><img alt="home"></div>'+
    tab(false)+tab(false)+tab(true)+'<button>新建</button><button>更多</button>'
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html))
  win.showInactive()
  const handle=Number(win.getNativeWindowHandle().readBigInt64LE())
  // 不预先开启 Chromium 辅助功能，标签树可能在首次查询后才出现。
  const probe=`
    $ErrorActionPreference='Stop'
    $type=[Reflection.Assembly]::LoadFrom((Join-Path $pwd 'ReadRoster.exe')).GetType('ReadRoster')
    $flags=[Reflection.BindingFlags]'Static,NonPublic'
    $h=[IntPtr]${handle}
    $owner=$type.GetMethod('Pid',$flags).Invoke($null,@($h))
    if ($owner -ne ${process.pid}) {throw '测试窗口已切换'}
    $id=[Tuple[IntPtr,int,string,string]]::new($h,$owner,'dingtalkdoc','钉钉 - 文档')
    $tabs=$type.GetMethod('DocumentTabs',$flags).Invoke($null,@($id))
    if (!$tabs -or $tabs.Item1.Count -ne 3 -or $tabs.Item2 -ne 2 -or !$tabs.Item3) {
      throw '未识别到第三个同名标签的关闭按钮'
    }
  `
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',probe],
    {cwd:dir,windowsHide:true,timeout:10000})
  win.destroy()
  app.quit()
}).catch(error=>{console.error(error);app.exit(1)})
