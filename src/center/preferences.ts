import type {AssistantModel} from './assistant.ts'

export type Preferences = {
  followAutomation:boolean
  maximizeOnAutomation:boolean
  autoCheckUpdates:boolean
  assistantModel:AssistantModel
}

export const defaultPreferences:Preferences = {
  followAutomation:true,
  maximizeOnAutomation:true,
  autoCheckUpdates:true,
  assistantModel:'deepseek-flash',
}

export type AutomationKind = 'live' | 'compass' | 'video' | 'pdd' | 'roster' | 'dingtalk'

export type ScheduleLocation = { directory:string; isDefault:boolean; warning?:string }

export interface PreferencesRuntime {
  read():Promise<Preferences>
  save(patch:Partial<Preferences>):Promise<Preferences>
  scheduleFolder(action?:'choose'|'reset'):Promise<ScheduleLocation>
  onOpen(handler:()=>void):()=>void
  onAutomation(handler:(kind:AutomationKind)=>void):()=>void
}
