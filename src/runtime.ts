import type { DailySettings, DailyStatus } from './center/schedule.ts'
import type { ShopBrowserRuntime } from './center/browser.ts'
import type { Format, Picture, PictureSource } from './center/attachments.ts'
import type { OperationsRuntime } from './modules/operations/runtime.ts'
import type { HostRuntime } from './modules/host-performance/runtime.ts'

export type Contact = { nickname: string; realName: string; role: string; department?: string }
export type StudioGroup = { name:string; organization:string; members:number }
export type StudioGroupStatus = { group:StudioGroup; started:number|null }
export type Preview = { name: string; bytes: Uint8Array; images: PictureSource[] }
export type Delivery = Preview & { contact: Contact; format: Format }

export type PictureBatch = Preview & { batchId: string; contacts: Contact[]; formats: Picture[] }
export type BatchResult = { submitted: number; error?: string }

export interface DesktopRuntime {
  readonly browser?: ShopBrowserRuntime
  readonly shopLabels?: string
  readonly localWeb?: boolean
  readonly platform: string
  readonly electron: string
  readonly modules: { hostPerformance: HostRuntime; operations?: OperationsRuntime }
  openPictures?(folder: string): Promise<void>
  dailyTask?(): Promise<DailyStatus>
  saveDailyTask?(settings:DailySettings): Promise<DailyStatus>
  contacts?(): Promise<Contact[]>
  saveContact?(contact: Contact): Promise<Contact[]>
  savePictures?(preview: Preview): Promise<string[]>
  sendDingTalk?(request: PictureBatch): Promise<BatchResult>
  studioGroupStatus?(date:string): Promise<StudioGroupStatus|null>
  sendStudioGroup?(request:Preview & {group:StudioGroup}): Promise<BatchResult>
  prepareDingTalk?(request: Delivery): Promise<void>
  saveExport(name: string, bytes: Uint8Array): Promise<boolean>
}

declare global {
  interface Window {
    readonly desktopRuntime?: DesktopRuntime
  }
}

export function bindPreview(request: Preview) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="推送预览"]')
  const option = document.querySelector<HTMLSelectElement>('#message-template')?.selectedOptions[0]
  const date = document.querySelector<HTMLInputElement>('#message-date')?.value
  if (!date || !option || frame?.getAttribute('sandbox') !== '' ||
    frame.getAttribute('srcdoc') !== new TextDecoder().decode(request.bytes)) {
    throw new Error('当前报告已变化，请核对预览后再试。')
  }
  return { ...request, date, kind: option.dataset.scope, period: option.dataset.period }
}
