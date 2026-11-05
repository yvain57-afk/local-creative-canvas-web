import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, chmod, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile), root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let preparing
async function helperPath() {
  if (!preparing) preparing = (async () => {
    const source = join(root, 'web/keychain-helper.swift'), cache = join(root, '.cache/keychain')
    const fingerprint = createHash('sha256').update(await readFile(source)).digest('hex').slice(0, 16)
    const target = join(cache, `keychain-helper-${fingerprint}`)
    try { await access(target); return target } catch { /* Compile once per source version. */ }
    await mkdir(cache, { recursive: true, mode: 0o700 })
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      await run('/usr/bin/swiftc', [source, '-O', '-o', temp], { timeout: 120000, maxBuffer: 65536 })
      await chmod(temp, 0o700)
      await rename(temp, target)
    } finally { await rm(temp, { force: true }) }
    return target
  })().catch(error => { preparing = null; throw new Error('无法准备本机钥匙串连接，请检查本机开发工具') })
  return preparing
}
export function createKeychainStore(projectDir, { service = 'com.yvainair.local-creative-canvas.openai-api' } = {}) {
  const account = createHash('sha256').update(resolve(projectDir)).digest('hex')
  async function request(operation, value) {
    if (process.platform !== 'darwin') throw new Error('当前系统没有macOS钥匙串')
    const helper = await helperPath()
    const result = await new Promise((resolveResult, reject) => {
      const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] })
      let output = '', overflow = false
      const timeout = setTimeout(() => { child.kill(); reject(new Error('钥匙串操作超时，请完成系统授权后重试')) }, 60000)
      child.stdout.on('data', bytes => { output += bytes; if (output.length > 65536) { overflow = true; child.kill() } })
      // Never include helper stdout/stderr or stdin in diagnostics.
      child.stderr.resume()
      child.on('error', () => { clearTimeout(timeout); reject(new Error('无法打开本机钥匙串连接')) })
      child.on('close', code => {
        clearTimeout(timeout)
        if (code || overflow) return reject(new Error('本机钥匙串操作未完成'))
        try { resolveResult(JSON.parse(output)) } catch { reject(new Error('本机钥匙串返回无效状态')) }
      })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify({ operation, service, account, ...(value ? { value } : {}) }))
    })
    if (!result.ok) throw new Error(`本机钥匙串未授权或不可用（${result.status}）`)
    return result.value ?? null
  }
  return { read: () => request('read'), write: value => request('write', value), remove: () => request('remove') }
}
