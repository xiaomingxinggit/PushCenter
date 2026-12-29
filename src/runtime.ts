import type { AssistantRuntime } from './center/assistant.ts'
import type { PreferencesRuntime } from './center/preferences.ts'
import type { DailySettings, DailyStatus } from './center/schedule.ts'
import type { ShopBrowserRuntime } from './center/browser.ts'
import type { UpdateRuntime } from './center/updates.ts'
import type { DingTalkStatus } from './center/dingtalk-status.ts'
import { douyinPage, type Format, type Picture, type PictureLayout, type PictureSource } from './center/attachments.ts'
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

// 工作区直接展示表格。只有生成剪贴板图片可以从这里取日期和版式，发送和导出仍绑定推送预览。
export function bindPicturePreview(request: Preview) {
  const host=document.querySelector<HTMLElement>('.douyin-summary[data-report-date][data-report-period]')
  if (!host || host.closest('[inert]') || !host.getClientRects().length) return bindPreview(request)
  const report=host.querySelector<HTMLElement>('#douyin-page')
  const {reportDate:date,reportPeriod:period}=host.dataset
  const image=request.images[0]
  const page=image?.kind==='douyin' && douyinPage(image.html)
  if (!date || !report || !page || request.images.length!==1 || image.html!==new TextDecoder().decode(request.bytes) ||
      page.period!==period || report.dataset.period!==period || page.layout!==report.dataset.layout ||
      String(page.days)!==report.dataset.days) {
    throw new Error('当前报告已变化，请核对预览后再试。')
  }
  return {...request,date,period,kind:'douyin' as const,layout:'desktop' as const}
}

export function bindPreview(request: Preview) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="推送预览"]')
  const option = document.querySelector<HTMLSelectElement>('#message-template')?.selectedOptions[0]
  const date = document.querySelector<HTMLInputElement>('#message-date')?.value
  if (!date || !option || frame?.getAttribute('sandbox') !== previewSandbox || frame.closest('[inert]') ||
    frame.getAttribute('srcdoc') !== new TextDecoder().decode(request.bytes)) {
    throw new Error('当前报告已变化，请核对预览后再试。')
  }
  // 抖音的预览缩放只改变阅读尺寸，复制、导出和推送始终使用原始宽图。
  const kind=option.dataset.scope
  return { ...request, date, kind, period: option.dataset.period, ...(kind==='douyin' ? {layout:'desktop' as const} : {}) }
}
