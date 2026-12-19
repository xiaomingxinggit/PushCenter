import type { Hour, Range, Shift, Store } from './roi.ts'
import type { Request } from '../operations/runtime.ts'
import type { PerformanceCollection } from '../../../electron/main/collection.ts'

export type Collection = ReturnType<PerformanceCollection['view']> & { syncing?: boolean }
export type Connection = { profile: string; hasToken: boolean }
export type ConnectionPatch = { profile?: string; token?: string; clearToken?: true }
export type ScheduleResult = { shifts: Shift[]; bytes: Uint8Array; downloadedAt: string; sameContent?: boolean }
export type HourResult = { hours: Hour[]; collectedAt: string; byShop?: Partial<Record<Store, string>>; warning?: string }

export interface HostRuntime {
  savedSchedule(): Promise<ScheduleResult | null>
  syncSchedule(): Promise<ScheduleResult>
  syncAndCollect?(range: Range, operations?: Request): Promise<ScheduleResult>
  loadHours(): Promise<HourResult>
  collect(range: Range): Promise<Collection>
  collectionStatus(): Promise<Collection>
  resume(id: string): Promise<Collection>
  stop(id: string): Promise<Collection>
  connection?(): Promise<Connection>
  configure?(patch: ConnectionPatch): Promise<Connection>
  importConnection?(): Promise<Connection>
  openFolder(): Promise<void>
  onProgress(handler: (status: string) => void): () => void
}
