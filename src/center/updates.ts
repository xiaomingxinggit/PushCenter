export type Installation = 'installer'|'portable'
export type UpdateState = {
  mode?:Installation
  current:string
  phase:'idle'|'checking'|'latest'|'available'|'downloading'|'ready'|'installing'|'error'
  version?:string
  size?:number
  received?:number
  message?:string
}
export interface UpdateRuntime {
  state():Promise<UpdateState>
  check():Promise<UpdateState>
  download():Promise<UpdateState>
  install():Promise<UpdateState>
  onChange(callback:(state:UpdateState)=>void):()=>void
}
