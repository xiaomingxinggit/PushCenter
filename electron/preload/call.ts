import { ipcRenderer } from 'electron'

// 只在预加载脚本内部选择通道。页面拿到的始终是逐项声明的函数。
export function caller(scope: string) {
  return async function call<T>(name: string, ...args: unknown[]): Promise<T> {
    const response = await ipcRenderer.invoke(scope + ':' + name, ...args)
    if (response.error) throw new Error(response.error)
    return response.data
  }
}
