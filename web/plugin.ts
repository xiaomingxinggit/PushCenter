import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Plugin } from 'vite'
import { webApi } from './api.ts'
import { shopLabels } from '../src/center/shops.ts'

export function localWebPlugin(actions: Parameters<typeof webApi>[0], appDir: string) {
  const api = webApi(actions)
  const nonce = randomBytes(18).toString('base64')
  function inject(html: string) {
    const labels=encodeURIComponent(JSON.stringify(shopLabels()))
    return html.replace('<head>', '<head><meta name="pushcenter-session" content="' + api.token +
      '"><meta name="pushcenter-shops" content="' + labels + '">')
  }
  const plugin: Plugin = {
    name: 'pushcenter-local',
    configureServer(server) {
      server.middlewares.use((req,res,next) => { void api.handle(req,res,next) })
    },
    transformIndexHtml(html) {
      return inject(html).replace("script-src 'self'", "script-src 'self' 'nonce-" + nonce + "'")
    },
    async configurePreviewServer(server) {
      const html = inject(await readFile(join(appDir,'dist/web/index.html'),'utf8'))
      server.middlewares.use((req,res,next) => {
        void api.handle(req,res,() => {
          const path = req.url?.split('?')[0]
          if (path === '/' || path === '/index.html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
            res.end(html)
          } else if (path?.startsWith('/assets/')) next()
          else { res.writeHead(404); res.end() }
        })
      })
    },
  }
  return { plugin, nonce }
}
