import type { PictureSource, Scope } from './attachments.ts'
import type { Period, Range } from './common.ts'
import type { ComponentType, PropsWithChildren } from 'react'

export type Draft =
  | { status: 'loading' | 'empty' | 'error'; message: string }
  | { status: 'ready'; images?: PictureSource[]; html: string; text: string; filename: string; message: string }

export interface MessageTemplate {
  id: string
  name: string
  dateLabel?: string
  scope?: Scope
  period?: Period
  useDraft(date: string): Draft
}

export interface WorkspaceProps {
  date: string
  setDate(value: string): void
  preview(templateId: string): void
  selectedTemplate?: MessageTemplate
  selectTemplate(id: string): void
}

export interface PushModule {
  id: string
  name: string
  Provider?: ComponentType<PropsWithChildren>
  Workspace: ComponentType<WorkspaceProps>
  templates: readonly MessageTemplate[]
}

export const modulePath = (module: PushModule) => '#/modules/' + module.id

export type CollectionProps = { scope: Scope } & (
  | { date: string; period: Period; manualRange?: undefined }
  | { manualRange: Range }
)

export function createCatalog(modules: readonly PushModule[], Collection?: ComponentType<CollectionProps>) {
  const routes = new Map<string, PushModule>()
  const templates: { key: string; template: MessageTemplate; module: PushModule }[] = []
  const validate = (id: string) => {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error('无效的模块或模板标识 ' + id)
  }
  for (const module of modules) {
    validate(module.id)
    const path = modulePath(module)
    if (routes.has(path)) throw new Error('重复的模块标识 ' + module.id)
    routes.set(path, module)
    const seen = new Set<string>()
    for (const template of module.templates) {
      validate(template.id)
      const key = module.id + '/' + template.id
      if (seen.has(key)) throw new Error('重复的模板标识 ' + key)
      seen.add(key)
      templates.push({ key, module, template })
    }
  }
  return { modules, templates, Collection, active: (hash: string) => routes.get(hash) }
}

export type Catalog = ReturnType<typeof createCatalog>
