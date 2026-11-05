import { realpath, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const args = process.argv.slice(2)
if (args.includes('--help')) { console.log('npm run web -- --project-dir /absolute/project --port 43218'); process.exit(0) }
function option(name, fallback) { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1] }
const requested = option('--project-dir', process.env.COWART_PROJECT_DIR)
if (!requested) throw new Error('请通过 --project-dir 明确指定保存画布的项目目录')
const projectDir = await realpath(requested)
if (!(await stat(projectDir)).isDirectory()) throw new Error('项目路径不是目录')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(option('--port', '43218'))
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口无效')
if (projectDir === root || projectDir.startsWith(root + '/')) throw new Error('作品目录不能放在插件源码内部')
process.env.COWART_PROJECT_DIR = projectDir
delete process.env.COWART_CANVAS_DIR
process.env.LCC_WEB_APP = '1'
const { createServer } = await import('vite')
const server = await createServer({ root, configFile: resolve(root, 'vite.config.js'), server: { host: '127.0.0.1', port, strictPort: true } })
await server.listen()
console.log(`Local Creative Canvas Web: http://127.0.0.1:${port}/`)
console.log(`本地作品目录: ${projectDir}/canvas；API Key: ${process.env.OPENAI_API_KEY ? '已通过环境变量配置' : '从本机钥匙串恢复，首次在网页底部设置中连接'}`)
if (args.includes('--open') && process.platform === 'darwin') spawn('open', [`http://127.0.0.1:${port}/`], { stdio: 'ignore' }).on('error', () => {})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close().then(() => process.exit(0)) })
