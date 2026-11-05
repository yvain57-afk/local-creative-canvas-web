import { spawn } from 'node:child_process'
import { realpath, mkdir, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export async function ensureWebServer(requested, { port = 43218 } = {}) {
  const projectDir = await realpath(requested), url = `http://127.0.0.1:${port}/`
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效')
  async function inspect() {
    try {
      const r = await fetch(url + 'api/web-images/status', { signal: AbortSignal.timeout(2000) })
      if (!r.ok) return null
      const status = await r.json()
      if (typeof status.projectDir !== 'string') return null
      return status
    } catch { return null }
  }
  function verify(status) {
    if (status.projectDir !== projectDir) throw new Error('端口已被另一个画布项目使用；未打开错误项目')
  }
  const existing = await inspect()
  if (existing) { verify(existing); return { url, reused: true } }
  const logDir = join(root, '.cache/web'), id = createHash('sha256').update(projectDir).digest('hex').slice(0, 16)
  await mkdir(logDir, { recursive: true, mode: 0o700 })
  const logPath = join(logDir, `web-${id}-${port}.log`), log = await open(logPath, 'a', 0o600)
  let child, failure = null
  try {
    // One local application server; no watchdog, login agent or auto-restart.
    // Separate process group + file descriptors survive closing this launcher.
    child = spawn(process.execPath, [join(root, 'scripts/start-web.mjs'), '--project-dir', projectDir, '--port', String(port)], {
      cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd],
    })
    child.once('error', () => { failure = new Error('无法启动本地画布服务') })
    child.once('exit', code => { failure = new Error(`本地画布服务未启动（${code}）；日志：${logPath}`) })
    child.unref()
  } finally { await log.close() }
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const status = await inspect()
    if (status) { verify(status); return { url, reused: false, pid: child.pid, logPath } }
    if (failure) throw failure
    await new Promise(r => setTimeout(r, 200))
  }
  child.kill('SIGTERM')
  throw new Error(`本地服务启动超时；日志：${logPath}`)
}
