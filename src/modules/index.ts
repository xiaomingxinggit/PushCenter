import { createCatalog } from '../center/catalog.ts'
import { hostPerformance } from './host-performance/index.ts'
import { CollectionActions } from './CollectionActions.tsx'
import { douyinDaily, operations } from './operations/index.ts'
import { video } from './video/index.ts'
import { pdd } from './pdd/index.ts'

export const catalog = createCatalog([hostPerformance, operations, douyinDaily, video, pdd], CollectionActions)
