export type ShopSite = 'shop' | 'compass' | 'pdd'
export type ShopEntry = ShopSite | 'pdd-promotion'
export type TaskSource = 'compass' | 'live' | 'video' | 'pdd'
export type TaskActivity = {message:string; completed?:number; total?:number; unit?:string; http?:boolean}
export type ShopTab = {
  activity?:TaskActivity
  id:number
  shop:string
  source:TaskSource | 'manual'
  general:boolean
  pdd?:boolean
  entry?:ShopEntry
  title:string
  url:string
  revision:number
  zoom:number
  host:string
  waiting:boolean
  loading:boolean
  error:string
  back:boolean
  forward:boolean
}
export type BrowserState = { configured:boolean; active?:number; tabs:ShopTab[]; pddShops?:string[] }
export type BrowserCommand =
  | {type:'overview'}
  | {type:'follow';id?:number}
  | {type:'open'; shop:string; site:ShopEntry}
  | {type:'navigate'; url:string; id?:number}
  | {type:'zoom'; id:number; factor:number}
  | {type:'select'|'close'|'reload'|'back'|'forward'|'focus'; id:number}
export type ViewBounds = { x:number; y:number; width:number; height:number }

export interface ShopBrowserRuntime {
  state(): Promise<BrowserState>
  command(request:BrowserCommand): Promise<BrowserState>
  place(bounds:ViewBounds|null): Promise<void>
  onAddressFocus(callback:()=>void): ()=>void
  onChange(callback:(reveal:boolean, waiting:boolean)=>void): ()=>void
  importProfile(): Promise<boolean>
  exportProfile(): Promise<boolean>
  startup(): Promise<boolean|null>
  setStartup(enabled:boolean): Promise<boolean>
}
