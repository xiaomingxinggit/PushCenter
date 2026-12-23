import type { AssistantRuntime } from './center/assistant.ts'
import type { PreferencesRuntime } from './center/preferences.ts'
import type { DailySettings, DailyStatus } from './center/schedule.ts'
import type { ShopBrowserRuntime } from './center/browser.ts'
import type { UpdateRuntime } from './center/updates.ts'
import type { DingTalkStatus } from './center/dingtalk-status.ts'
import type { Format, Picture, PictureLayout, PictureSource } from './center/attachments.ts'
import type { OperationsRuntime } from './modules/operations/runtime.ts'
import type { PddRuntime } from './modules/pdd/runtime.ts'
import type { VideoRuntime } from './modules/video/runtime.ts'
import type { HostRuntime } from './modules/host-performance/runtime.ts'

export type Contact = { nickname: string; realName: string; role: string; department?: string }
export type StudioGroup = { name:string; organization:string; members:number; confidential?:boolean }
export type RecipientTask = Pick<DailySettings,'id'|'name'|'enabled'>
export type RecipientDeletion = {inUse:RecipientTask[]} | {contacts:Contact[];groups:StudioGroup[]}
export type Preview = { name: string; bytes: Uint8Array; images: PictureSource[]; layout?: PictureLayout }
export type Delivery = Preview & { contact: Contact; format: Format }

export type PictureBatch = Preview & { batchId: string; contacts: Contact[]; groups?:StudioGroup[]; formats: Picture[] }
export type BatchResult = { submitted: number; error?: string; stopped?:boolean; blocked?:boolean }

export interface DesktopRuntime {
  readonly preferences?: PreferencesRuntime
  readonly updates?:UpdateRuntime
  readonly assistant?: AssistantRuntime
  readonly browser?: ShopBrowserRuntime
  readonly shopLabels?: string
  readonly localWeb?: boolean
  readonly platform: string
  readonly electron: string
  readonly modules: { hostPerformance: HostRuntime; operations?: OperationsRuntime; video?:VideoRuntime; pdd?:PddRuntime }
  openPictures?(folder: string): Promise<void>
  dailyTasks?(): Promise<DailyStatus[]>
  deleteDailyTask?(task:Pick<DailySettings,'id'|'revision'>): Promise<void>
  groups?(): Promise<StudioGroup[]>
  saveGroup?(group: StudioGroup): Promise<StudioGroup[]>
  recognizeScreenshot?(bytes:Uint8Array): Promise<string[]>
  saveDailyTask?(settings:DailySettings): Promise<DailyStatus>
  contacts?(): Promise<Contact[]>
  saveContact?(contact: Contact): Promise<Contact[]>
  recipientTasks?(target:Contact|StudioGroup): Promise<RecipientTask[]>
  deleteRecipient?(target:Contact|StudioGroup): Promise<RecipientDeletion>
  savePictures?(preview: Preview): Promise<string[]>
  previewPicture?(preview: Preview): Promise<Uint8Array>
  sendDingTalk?(request: PictureBatch): Promise<BatchResult>
  dingTalkStatus?(): Promise<DingTalkStatus|null>
  stopDingTalk?(id:string): Promise<boolean>
  prepareDingTalk?(request: Delivery): Promise<void>
  saveExport(name: string, bytes: Uint8Array): Promise<boolean>
}

declare global {
  interface Window {
    readonly desktopRuntime?: DesktopRuntime
  }
}

// 允许外层读出内嵌报告的高度并接收右键。禁止报告运行脚本、跳转顶层页面、提交表单或打开新窗口。
export const previewSandbox='allow-same-origin'

// 对应 douyin-wide.css 的断点。缩小窗口或分屏也能改变实际版式。
export function previewLayout(frame: HTMLIFrameElement): PictureLayout {
  return frame.clientWidth>=690 ? 'desktop' : 'phone'
}

export function bindPreview(request: Preview) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="推送预览"]')
  const option = document.querySelector<HTMLSelectElement>('#message-template')?.selectedOptions[0]
  const date = document.querySelector<HTMLInputElement>('#message-date')?.value
  if (!date || !option || frame?.getAttribute('sandbox') !== previewSandbox || frame.closest('[inert]') ||
    frame.getAttribute('srcdoc') !== new TextDecoder().decode(request.bytes)) {
    throw new Error('当前报告已变化，请核对预览后再试。')
  }
  // 手动导出、复制和推送在这里核对同一个预览窗口。小窗口按实际显示的版式处理。
  const layout=previewLayout(frame)
  const kind=option.dataset.scope
  return { ...request, date, kind, period: option.dataset.period, ...(kind==='douyin' ? {layout} : {}) }
}
