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

export type AutomationKind = 'live' | 'compass' | 'video' | 'roster' | 'dingtalk'

export interface PreferencesRuntime {
  read():Promise<Preferences>
  save(patch:Partial<Preferences>):Promise<Preferences>
  onOpen(handler:()=>void):()=>void
  onAutomation(handler:(kind:AutomationKind)=>void):()=>void
}
