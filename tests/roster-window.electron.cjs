// 离线复现钉钉文档标签栏和另存为控件。只读取本测试进程的窗口，不执行保存或关闭动作。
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
  const probe=code=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.Encoding]::UTF8
    $type=[Reflection.Assembly]::LoadFrom((Join-Path $pwd 'ReadRoster.exe')).GetType('ReadRoster')
    $flags=[Reflection.BindingFlags]'Static,NonPublic'
    $h=[IntPtr]${handle}
    $owner=$type.GetMethod('Pid',$flags).Invoke($null,@($h))
    if ($owner -ne ${process.pid}) {throw '测试窗口已切换'}
    ${code}
  `],{cwd:dir,windowsHide:true,timeout:10000})
  await probe(`
    $id=[Tuple[IntPtr,int,string,string]]::new($h,$owner,'dingtalkdoc','钉钉 - 文档')
    $tabs=$type.GetMethod('DocumentTabs',$flags).Invoke($null,@($id))
    if (!$tabs -or $tabs.Item1.Count -ne 3 -or $tabs.Item2 -ne 2 -or !$tabs.Item3) {
      throw '未识别到第三个同名标签的关闭按钮'
    }
  `)
  // 模拟预览区的文件名。OCR 会把相邻的小图标拼接到完整标题上，UIA 标题与所属文档必须都精确匹配。
  const headers='<title>'+title+'</title><div><div><span>'+title+'</span><span>☆</span></div></div>'+
    '<div><span>全新直播间排班表备份.xlsx</span></div>'
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(headers))
  await probe(`
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
    $heading=$type.GetMethod('DocumentHeading',$flags)
    if (!$heading) { throw '缺少预览标题复核' }
    foreach ($name in @('${title}','全新直播间排班表备份.xlsx')) {
      $byName=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
      $byText=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Text)
      $el=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.AndCondition]::new($byName,$byText))
      if (!$el) { throw '未复现文档标题文本控件' }
      $b=$el.Current.BoundingRectangle
      $found=$heading.Invoke($null,@($el,[double]($b.X+1),[double]($b.Y+1)))
      if (($name -eq '${title}') -ne ($found -eq '${title}')) { throw '标题错误或未核对所属文档' }
      if ($heading.Invoke($null,@($el,[double]($b.X-5),[double]($b.Y-5)))) { throw '命中点不在标题上' }
    }
  `)
  // Windows 文件列表中的分组和列表项可能与保存按钮共用 AutomationId。
  const save='<button id="1">保存(S)</button>'
  const dialogs={
    grouped:'<div role="group" id="1" aria-label="本周早些时候"></div><div role="listitem" id="1">文件.xlsx</div>'+save,
    plain:'<button id="1">保存</button>',
    wrong:'<button id="1">取消</button><button id="2">保存</button>',
    fake:'<div role="group" id="1" aria-label="保存"></div><button id="1">不保存</button>',
    duplicate:save+save,
    disabled:'<button disabled id="1">保存</button>',
  }
  const cases=Object.entries(dialogs).map(([name,content])=>'<div role="group" aria-label="'+name+'">'+content+'</div>')
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(cases.join('')))
  await probe(`
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
    $find=$type.GetMethod('RosterSaveButton',$flags)
    foreach ($name in @('grouped','plain','wrong','fake','duplicate','disabled')) {
      $byName=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
      for ($attempt=0; $attempt -lt 5; $attempt++) {
        $dialog=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$byName)
        if ($dialog) { break }
        Start-Sleep -Milliseconds 100
      }
      if (!$dialog) { throw "缺少测试窗口 $name" }
      if ($name -eq 'grouped') {
        $byId=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'1')
        $items=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,$byId)
        if ($items.Count -ne 3 -or $items[0].Current.Name -ne '本周早些时候') { throw '未复现文件列表编号冲突' }
      }
      $button=$find.Invoke($null,@($dialog))
      if ($name -in @('grouped','plain')) {
        if (!$button -or $button.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button -or
            $button.Current.Name -notin @('保存(S)','保存')) { throw "没有定位到正确的保存按钮 $name" }
      } elseif ($button) { throw "不应接受无效或重复的保存控件 $name" }
    }
  `)
  win.destroy()
  app.quit()
}).catch(error=>{console.error(error);app.exit(1)})
