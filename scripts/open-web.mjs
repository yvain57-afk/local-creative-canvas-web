import { spawn } from 'node:child_process'
import { ensureWebServer } from './web-launcher.mjs'
const projectDir = process.argv[2]
if (!projectDir) throw new Error('请指定项目目录')
const { url } = await ensureWebServer(projectDir)
if (process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore' }).unref()
console.log(url)
