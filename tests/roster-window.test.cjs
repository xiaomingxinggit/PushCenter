const {test} = require('node:test')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

test('排班另存为只识别唯一可用的保存按钮，成功后依次关闭排班标签和文档窗口，保留主窗口和未保存提示',
  {skip:process.platform!=='win32'}, t=>{
    const dir=mkdtempSync(join(tmpdir(),'pc-roster-window-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
    execFileSync(process.execPath,['scripts/build-native.mjs',dir],{stdio:'inherit',windowsHide:true})
    // 只调用原生助手的收尾逻辑。用合成窗口信息替代前台和 OCR，绝不向真实窗口发消息。
    const script=String.raw`
      $ErrorActionPreference='Stop'
      $type=[Reflection.Assembly]::LoadFrom((Join-Path $pwd 'ReadRoster.exe')).GetType('ReadRoster')
      $finish=$type.GetMethod('TryCloseRoster',[Reflection.BindingFlags]'Static,NonPublic')
      $roster='全新直播间排班表.xlsx'
      if (!$finish) {throw '下载成功后没有关闭本次排班预览的处理'}
      $preview=[IntPtr]42
      $old=[Collections.Generic.HashSet[IntPtr]]::new()
      $file=[IO.Path]::Combine($pwd.Path,'download.xlsx')
      $identity=[Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalkdoc','排班预览')
      $script:actual=$identity
      $script:titles=[string[]]@('全新直播间排班表.xlsx')
      $read=[Func[Tuple[IntPtr,int,string,string]]]{ $script:actual }
      $ocr=[Func[string[]]]{ ,$script:titles }
      $close=[Action[IntPtr]]{ param($w) if ($w -ne $preview) {throw '错误窗口'}; $script:steps+='窗口' }
      $script:before=$null
      $script:action=[Action]{
        $script:steps+='标签'
        $script:tabState=$script:remaining
        if ($script:interrupted) { $script:actual=$script:interrupted }
      }
      $tab=[Func[Tuple[[string[]],int,Action]]]{
        if ($script:refreshing -eq 2) { $script:refreshing=1; return $null }
        if ($script:refreshing -eq 1) {
          $script:refreshing=0
          return [Tuple[[string[]],int,Action]]::new($script:before.Item1,$script:before.Item2,$null)
        }
        $script:tabState
      }
      function Test-Close([string]$expected) {
        $script:steps=''
        $null=$finish.Invoke($null,@($identity,$old,$file,$read,$ocr,$close,$script:before,$tab))
        if ($script:steps -ne $expected) {throw "Expected [$expected], actual [$script:steps]"}
      }
      Test-Close ''
      [IO.File]::WriteAllBytes($file,[byte[]]@())
      Test-Close ''
      $stream=[IO.File]::Create($file)
      try { $stream.WriteByte(1); Test-Close '' } finally { $stream.Dispose() }
      Test-Close '窗口'
      $null=$old.Add($preview)
      Test-Close ''
      $identity=$script:actual=[Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalkdoc','钉钉 - 文档')
      $script:before=$script:tabState=[Tuple[[string[]],int,Action]]::new(@($roster,$roster,$roster),2,$script:action)
      $script:remaining=[Tuple[[string[]],int,Action]]::new(@($roster,$roster),1,$script:action)
      $script:refreshing=2
      Test-Close '标签窗口'
      $script:tabState=[Tuple[[string[]],int,Action]]::new(@($roster,$roster,$roster),1,$script:action)
      Test-Close ''
      $script:tabState=[Tuple[[string[]],int,Action]]::new(@($roster,$roster,'其他.xlsx'),2,$script:action)
      Test-Close ''
      $script:tabState=$script:before
      $script:titles=[string[]]@('其他预览')
      Test-Close ''
      $script:titles=[string[]]@($roster)
      $script:interrupted=[Tuple[IntPtr,int,string,string]]::new([IntPtr]77,123,'dingtalkdoc','是否保存')
      Test-Close '标签'
      $script:interrupted=$null
      $script:actual=$identity
      $script:tabState=$script:before
      $script:remaining=[Tuple[[string[]],int,Action]]::new(@('新文档',$roster),1,$script:action)
      Test-Close '标签'
      $old.Clear()
      $script:before=$null
      Test-Close ''
      $script:before=$script:tabState=[Tuple[[string[]],int,Action]]::new(@($roster),0,$script:action)
      $stream=[IO.File]::OpenWrite($file)
      try { Test-Close '' } finally { $stream.Dispose() }
      $script:remaining=[Tuple[[string[]],int,Action]]::new(@(),-1,$null)
      Test-Close '标签窗口'
      $script:tabState=$script:before
      $script:interrupted=[Tuple[IntPtr,int,string,string]]::new([IntPtr]99,222,'dingtalk','钉钉')
      Test-Close '标签'
      $script:before=$script:tabState=$script:interrupted=$null
      $identity=$script:actual=[Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalkdoc','排班预览')
      foreach ($item in @(
        [Tuple[IntPtr,int,string,string]]::new([IntPtr]43,123,'dingtalkdoc','排班预览'),
        [Tuple[IntPtr,int,string,string]]::new($preview,456,'dingtalkdoc','排班预览'),
        [Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalk','钉钉'),
        [Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalkdoc','另一份文档')
      )) { $script:actual=$item; Test-Close '' }
      $script:actual=$identity
      $script:titles=[string[]]@('全新直播间排班表备份.xlsx')
      Test-Close ''
      $script:titles=[string[]]@('全新直播间排班表')
      Test-Close '窗口'
      $script:titles=[string[]]@('全新直播间排班表','全新直播间排班表.xlsx')
      Test-Close ''
      $script:titles=[string[]]@('全新直播间排班表.xlsx')
      $ocr=[Func[string[]]]{ $script:actual=[Tuple[IntPtr,int,string,string]]::new([IntPtr]43,123,'dingtalkdoc','其他文档'); ,$script:titles }
      Test-Close ''
      $identity=$script:actual=[Tuple[IntPtr,int,string,string]]::new($preview,123,'dingtalk','钉钉')
      $ocr=[Func[string[]]]{ ,$script:titles }
      Test-Close ''
    `
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
      {cwd:dir,stdio:'inherit',windowsHide:true})
    execFileSync(require('electron'),[join(__dirname,'roster-window.electron.cjs'),dir],
      {stdio:'inherit',windowsHide:true,timeout:25000})
    execFileSync(require('electron'),[join(__dirname,'roster-recovery.electron.cjs'),dir],
      {stdio:'inherit',windowsHide:true,timeout:25000})
  })
