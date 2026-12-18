import { createCatalog } from '../center/catalog.ts'
import { hostPerformance } from './host-performance/index.ts'
import { CollectionActions } from './CollectionActions.tsx'
import { operations } from './operations/index.ts'

export const catalog = createCatalog([hostPerformance, operations], CollectionActions)
