import { ipcRenderer } from 'electron'
import type { HostRuntime } from '../../src/modules/host-performance/runtime.ts'
import { caller } from './call.ts'

const call = caller('roi')
export const hostPerformance: HostRuntime = {
  savedSchedule: () => call('saved'),
  syncSchedule: () => call('sync'),
  syncAndCollect: (range, operations) => call('sync', { range, operations }),
  loadHours: () => call('hours'),
  collect: range => call('collect', range),
  collectionStatus: () => call('status'),
  resume: id => call('resume', id),
  stop: id => call('stop', id),
  connection: () => call('connection'),
  configure: patch => call('configure', patch),
  importConnection: () => call('import-connection'),
  openFolder: () => call('folder'),
  onProgress: handler => {
    const listener = (_: unknown, status: string) => handler(status)
    ipcRenderer.on('roi:progress', listener)
    return () => { ipcRenderer.removeListener('roi:progress', listener) }
  },
}
