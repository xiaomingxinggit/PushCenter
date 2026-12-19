export type ShopSite = 'shop' | 'compass'
export type TaskSource = 'compass' | 'live'
export type ShopTab = {
  id:number
  shop:string
  source:TaskSource | 'manual'
  host:string
  waiting:boolean
  loading:boolean
  error:string
  back:boolean
  forward:boolean
}
export type BrowserState = { configured:boolean; active?:number; tabs:ShopTab[] }
export type BrowserCommand =
  | {type:'overview'}
  | {type:'open'; shop:string; site:ShopSite}
  | {type:'select'|'close'|'reload'|'back'|'forward'|'focus'; id:number}
export type ViewBounds = { x:number; y:number; width:number; height:number }

export interface ShopBrowserRuntime {
  state(): Promise<BrowserState>
  command(request:BrowserCommand): Promise<BrowserState>
  place(bounds:ViewBounds|null): Promise<void>
  onChange(callback:(reveal:boolean)=>void): ()=>void
  importProfile(): Promise<boolean>
  exportProfile(): Promise<boolean>
  startup(): Promise<boolean|null>
  setStartup(enabled:boolean): Promise<boolean>
}
