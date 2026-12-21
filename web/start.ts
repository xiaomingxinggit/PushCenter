import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mkdir, mkdtemp, rmdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createServer, preview } from 'vite'
import { createLocalService } from '../electron/main/local-service.ts'
import { savePictures } from '../electron/main/delivery.ts'
import { renderWebPicture } from './picture.ts'
import { localWebPlugin } from './plugin.ts'
import { runtimePaths } from '../electron/main/profile.ts'

const dev = process.argv.includes('--dev')
const flag = process.argv.indexOf('--port')
const port = flag < 0 ? dev ? 5173 : 4173 : Number(process.argv[flag + 1])
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效。')
const appDir = resolve(import.meta.dirname, '..')
const { appData, local, scheduleDir, legacyScheduleDir, downloads } = runtimePaths()
const native = join(appDir, 'dist', 'native', 'ReadRoster.exe')

async function openFolder(path: string) {
  await new Promise<void>((ok, fail) => {
    const child = spawn('explorer.exe', [path], { windowsHide: true, stdio: 'ignore', shell: false })
    child.once('error', () => fail(new Error('无法打开本机文件夹。')))
    child.once('spawn', () => { child.unref(); ok() })
  })
}

// 由 Vite 独立编译共享的 React 报告组件，后台不依赖前台网页。
const {renderDaily} = await import(new URL('../dist/report/daily-preview.js',import.meta.url).href)
if (typeof renderDaily !== 'function') throw new Error('定时日报渲染组件加载失败，请重新构建 Web 服务。')
const service = await createLocalService({
  renderDaily,
  appDir, appData, local, scheduleDir, legacyScheduleDir, native, temp: tmpdir(), openFolder, capture: renderWebPicture,
})
const exportsByFolder = new Map<string, string>()
let exporting = false
service.actions.set('center:save-pictures', async input => {
  if (exporting) throw new Error('正在导出图片，请稍候。')
  exporting = true
  try {
    await mkdir(downloads, { recursive: true })
    const stamp = new Date(Date.now() + 8 * 3600000).toISOString().slice(0,19).replace(/[T:]/g,'-')
    const dir = await mkdtemp(join(downloads, stamp + '-'))
    try {
      const files = await savePictures(dir, service.scheduleLocation.directory, input, renderWebPicture,service.videoOriginal)
      const folder = dir.slice(downloads.length + 1)
      exportsByFolder.set(folder, dir)
      return files.map(file => folder + '/' + file)
    } catch (error) {
      await rmdir(dir).catch(() => {})
      throw error
    }
  } finally { exporting = false }
})
service.actions.set('center:open-pictures', async folder => {
  const dir = typeof folder === 'string' && exportsByFolder.get(folder)
  if (!dir) throw new Error('请在下载目录的 PushCenter 文件夹中查看。')
  await openFolder(dir)
})

const { plugin, nonce } = localWebPlugin(service.actions, appDir)
const listen = { host:'127.0.0.1', port, strictPort:true, cors:false }
const config = { root:appDir, plugins:[plugin] }
const server = dev
  ? await (await createServer({ ...config, html:{ cspNonce:nonce }, server:{ ...listen,
    fs:{ deny:['.env','.env.*','**/*.{local,private}.json','**/*.{crt,pem,dpapi,sqlite,sqlite-wal,sqlite-shm,xlsx,csv,log}', '**/.git/**','**/release/**','**/dist/check/**'] },
  } })).listen()
  : await preview({ ...config, preview:listen })
server.printUrls()
let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  await Promise.allSettled([server.close(),service.close()])
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
