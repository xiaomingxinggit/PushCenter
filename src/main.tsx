import './local-runtime.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PushCenter } from './center/PushCenter.tsx'
import { catalog } from './modules/index.ts'
import { setShopLabels } from './center/shops.ts'
import './assets/brand.css'
import './styles.css'
import './center/center.css'
import './modules/operations/workspace.css'

const labels=window.desktopRuntime?.shopLabels ?? document.querySelector<HTMLMetaElement>('meta[name="pushcenter-shops"]')?.content
if (labels) setShopLabels(JSON.parse(decodeURIComponent(labels)))
createRoot(document.getElementById('root')!).render(<StrictMode><PushCenter catalog={catalog} /></StrictMode>)
