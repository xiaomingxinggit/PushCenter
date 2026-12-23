export type AssistantModel = 'deepseek-flash' | 'deepseek-v4-pro'
export type AssistantMessage = {role:'user'|'assistant'; content:string}
export type AssistantRequest = {
  message:string
  model:AssistantModel
  mode?:'agent'|'chat'
  taskId?:string
  history?:AssistantMessage[]
  // 仅本次明确同意后，携带同一个手动标签页的标识和导航版本。
  pageId?:number
  pageRevision?:number
}
export type AssistantReply = {text:string; url?:string}
export type AssistantStatus = {configured:boolean; available:boolean}
export type PageSnapshot = {id:number; revision:number; title:string; url:string; text:string}

export type AssistantTask = {
  id:string
  state:'running'|'paused'|'confirming'|'stopping'|'completed'|'failed'|'cancelled'
  step:number
  message:string
  log:string[]
  confirmation?:{id:string;title:string;detail:string}
}
export type AssistantControl = {id:string;action:'pause'|'resume'|'approve'|'reject'|'cancel';confirmationId?:string}

export type OverlayAction = 'click'|'remove'|'keep'
export type OverlaySample = {
  sampleId:number
  created:number
  site:string
  source:'manual'|'live'|'video'|'compass'|'pdd'
  kind:'dialog'|'floating'|'mask'
  guard:'none'|'auth'|'form'|'business'|'loading'|'unknown'
  text:string
  buttons:string[]
  safeClose:number[]
  removable:boolean
  width:number
  height:number
  hasMask:boolean
  analysis:'pending'|'ai'|'offline'|'timeout'|'error'|'interrupted'|'limited'
  reason:string
  action:OverlayAction
  button?:number
  outcome:'pending'|'closed'|'removed'|'kept'|'gone'|'changed'|'blocked'|'failed'|'interrupted'
  finished:number|null
}
export type OverlayList = {samples:OverlaySample[]; total:number; more:boolean; error?:string}

export interface AssistantRuntime {
  status():Promise<AssistantStatus>
  setKey(key:string):Promise<AssistantStatus>
  clearKey():Promise<AssistantStatus>
  snapshot(id:number):Promise<PageSnapshot>
  ask(request:AssistantRequest):Promise<AssistantReply>
  task(id:string):Promise<AssistantTask|null>
  control(command:AssistantControl):Promise<boolean>
  samples(before?:number):Promise<OverlayList>
  exportSamples?():Promise<number|null>
  cancel():Promise<void>
}
