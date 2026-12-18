import { BrowserWindow, ipcMain } from 'electron'

export type RegisterHandler = (name: string, action: (window: BrowserWindow, arg: unknown) => Promise<unknown>, fallback?: string) => void

export function handlersFor(windows: Set<BrowserWindow>, scope: string): RegisterHandler {
  return (name, action, fallback = '操作失败，请检查本机存储和连接。') => {
    ipcMain.handle(scope + ':' + name, async (event, arg) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || !windows.has(window) || event.senderFrame !== event.sender.mainFrame) {
        return { error: '无法确认请求来源。' }
      }
      try { return { data: await action(window, arg) } }
      catch (error) {
        const message = error instanceof Error ? error.message : ''
        return { error: /[\u4e00-\u9fff]/.test(message) ? message : fallback }
      }
    })
  }
}
