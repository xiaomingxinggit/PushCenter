import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

// 用用户数据目录区分实例。进程退出后由系统释放命名管道，无需删除陈旧 PID 文件。
export async function lockCollector(dir: string) {
  const key = createHash('sha256').update(resolve(dir).toLowerCase()).digest('hex').slice(0, 32)
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\PushCenter-' + key : join(tmpdir(), 'pc-' + key + '.sock')
  const server = createServer(socket => socket.destroy())
  await new Promise<void>((ready, fail) => {
    server.once('error', () => fail(new Error('本机已有 PushCenter 采集服务，请先关闭其他实例。')))
    server.listen(path, ready)
  })
  server.unref()
  return () => server.close()
}
