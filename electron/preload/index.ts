import { contextBridge } from 'electron'
import { bindPreview, type DesktopRuntime } from '../../src/runtime.ts'
import { caller } from './call.ts'
import { hostPerformance } from './host-performance.ts'

const center = caller('center')
const operations = caller('operations')
const runtime: DesktopRuntime = {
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
  prepareDingTalk: request => center('prepare-dingtalk', bindPreview(request)),
  savePictures: request => center('save-pictures', bindPreview(request)),
  saveExport: (name, bytes) => center('save-export', { name, bytes }),
}

contextBridge.exposeInMainWorld('desktopRuntime', runtime)
