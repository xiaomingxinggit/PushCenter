import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { electronSimple } from 'vite-plugin-electron/multi-env'

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1' },
  plugins: [
    react(),
    electronSimple({
      main: {
        input: 'electron/main/index.ts',
        onstart({ startup }) {
          void startup(['.'])
        },
        options: {
          build: {
            outDir: 'dist-electron/main',
            rolldownOptions: {
              // Playwright 按包路径查找驱动，opentype.js 的默认导出由 Node 加载 CommonJS 入口提供。
              external: ['playwright-core', '@playwright/mcp', 'opentype.js', /^@modelcontextprotocol\//,
                'react', 'react/jsx-runtime', 'react-dom/server'],
              output: { format: 'es', entryFileNames: 'index.js' },
            },
          },
        },
      },
      preload: {
        input: 'electron/preload/index.ts',
        onstart({ startup }) {
          void startup(['.'])
        },
        options: {
          build: {
            outDir: 'dist-electron/preload',
            rolldownOptions: {
              output: { format: 'cjs', entryFileNames: 'index.cjs' },
            },
          },
        },
      },
    }),
  ],
  build: { outDir: 'dist/desktop' },
})
