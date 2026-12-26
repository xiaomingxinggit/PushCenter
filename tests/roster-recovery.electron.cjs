// 只在隔离 Electron 的透明窗口上核验提示识别和归位，不点击桌面、不响应恢复操作。
const {app,BrowserWindow}=require('electron')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const dir=process.argv.at(-1)
app.setPath('userData',dir)
app.commandLine.appendSwitch('force-device-scale-factor','1')

app.whenReady().then(async()=>{
  const options={show:false,frame:false,skipTaskbar:true,focusable:false,opacity:0}
  const parent=new BrowserWindow({...options,width:800,height:460})
  parent.showInactive()
  const {x,y}=parent.getBounds()
  const make=async (detail,owned=true)=>{
    const child=new BrowserWindow({...options,parent:owned?parent:undefined,x:x+444,y:y+48,width:344,height:164,movable:false})
    const html='<title>是否恢复页面？</title><h2>是否恢复页面？</h2><button aria-label="不恢复并关闭提示">X</button>'+
      '<p>'+detail+'</p><button>恢复</button>'
    await child.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html))
    child.showInactive()
    return child
  }
  const prompt=await make('钉钉文档未正常关闭。')
  const wrong=await make('其他提示')
  const unrelated=await make('钉钉文档未正常关闭。',false)
  const hwnd=w=>Number(w.getNativeWindowHandle().readBigInt64LE())
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    $type=[Reflection.Assembly]::LoadFrom((Join-Path $pwd 'ReadRoster.exe')).GetType('ReadRoster')
    $flags=[Reflection.BindingFlags]'Static,NonPublic'
    $move=$type.GetMethod('WithRecoveryAside',$flags)
    if (!$move) {throw '缺少恢复提示避让逻辑'}
    $h=[IntPtr]${hwnd(parent)}
    $p=[IntPtr]${hwnd(prompt)}
    $rect=$type.GetNestedType('Rect',[Reflection.BindingFlags]'NonPublic')
    function Get-Bounds {
      $args2=[object[]]@($p,[Activator]::CreateInstance($rect))
      if (!$type.GetMethod('GetWindowRect',$flags).Invoke($null,$args2)) {throw '提示窗口已失效'}
      $args2[1]
    }
    $before=Get-Bounds
    $check=[Action]{ if ($type.GetMethod('Pid',$flags).Invoke($null,@($h)) -ne ${process.pid}) {throw '测试窗口已切换'} }
    $use=[Action]{ $script:moved=(Get-Bounds).Left -lt $before.Left }
    foreach($bad in @([IntPtr]${hwnd(wrong)},[IntPtr]${hwnd(unrelated)})) {
      $called=$false
      try {$move.Invoke($null,@($h,$bad,$check,[Action]{$script:called=$true}))} catch {}
      if ($called) {throw '不应绕过未知窗口'}
    }
    $move.Invoke($null,@($h,$p,$check,$use))
    if (!$script:moved -or !(Get-Bounds).Equals($before)) {throw '提示未避让或未恢复'}
    $script:moved=$false
    try {$move.Invoke($null,@($h,$p,$check,[Action]{ $use.Invoke(); throw '模拟下载失败' }))} catch {}
    if (!$script:moved -or !(Get-Bounds).Equals($before)) {throw '下载失败后未归位'}
  `],{cwd:dir,windowsHide:true,timeout:12000})
  app.quit()
}).catch(error=>{console.error(error);app.exit(1)})
