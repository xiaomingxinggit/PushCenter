import { app, dialog, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { exportProfile, importProfile } from '../profile.ts'
import { handlersFor } from '../ipc.ts'
import type { ShopBrowser } from './shops.ts'
import type { BrowserCommand, ViewBounds } from '../../../src/center/browser.ts'
import type { AssistantControl, AssistantRequest } from '../../../src/center/assistant.ts'
import type { BrowserAssistant } from './assistant.ts'

export const backgroundFlag='--pushcenter-background'

// 免安装版的主进程位于临时解压目录。启动项须指向外层程序，且仅在用户勾选时写入。
function loginItem() {
  if (process.platform!=='win32' || !app.isPackaged || process.env.PUSHCENTER_HOME) return null
  return {path:process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,args:[backgroundFlag]}
}

export function registerBrowser(windows:Set<BrowserWindow>,browser:ShopBrowser,directory:string,assistant:BrowserAssistant) {
  const help=handlersFor(windows,'assistant')
  help('status',()=>assistant.status())
  help('set-key',(_window,key)=>assistant.setKey(key as string))
  help('clear-key',()=>assistant.clearKey())
  help('snapshot',(_window,id)=>assistant.snapshot(id as number))
  help('ask',(_window,input)=>assistant.ask(input as AssistantRequest))
  help('task',(_window,id)=>assistant.task(id as string))
  help('control',(_window,command)=>assistant.control(command as AssistantControl))
  help('samples',(_window,before)=>assistant.samples(before as number|undefined))
  help('export-samples',async window=>{
    const result=await dialog.showSaveDialog(window,{title:'导出本机遮罩样本',
      defaultPath:join(app.getPath('downloads'),'PushCenter-Overlays-'+Date.now()+'.jsonl'),
      filters:[{name:'JSON Lines',extensions:['jsonl']}]})
    if (result.canceled || !result.filePath) return null
    if (!/\.jsonl$/i.test(result.filePath)) throw new Error('请使用 .jsonl 文件名。')
    return browser.overlays.exportSamples(result.filePath)
  })
  help('cancel',()=>assistant.cancel())
  app.once('before-quit',()=>assistant.shutdown())
  const handle=handlersFor(windows,'browser')
  handle('state',async ()=>browser.state())
  handle('command',async (_window,request)=>browser.command(request as BrowserCommand))
  handle('place',async (window,bounds)=>browser.place(window,bounds as ViewBounds|null))
  handle('startup',async ()=>{
    const item=loginItem()
    return item ? app.getLoginItemSettings(item).openAtLogin : null
  })
  handle('set-startup',async (_window,enabled)=>{
    const item=loginItem()
    if (!item || typeof enabled!=='boolean') throw new Error('当前运行方式无法设置自启动。')
    app.setLoginItemSettings({...item,openAtLogin:enabled})
    const actual=app.getLoginItemSettings(item).openAtLogin
    if (actual!==enabled) throw new Error('请在 Windows 启动应用设置中检查 PushCenter 是否被禁用。')
    return actual
  })
  const filters=[{name:'三店配置',extensions:['json']}]
  handle('import-profile',async window=>{
    if (browser.state().configured) throw new Error('本机已有三店配置，未覆盖。')
    const file=await dialog.showOpenDialog(window,{title:'导入三店配置',filters,properties:['openFile']})
    if (file.canceled || !file.filePaths[0]) return false
    await importProfile(directory,file.filePaths[0])
    const choice=await dialog.showMessageBox(window,{
      type:'info',message:'已导入三店配置，重启后生效',
      detail:'新设备默认暂停定时推送。重启将清空本窗口手动导入的临时文件，请先保存需要的内容。',
      buttons:['立即重启','稍后重启'],cancelId:1,defaultId:1,
    })
    if (choice.response===0) {
      app.relaunch(process.env.PORTABLE_EXECUTABLE_FILE ? {execPath:process.env.PORTABLE_EXECUTABLE_FILE,args:[]} : {})
      app.quit()
    }
    return true
  })
  handle('export-profile',async window=>{
    const file=await dialog.showSaveDialog(window,{title:'导出三店配置',
      defaultPath:join(app.getPath('downloads'),'profile.local.json'),filters})
    if (file.canceled || !file.filePath) return false
    try { await exportProfile(directory,file.filePath) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code==='EEXIST') throw new Error('文件已存在，请换一个名称或目录。')
      throw error
    }
    return true
  })
}
