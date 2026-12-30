import { contextBridge, ipcRenderer } from 'electron'
import { bindPicturePreview, bindPreview, type DesktopRuntime } from '../../src/runtime.ts'
import { caller } from './call.ts'
import { hostPerformance } from './host-performance.ts'
import type { AutomationKind } from '../../src/center/preferences.ts'
import type { UpdateState } from '../../src/center/updates.ts'

const center = caller('center')
const operations = caller('operations')
const video = caller('video')
const pdd = caller('pdd')
const browser = caller('browser')
const assistant = caller('assistant')
const updates = caller('updates')
const preferences = caller('preferences')
const runtime: DesktopRuntime = {
  preferences:{
    read:()=>preferences('read'),
    save:patch=>preferences('save',patch),
    scheduleFolder:action=>preferences('schedule-folder',action),
    onOpen:handler=>{
      const listener=()=>handler()
      ipcRenderer.on('preferences:open',listener)
      return ()=>{ipcRenderer.removeListener('preferences:open',listener)}
    },
    onAutomation:handler=>{
      const listener=(_:unknown,kind:AutomationKind)=>handler(kind)
      ipcRenderer.on('preferences:automation',listener)
      void preferences('ready').catch(()=>{})
      return ()=>{ipcRenderer.removeListener('preferences:automation',listener)}
    },
  },
  updates:{
    state:()=>updates('state'),
    check:()=>updates('check'),
    download:()=>updates('download'),
    install:()=>updates('install'),
    onChange:handler=>{
      const listener=(_:unknown,state:UpdateState)=>handler(state)
      ipcRenderer.on('updates:change',listener)
      return ()=>{ipcRenderer.removeListener('updates:change',listener)}
    },
  },
  browser:{
    state:()=>browser('state'),
    command:request=>browser('command',request),
    place:bounds=>browser('place',bounds),
    onAddressFocus:handler=>{
      const listener=()=>handler()
      ipcRenderer.on('browser:address',listener)
      return ()=>{ipcRenderer.removeListener('browser:address',listener)}
    },
    onChange:handler=>{
      const listener=(_:unknown,reveal:boolean,waiting:boolean)=>handler(reveal,waiting)
      ipcRenderer.on('browser:change',listener)
      return ()=>{ipcRenderer.removeListener('browser:change',listener)}
    },
    importProfile:()=>browser('import-profile'),
    exportProfile:()=>browser('export-profile'),
    startup:()=>browser('startup'),
    setStartup:enabled=>browser('set-startup',enabled),
  },
  assistant:{
    status:()=>assistant('status'),
    setKey:key=>assistant('set-key',key),
    clearKey:()=>assistant('clear-key'),
    snapshot:id=>assistant('snapshot',id),
    ask:request=>assistant('ask',request),
    task:id=>assistant('task',id),
    control:command=>assistant('control',command),
    samples:before=>assistant('samples',before),
    exportSamples:()=>assistant('export-samples'),
    cancel:()=>assistant('cancel'),
  },
  dailyTasks:()=>center('daily-tasks'),
  deleteDailyTask:task=>center('delete-daily-task',task),
  groups:()=>center('groups'),
  saveGroup:group=>center('save-group',group),
  recognizeScreenshot:bytes=>center('recognize-screenshot',bytes),
  saveDailyTask:settings=>center('save-daily-task',settings),
  shopLabels: process.argv.find(arg=>arg.startsWith('--pushcenter-shops='))?.slice('--pushcenter-shops='.length),
  platform: process.platform,
  electron: process.versions.electron,
  modules: {
    hostPerformance,
    pdd: {
      list:()=>pdd('list'),
      status:()=>pdd('status'),
      collect:request=>pdd('collect',request),
      stop:id=>pdd('stop',id),
      importBatch:raw=>pdd('import',raw),
    },
    video: {
      list: () => video('list'),
      status: () => video('status'),
      collect: request => video('collect',request),
      stop: id => video('stop',id),
    },
    operations: {
      list: () => operations('list'),
      listGoals: () => operations('list-goals'),
      saveGoal: goal => operations('save-goal',goal),
      getHighlights: () => operations('get-highlights'),
      saveHighlights: value => operations('save-highlights',value),
      getPictureScale: () => operations('get-picture-scale'),
      savePictureScale: value => operations('save-picture-scale',value),
      status: () => operations('status'),
      collect: request => operations('collect', request),
      stop: id => operations('stop', id),
    },
  },
  contacts: () => center('contacts'),
  saveContact: contact => center('save-contact', contact),
  recipientTasks: target => center('recipient-tasks',target),
  deleteRecipient: target => center('delete-recipient',target),
  sendDingTalk: request => center('send-dingtalk', bindPreview(request)),
  dingTalkStatus: () => center('dingtalk-status'),
  stopDingTalk: id => center('stop-dingtalk',id),
  prepareDingTalk: request => center('prepare-dingtalk', bindPreview(request)),
  savePictures: request => center('save-pictures', bindPreview(request)),
  previewPicture: request => center('preview-picture', bindPicturePreview(request)),
  saveExport: (name, bytes) => center('save-export', { name, bytes }),
}

contextBridge.exposeInMainWorld('desktopRuntime', runtime)
