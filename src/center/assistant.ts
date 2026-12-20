export type AssistantModel = 'deepseek-flash' | 'deepseek-v4-pro'
export type AssistantMessage = {role:'user'|'assistant'; content:string}
export type AssistantRequest = {
  message:string
  model:AssistantModel
  history?:AssistantMessage[]
  // 仅本次明确同意后，携带同一个手动标签页的标识和导航版本。
  pageId?:number
  pageRevision?:number
}
export type AssistantReply = {text:string; url?:string}
export type AssistantStatus = {configured:boolean; available:boolean}
export type PageSnapshot = {id:number; revision:number; title:string; url:string; text:string}

export interface AssistantRuntime {
  status():Promise<AssistantStatus>
  setKey(key:string):Promise<AssistantStatus>
  clearKey():Promise<AssistantStatus>
  snapshot(id:number):Promise<PageSnapshot>
  ask(request:AssistantRequest):Promise<AssistantReply>
  cancel():Promise<void>
}
