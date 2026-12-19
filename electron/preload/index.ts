import { contextBridge, ipcRenderer } from 'electron'
import { bindPreview, type DesktopRuntime } from '../../src/runtime.ts'
import { caller } from './call.ts'
import { hostPerformance } from './host-performance.ts'

const center = caller('center')
const operations = caller('operations')
const browser = caller('browser')
const runtime: DesktopRuntime = {
  browser:{
    state:()=>browser('state'),
    command:request=>browser('command',request),
    place:bounds=>browser('place',bounds),
    onChange:handler=>{
      const listener=(_:unknown,reveal:boolean)=>handler(reveal)
      ipcRenderer.on('browser:change',listener)
      return ()=>{ipcRenderer.removeListener('browser:change',listener)}
    },
    importProfile:()=>browser('import-profile'),
    exportProfile:()=>browser('export-profile'),
    startup:()=>browser('startup'),
    setStartup:enabled=>browser('set-startup',enabled),
  },
  dailyTask:()=>center('daily-task'),
  saveDailyTask:settings=>center('save-daily-task',settings),
  shopLabels: process.argv.find(arg=>arg.startsWith('--pushcenter-shops='))?.slice('--pushcenter-shops='.length),
  platform: process.platform,
  electron: process.versions.electron,
  modules: {
    hostPerformance,
    operations: {
      list: () => operations('list'),
      status: () => operations('status'),
      collect: request => operations('collect', request),
      stop: id => operations('stop', id),
    },
  },
  contacts: () => center('contacts'),
  saveContact: contact => center('save-contact', contact),
  sendDingTalk: request => center('send-dingtalk', bindPreview(request)),
  studioGroupStatus: date => center('studio-group-status', date),
  sendStudioGroup: request => center('send-studio-group', bindPreview(request)),
  prepareDingTalk: request => center('prepare-dingtalk', bindPreview(request)),
  savePictures: request => center('save-pictures', bindPreview(request)),
  saveExport: (name, bytes) => center('save-export', { name, bytes }),
}

contextBridge.exposeInMainWorld('desktopRuntime', runtime)
