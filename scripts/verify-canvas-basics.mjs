import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os';
const { default: playwright } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const { chromium } = playwright

const repository = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const outputParent = await realpath(tmpdir())
const output = join(outputParent, 'canvas-basics-qa', new Date().toISOString().replace(/[:.]/g, '-'))
const fixture = join(output, 'fixture')
await mkdir(fixture, { recursive: true })
const origin = 'http://127.0.0.1:43219'
const report = { startedAt: new Date().toISOString(), repository, fixture, origin, checks: [], screenshots: [], pageErrors: [] }
let viteLog = ''
let browser
let page
const environment = { ...process.env, COWART_PROJECT_DIR: fixture }
delete environment.COWART_CANVAS_DIR
const server = spawn(process.execPath, [join(repository, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '43219', '--strictPort'], {
  cwd: repository, env: environment, stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', (data) => { viteLog += data.toString() })
server.stderr.on('data', (data) => { viteLog += data.toString() })
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await pause(100)
  }
  throw new Error(`Timed out: ${label}`)
}
async function check(name, task) {
  const started = Date.now()
  await task()
  const result = { name, passed: true, elapsedMs: Date.now() - started }
  report.checks.push(result)
  console.log(JSON.stringify(result))
}
async function screenshot(name) {
  const path = join(output, `${name}.png`)
  await page.screenshot({ path, fullPage: true })
  report.screenshots.push(path)
}
async function assertClickable(locator, label) {
  const hit = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return Boolean(target && (target === element || element.contains(target)))
  })
  assert.equal(hit, true, `${label} is not covered by another toolbar`)
}
function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map((value) => {
      const normalized = value / 255
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
    })
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722
  }
  const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
  return (values[0] + .05) / (values[1] + .05)
}
async function canvasState() {
  const response = await fetch(`${origin}/api/canvas`)
  assert.equal(response.status, 200)
  return response.json()
}
async function runtime() {
  return page.evaluate(async () => (await import('/src/runtime/canvasRuntime.js')).getCanvasRuntime())
}
async function waitForSaved() {
  await until(async () => {
    const state = await runtime()
    return !state.dirty && ['ready', 'saved'].includes(state.status)
  }, 'canvas saved')
}
async function dragImage(id, dx, dy) {
  const before = await page.evaluate((shapeId) => {
    const editor = window.__cowartEditor
    const shape = editor.getShape(shapeId)
    editor.select(shapeId)
    const point = editor.pageToScreen({ x: shape.x + shape.props.w / 2, y: shape.y + shape.props.h / 2 })
    return { x: shape.x, y: shape.y, screen: { x: point.x, y: point.y } }
  }, id)
  await page.mouse.move(before.screen.x, before.screen.y)
  await page.mouse.down()
  await page.mouse.move(before.screen.x + dx, before.screen.y + dy, { steps: 10 })
  await page.mouse.up()
  const after = await page.evaluate((shapeId) => {
    const shape = window.__cowartEditor.getShape(shapeId)
    return { x: shape.x, y: shape.y }
  }, id)
  assert.ok(Math.abs(after.x - before.x) > 1 || Math.abs(after.y - before.y) > 1, 'image moved from mouse gesture')
  return after
}

try {
  await until(async () => {
    if (server.exitCode !== null) throw new Error(`Vite exited: ${viteLog}`)
    try { return (await fetch(origin)).ok } catch { return false }
  }, 'isolated Vite startup', 20000)
  const stored = await canvasState()
  assert.ok(String(stored.canvasDir || stored.path).startsWith(fixture + '/'), 'Vite storage is isolated under QA fixture')
  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'] })
  page = await context.newPage()
  page.on('pageerror', (error) => report.pageErrors.push(error.message))
  let failInitialRead = true
  let failRefreshReads = false
  let failWrites = false
  let failedWriteCount = 0
  await page.route('**/api/canvas', async (route) => {
    const method = route.request().method()
    if (method === 'GET' && failInitialRead) {
      failInitialRead = false
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'QA initial load failure' }) })
    } else if (method === 'GET' && failRefreshReads) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'QA refresh failure' }) })
    } else if (method === 'PUT' && failWrites) {
      failedWriteCount += 1
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'QA save failure' }) })
    } else await route.continue()
  })
  await check('initial load failure is visible and retry opens a usable empty canvas', async () => {
    await page.goto(origin)
    await page.getByRole('heading', { name: '画布暂时没有打开' }).waitFor()
    await screenshot('01-load-error')
    await page.getByRole('button', { name: '重新打开画布' }).click()
    await page.waitForFunction(() => Boolean(window.__cowartEditor), { timeout: 20000 })
    await page.getByRole('heading', { name: '从一张图开始' }).waitFor()
    const colors = await page.evaluate(() => {
      const heading = document.querySelector('.cowart-shell-empty h1')
      const paragraph = document.querySelector('.cowart-shell-empty p')
      const background = document.querySelector('.tl-background')
      return { heading: getComputedStyle(heading).color, paragraph: getComputedStyle(paragraph).color,
        background: getComputedStyle(background).backgroundColor, dark: Boolean(document.querySelector('.tl-theme__dark')) }
    })
    assert.equal(colors.dark, true, 'tldraw uses the requested dark color scheme')
    assert.ok(contrastRatio(colors.heading, colors.background) >= 4.5, 'empty canvas heading is readable against actual canvas background')
    assert.ok(contrastRatio(colors.paragraph, colors.background) >= 4.5, 'empty canvas description is readable against actual canvas background')
    report.emptyCanvasColors = { ...colors, headingContrast: contrastRatio(colors.heading, colors.background), paragraphContrast: contrastRatio(colors.paragraph, colors.background) }
    assert.equal(await page.getByText('视觉风格', { exact: true }).count(), 0)
    await screenshot('02-empty-canvas')
  })
  let shapeId
  await check('image import creates and persists a real image shape', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="#e7e8dd"/><circle cx="240" cy="155" r="100" fill="#325745"/><path d="M200 120h80v80h-80z" fill="#d5b26c"/><text x="240" y="288" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#325745">CANVAS QA REFERENCE</text></svg>'
    await page.getByLabel('选择导入图片', { exact: true }).setInputFiles({ name: 'qa-reference.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) })
    await page.waitForFunction(() => window.__cowartEditor.getCurrentPageShapes().filter((shape) => shape.type === 'image').length === 1)
    shapeId = await page.evaluate(() => window.__cowartEditor.getCurrentPageShapes().find((shape) => shape.type === 'image').id)
    await waitForSaved()
    assert.equal((await canvasState()).snapshot.store[shapeId].type, 'image')
  })
  await check('mouse drag persists coordinates and reload restores the moved image', async () => {
    await page.getByRole('button', { name: '查看全部内容', exact: true }).click()
    await pause(240)
    const moved = await dragImage(shapeId, 105, 70)
    await waitForSaved()
    const saved = (await canvasState()).snapshot.store[shapeId]
    assert.equal(saved.x, moved.x)
    assert.equal(saved.y, moved.y)
    await page.reload()
    await page.waitForFunction((id) => Boolean(window.__cowartEditor?.getShape(id)), shapeId)
    const restored = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
    assert.deepEqual(restored, moved)
    await screenshot('03-imported-moved-reloaded')
  })
  await check('failed save retains dirty edits, reports failure, and does not loop', async () => {
    await page.getByRole('button', { name: '查看全部内容', exact: true }).click()
    await pause(240)
    failWrites = true
    await dragImage(shapeId, 60, 30)
    await until(async () => (await runtime()).status === 'error', 'visible save failure')
    assert.equal((await runtime()).dirty, true)
    await page.locator('.cowart-shell-error').waitFor()
    const countAfterFailure = failedWriteCount
    await pause(1600)
    assert.equal(failedWriteCount, countAfterFailure, 'failure must not cause repeated writes')
    assert.equal(failedWriteCount, 1)
    await screenshot('04-save-error')
  })
  await check('keyboard undo and redo restore the dragged image and persist the final state', async () => {
    const baseline = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
    const moved = await dragImage(shapeId, -45, -20)
    await page.keyboard.press('Meta+z')
    await until(async () => {
      const shape = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
      return shape.x === baseline.x && shape.y === baseline.y
    }, 'keyboard undo')
    await page.keyboard.press('Meta+Shift+z')
    await until(async () => {
      const shape = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
      return shape.x === moved.x && shape.y === moved.y
    }, 'keyboard redo')
    // This check runs with the injected save failure still active; the next manual retry persists it.
    assert.equal((await runtime()).dirty, true)
  })
  await check('manual retry saves the retained edit without reimporting', async () => {
    failWrites = false
    await page.getByRole('button', { name: '重试保存画布', exact: true }).click()
    await waitForSaved()
    const current = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
    const saved = (await canvasState()).snapshot.store[shapeId]
    assert.deepEqual({ x: saved.x, y: saved.y }, current)
    assert.equal(await page.locator('.cowart-shell-error').count(), 0)
  })
  await check('a failed refresh preserves visible content and retries through the refresh action', async () => {
    const before = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
    failRefreshReads = true
    await page.getByRole('button', { name: '刷新画布', exact: true }).click()
    await until(async () => { const state = await runtime(); return state.status === 'error' && state.operation === 'refresh' }, 'refresh failure is visible')
    await page.getByRole('button', { name: '重试刷新', exact: true }).waitFor()
    const duringFailure = await page.evaluate((id) => ({ x: window.__cowartEditor.getShape(id).x, y: window.__cowartEditor.getShape(id).y }), shapeId)
    assert.deepEqual(duringFailure, before)
    await screenshot('04b-refresh-error')
    failRefreshReads = false
    await page.getByRole('button', { name: '重试刷新', exact: true }).click()
    await waitForSaved()
    assert.equal(await page.locator('.cowart-shell-error').count(), 0)
  })
  await page.evaluate(() => {
    window.__qaSent = []
    window.openai = { ...(window.openai || {}), sendFollowUpMessage: async (message) => { window.__qaSent.push(message); return {} } }
  })
  await check('Markdown prompt import preserves Chinese source and supports variables, image references, preview and mock sending', async () => {
    await page.getByRole('button', { name: '套用外部提示词', exact: true }).click()
    const source = '# 外部提示词模板\n\n为 {{主题}} 制作博物馆风格海报。\n保留产品外形，留白，纸张质感。'
    await page.locator('.cowart-prompt-panel input[type="file"]').setInputFiles({ name: '提示词模板.md', mimeType: 'text/markdown', buffer: Buffer.from(source, 'utf8') })
    await until(async () => await page.getByLabel('外部提示词', { exact: true }).inputValue() === source, 'Markdown import preserves original Chinese text')
    assert.equal(await page.getByLabel('外部提示词', { exact: true }).inputValue(), source)
    await page.getByLabel('主题', { exact: true }).fill('高尔夫手表')
    await page.locator('#prompt-count').selectOption('2')
    await page.locator('#prompt-ratio').selectOption('9:16')
    await page.getByRole('button', { name: '引用选中图片', exact: true }).click()
    await page.getByRole('button', { name: '预览完整请求', exact: true }).click()
    const preview = await page.locator('.cowart-prompt-preview').innerText()
    assert.match(preview, /高尔夫手表/)
    assert.ok(preview.includes(shapeId))
    assert.match(preview, /数量：2 张/)
    assert.match(preview, /比例：9:16/)
    await screenshot('05-external-prompt')
    await page.getByRole('button', { name: '发送到 Codex', exact: true }).click()
    await until(async () => (await page.evaluate(() => window.__qaSent.length)) === 1, 'mock send accepted')
    assert.match(await page.locator('.cowart-prompt-feedback').innerText(), /已发送/)
    report.mockMessages = await page.evaluate(() => window.__qaSent)
    assert.equal(report.mockMessages.length, 1, 'only one mock message was sent; no real generation was called')
  })
  await check('closing and reopening preserves the prompt draft and variable values', async () => {
    await page.getByRole('button', { name: /^关闭(?:提示词面板|外部提示词)$/ }).click()
    await page.getByRole('button', { name: '套用外部提示词', exact: true }).click()
    assert.match(await page.getByLabel('外部提示词', { exact: true }).inputValue(), /博物馆风格/)
    assert.equal(await page.getByLabel('主题', { exact: true }).inputValue(), '高尔夫手表')
    assert.equal(await page.locator('#prompt-count').inputValue(), '2')
    assert.equal(await page.locator('#prompt-ratio').inputValue(), '9:16')
  })
  await check('a pending mock submission remains locked across closing and reopening the panel', async () => {
    await page.evaluate(() => {
      window.openai.sendFollowUpMessage = async (message) => {
        window.__qaSent.push(message)
        await new Promise((resolve) => { window.__qaResolveSend = resolve })
        return {}
      }
    })
    await page.getByRole('button', { name: '发送到 Codex', exact: true }).click()
    await until(async () => await page.evaluate(() => Boolean(window.__qaResolveSend)), 'mock send is pending')
    await page.getByRole('button', { name: /^关闭(?:提示词面板|外部提示词)$/ }).click()
    await page.getByRole('button', { name: '套用外部提示词', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '正在处理…', exact: true }).isDisabled(), true)
    await page.getByLabel('外部提示词', { exact: true }).press('Meta+Enter')
    assert.equal(await page.evaluate(() => window.__qaSent.length), 2, 'reopened panel does not submit another mock request')
    await page.evaluate(() => { window.__qaResolveSend(); delete window.__qaResolveSend })
    await page.getByRole('button', { name: '发送到 Codex', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '发送到 Codex', exact: true }).isEnabled(), true)
    report.mockMessages = await page.evaluate(() => window.__qaSent)
  })
  await check('narrow viewport has no document overflow and keeps prompt actions accessible', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await screenshot('06-mobile-prompt')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
    const send = page.getByRole('button', { name: '发送到 Codex', exact: true })
    await send.scrollIntoViewIfNeeded()
    const rect = await send.boundingBox()
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 390 && rect.y + rect.height <= 844, 'send action fits the viewport')
    await assertClickable(send, 'mobile prompt send')
    await assertClickable(page.getByRole('button', { name: '复制请求', exact: true }), 'mobile prompt copy')
    await assertClickable(page.getByRole('button', { name: /^关闭(?:提示词面板|外部提示词)$/ }), 'mobile prompt close')
    await assertClickable(page.getByRole('button', { name: '刷新画布', exact: true }), 'mobile canvas refresh')
    await page.getByRole('button', { name: /^关闭(?:提示词面板|外部提示词)$/ }).click()
    await screenshot('07-mobile-canvas')
  })
  assert.deepEqual(report.pageErrors, [], 'no uncaught browser errors')
  report.passed = true
} catch (error) {
  report.passed = false
  report.error = { message: error.message, stack: error.stack }
  if (page && !page.isClosed()) {
    try { await screenshot('failure'); report.visibleText = (await page.locator('body').innerText()).slice(-18000) } catch {}
  }
  process.exitCode = 1
} finally {
  report.finishedAt = new Date().toISOString()
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2))
  await writeFile(join(output, 'vite.log'), viteLog)
  await browser?.close()
  server.kill('SIGTERM')
  console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, report: join(output, 'report.json'), error: report.error?.message }))
}
