import { bindPicturePreview, bindPreview, type DesktopRuntime, type Preview } from './runtime.ts'
import type { ScheduleResult } from './modules/host-performance/runtime.ts'
import { downloadFile } from './center/save.ts'

// 仅由本机服务提供会话。普通静态页面继续使用文件导入，Electron 继续用预加载桥。
function localRuntime(token: string): DesktopRuntime {
  async function call<T>(path: string, body: unknown = null): Promise<T> {
    const response = await fetch('/api/' + path, {
      method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type':'application/json', 'X-PushCenter':token },
      body: JSON.stringify(body),
    }).catch(() => { throw new Error('本机服务连接失败，请检查服务是否运行。') })
    const result = await response.json()
    if (!response.ok || result.error) throw new Error(result.error || '本机操作未完成。')
    return result.data as T
  }

  const listeners = new Set<(message: string) => void>()
  async function schedule(action: 'sync' | 'saved', request?: unknown) {
    const timer = action === 'sync' ? window.setInterval(async () => {
      const message = await call<string>('roi/progress').catch(() => '')
      if (message && active) listeners.forEach(handler => handler(message))
    }, 600) : undefined
    let active = true
    try {
      const saved = await call<Omit<ScheduleResult,'bytes'> & {bytes:string} | null>('roi/' + action, request)
      return saved && { ...saved, bytes: Uint8Array.from(atob(saved.bytes), c => c.charCodeAt(0)) }
    } finally {
      active = false
      window.clearInterval(timer)
    }
  }

  async function sync(request?: unknown) {
    const result = await schedule('sync', request)
    if (!result) throw new Error('未取得最新排班。')
    return result
  }

  function report(request: Preview, bind=bindPreview) {
    const { bytes, ...rest } = bind(request)
    return { ...rest, html: new TextDecoder().decode(bytes) }
  }

  return {
    platform:'win32', electron:'', localWeb:true,
    dailyTasks: () => call('center/daily-tasks'),
    deleteDailyTask: task => call('center/delete-daily-task',task),
    groups: () => call('center/groups'),
    saveGroup: group => call('center/save-group',group),
    recognizeScreenshot: bytes => {
      let binary = ''
      for (let i=0; i<bytes.length; i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384))
      return call('center/recognize-screenshot',btoa(binary))
    },
    saveDailyTask: settings => call('center/save-daily-task',settings),
    contacts: () => call('center/contacts'),
    saveContact: contact => call('center/save-contact', contact),
    recipientTasks: target => call('center/recipient-tasks',target),
    deleteRecipient: target => call('center/delete-recipient',target),
    sendDingTalk: request => call('center/send-dingtalk', report(request)),
    dingTalkStatus: () => call('center/dingtalk-status'),
    stopDingTalk: id => call('center/stop-dingtalk',id),
    prepareDingTalk: request => call('center/prepare-dingtalk', report(request)),
    savePictures: request => call('center/save-pictures', report(request)),
    previewPicture: async request => {
      const data=await call<string>('center/preview-picture', report(request,bindPicturePreview))
      // 高倍月报可能有数百万字节，直接写入定长缓冲区，避免逐字符生成临时数组。
      const bytes=atob(data)
      const png=new Uint8Array(bytes.length)
      for(let i=0;i<bytes.length;i++)png[i]=bytes.charCodeAt(i)
      return png
    },
    openPictures: folder => call('center/open-pictures',folder),
    saveExport: downloadFile,
    modules: {
      pdd: {
        list:()=>call('pdd/list'),
        status:()=>call('pdd/status'),
        open:shop=>call('pdd/open',shop),
        collect:request=>call('pdd/collect',request),
        stop:id=>call('pdd/stop',id),
        importBatch:raw=>call('pdd/import',raw),
      },
      video: {
        list: () => call('video/list'),
        status: () => call('video/status'),
        collect: input => call('video/collect',input),
        stop: id => call('video/stop',id),
      },
      operations: {
        list: () => call('operations/list'),
        listGoals: () => call('operations/list-goals'),
        saveGoal: goal => call('operations/save-goal',goal),
        getHighlights: () => call('operations/get-highlights'),
        saveHighlights: value => call('operations/save-highlights',value),
        getPictureScale: () => call('operations/get-picture-scale'),
        savePictureScale: value => call('operations/save-picture-scale',value),
        status: () => call('operations/status'),
        collect: input => call('operations/collect', input),
        stop: id => call('operations/stop',id),
      },
      hostPerformance: {
        savedSchedule: () => schedule('saved'),
        syncSchedule: () => sync(),
        syncAndCollect: range => sync({range}),
        loadHours: () => call('roi/hours'),
        collect: range => call('roi/collect',range),
        collectionStatus: () => call('roi/status'),
        resume: id => call('roi/resume',id),
        stop: id => call('roi/stop',id),
        connection: () => call('roi/connection'),
        configure: patch => call('roi/configure',patch),
        importConnection: () => call('roi/import-connection'),
        openFolder: () => call('roi/folder'),
        onProgress: handler => {
          listeners.add(handler)
          return () => { listeners.delete(handler) }
        },
      },
    },
  }
}

const meta = document.querySelector<HTMLMetaElement>('meta[name="pushcenter-session"]')
if (meta && !window.desktopRuntime && location.hostname === '127.0.0.1' && window.top === window) {
  const runtime = localRuntime(meta.content)
  meta.remove()
  Object.defineProperty(window, 'desktopRuntime', {value: runtime})
}
