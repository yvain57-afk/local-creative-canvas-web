import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os';
const { default: playwright } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const repo = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const output = join(await realpath(tmpdir()), '2026-10-03', 'local-creative-ui-r2', 'evidence', 'nodes-'+new Date().toISOString().replace(/[:.]/g, '-'))
const fixture = join(output, 'project')
await mkdir(fixture, { recursive: true })
const origin = 'http://127.0.0.1:43224'
const server = spawn(process.execPath, [join(repo, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '43224', '--strictPort'], { cwd: repo, env: { ...process.env, COWART_PROJECT_DIR: fixture, COWART_CANVAS_DIR: join(fixture, 'canvas') }, stdio: ['ignore', 'pipe', 'pipe'] })
let logs = '', browser, page
server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d)
const report = { output, checks: [], errors: [] }
const pause = ms => new Promise(r => setTimeout(r, ms))
async function until(fn) { const end = Date.now() + 15000; while (Date.now() < end) { if (await fn()) return; await pause(100) }; throw Error('Timed out') }
async function check(name, fn) { await fn(); report.checks.push(name); console.log(`PASS ${name}`) }
async function nodes() { return page.evaluate(() => window.__cowartEditor.getCurrentPageShapes().filter(s => s.meta.localCreativeNode)) }
async function bindings() { return page.evaluate(() => window.__cowartEditor.store.allRecords().filter(r => r.typeName === 'binding')) }
async function drag(locator, x, y) { const b = await locator.boundingBox(); assert.ok(b); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(x, y, { steps: 15 }); await page.mouse.up() }
try {
  await until(async () => { if (server.exitCode !== null) throw Error(logs); try { return (await fetch(origin)).ok } catch { return false } })
  browser = await playwright.chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] })
  page.on('pageerror', e => report.errors.push(e.message))
  await page.goto(origin); await page.waitForFunction(() => Boolean(window.__cowartEditor))
  await check('palette drag creates native node at drop point; no separate board', async () => {
    await page.getByRole('button', { name: '画布节点', exact: true }).click()
    await drag(page.getByRole('button', { name: '拖出参考素材节点', exact: true }), 530, 330)
    await until(async () => (await nodes()).length === 1)
    await page.getByRole('button', { name: '节点库', exact: true }).click()
    await drag(page.getByRole('button', { name: '拖出设计要求节点', exact: true }), 930, 430)
    await until(async () => (await nodes()).length === 2)
    assert.equal(await page.getByRole('dialog', { name: '设计工作流', exact: true }).count(), 0)
    const positions = await page.evaluate(() => window.__cowartEditor.getCurrentPageShapes().filter(s => s.meta.localCreativeNode).map(s => window.__cowartEditor.pageToScreen(window.__cowartEditor.getShapePageBounds(s).center)))
    assert.ok(Math.abs(positions[0].x - 530) < 2); assert.ok(Math.abs(positions[1].y - 430) < 2)
  })
  let ids
  await check('dragging port binds two nodes; reverse link is allowed', async () => {
    ids = (await nodes()).map(n => n.id)
    const input = await page.getByRole('button', { name: `设计要求输入 ${ids[1]}`, exact: true }).boundingBox()
    await drag(page.getByRole('button', { name: `参考素材输出 ${ids[0]}`, exact: true }), input.x + input.width / 2 + 5, input.y + input.height / 2)
    await until(async () => (await bindings()).length === 2)
    await page.getByRole('button', { name: `设计要求输出 ${ids[1]}`, exact: true }).click()
    await page.getByRole('button', { name: `参考素材输入 ${ids[0]}`, exact: true }).click()
    await until(async () => (await bindings()).length === 4)
  })
  await check('real node movement updates bound arrow, undo restores movement', async () => {
    const before = (await nodes())[0]
    const arrowBefore = await page.evaluate(() => { const e = window.__cowartEditor; return e.getShapePageBounds(e.getCurrentPageShapes().find(s => s.type === 'arrow').id) })
    const pos = await page.evaluate(id => { const e = window.__cowartEditor, b = e.getShapePageBounds(id); return e.pageToScreen({ x: b.x + 100, y: b.y + 30 }) }, ids[0])
    await page.mouse.move(pos.x, pos.y); await page.mouse.down(); await page.mouse.move(pos.x + 40, pos.y + 170, { steps: 14 }); await page.mouse.up()
    await until(async () => Math.abs((await nodes())[0].y - before.y) > 100)
    const arrowAfter = await page.evaluate(() => { const e = window.__cowartEditor; return e.getShapePageBounds(e.getCurrentPageShapes().find(s => s.type === 'arrow').id) })
    assert.notDeepEqual(arrowAfter, arrowBefore)
    await page.keyboard.press('Meta+z')
    await until(async () => Math.abs((await nodes())[0].y - before.y) < 1)
    assert.equal((await bindings()).length, 4)
  })
  await check('edit brief on canvas; disconnect, undo and reload retain data and links', async () => {
    await page.evaluate(id => { window.__cowartEditor.select(id) }, ids[1])
    await page.getByRole('textbox', { name: '设计需求', exact: true }).fill('S70 高尔夫海报，测试保留节点')
    await page.getByRole('button', { name: /^断开画布连线 / }).first().click()
    await until(async () => (await bindings()).length === 2)
    await page.evaluate(() => { window.__cowartEditor.undo() })
    await until(async () => (await bindings()).length === 4)
    await page.getByRole('button', { name: '保存画布', exact: true }).click()
    await until(async () => (await page.getByRole('status').allTextContents()).some(t => t.includes('已保存到本机')))
    await page.reload(); await page.waitForFunction(() => Boolean(window.__cowartEditor))
    await until(async () => (await nodes()).length === 2)
    assert.equal((await bindings()).length, 4)
    assert.equal((await nodes()).find(n => n.id === ids[1]).meta.localCreativeNode.data.goal, 'S70 高尔夫海报，测试保留节点')
  })
  await check('negative coordinates, deletion and duplication use native history', async () => {
    await page.evaluate(id => { const e = window.__cowartEditor; e.markHistoryStoppingPoint('QA move'); e.updateShape({ id, type: 'geo', x: -15000, y: -8000 }); e.markHistoryStoppingPoint('QA delete'); e.deleteShapes([id]); e.undo() }, ids[0])
    assert.equal((await nodes()).find(n => n.id === ids[0]).x, -15000)
    await page.evaluate(ids => { const e = window.__cowartEditor; e.markHistoryStoppingPoint('QA copy'); e.duplicateShapes(ids) }, ids)
    assert.equal((await nodes()).length, 4)
    await page.evaluate(() => { window.__cowartEditor.undo() })
    assert.equal((await nodes()).length, 2)
  })
  await check('starter appends to canvas and compiles selected chain without unrelated nodes', async () => {
    await page.getByRole('button', { name: '画布节点', exact: true }).click()
    await page.getByRole('button', { name: '节点库', exact: true }).click()
    await page.getByRole('button', { name: '添加一套设计流程', exact: true }).click()
    await until(async () => (await nodes()).length === 7)
    const brief = (await nodes()).at(-4)
    await page.evaluate(id => { window.__cowartEditor.select(id) }, brief.id)
    await page.getByRole('textbox', { name: '设计需求', exact: true }).fill('设计一组克制的高尔夫海报')
    await page.getByRole('button', { name: '节点库', exact: true }).click()
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    await page.getByRole('button', { name: '准备设计方案', exact: true }).click()
    await page.getByRole('textbox', { name: '完整工作流任务', exact: true }).waitFor()
    await page.getByRole('button', { name: '复制完整任务', exact: true }).click()
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /不要生成图片/)
    const state = await (await fetch(`${origin}/api/design-workflow`)).json()
    assert.equal(state.runs.length, 1); assert.equal(state.runs[0].graph.nodes.length, 5)
    assert.equal(state.runs[0].status, 'prepared')
    await page.getByRole('button', { name: '关闭任务预览', exact: true }).click()
    await page.getByRole('button', { name: '关闭工作流', exact: true }).click()
    await page.screenshot({ path: join(output, 'canvas-nodes.png') })
  })
  await check('accessible controls, keyboard cancel, compact viewport layout', async () => {
    await page.getByRole('button', { name: '节点属性', exact: true }).click()
    const panel = page.getByRole('complementary', { name: '画布节点', exact: true })
    assert.equal(await panel.getByRole('button').evaluateAll(els => els.every(e => e.textContent.trim() || e.getAttribute('aria-label'))), true)
    const inspector = page.getByRole('complementary', { name: '画布节点配置', exact: true })
    assert.equal(await inspector.getByRole('textbox').evaluateAll(els => els.every(e => e.labels?.length || e.getAttribute('aria-label'))), true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(()=>document.querySelector('[data-lcc-workspace]').dataset.mode==='task')
    assert.equal(await panel.isVisible(), false)
    const box = await page.locator('[data-lcc-primary-panel]').boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= 390)
    const ibox = await inspector.boundingBox(); assert.ok(ibox.y >= box.y && ibox.y + ibox.height <= box.y + box.height)
    await page.screenshot({ path: join(output, 'mobile-nodes.png') })
    assert.ok(ibox.x >= box.x && ibox.x + ibox.width <= box.x + box.width)
    await page.getByRole('button', { name: '关闭操作区', exact: true }).focus(); await page.keyboard.press('Escape')
    await page.locator('[data-lcc-primary-panel]').waitFor({ state: 'hidden' })
  })
  await check('double click a node reopens settings after the panel was closed', async () => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForFunction(() => Math.abs(window.__cowartEditor.getViewportScreenBounds().w-document.querySelector('[data-lcc-stage]').getBoundingClientRect().width)<2)
    const source = (await nodes()).findLast(n => n.meta.localCreativeNode.type === 'source')
    await page.evaluate(id => { const e = window.__cowartEditor; e.select(id); e.zoomToBounds(e.getShapePageBounds(id), { targetZoom: 1 }) }, source.id)
    await page.getByRole('button', { name: `参考素材输入 ${source.id}`, exact: true }).waitFor()
    const port = await page.getByRole('button', { name: `参考素材输入 ${source.id}`, exact: true }).boundingBox()
    await page.mouse.dblclick(port.x + 110, port.y - 32)
    await page.getByRole('complementary', { name: '画布节点配置', exact: true }).waitFor()
    await page.getByRole('textbox', { name: '素材文字', exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: '素材文字', exact: true }).count(), 1)
    await page.getByRole('button', { name: `参考素材输出 ${source.id}`, exact: true }).click()
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(async () => (await import('/src/workflows/canvasNodeEditor.js')).getConnection()), null)
  })
  await check('image and native node coexist and a dragged link pins the actual image', async () => {
    await page.getByLabel('选择导入图片', { exact: true }).setInputFiles({ name: 'node-reference.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=', 'base64') })
    await page.waitForFunction(() => window.__cowartEditor.getCurrentPageShapes().some(s => s.type === 'image'))
    const source = (await nodes()).findLast(n => n.meta.localCreativeNode.type === 'source')
    const target = await page.evaluate(async id => {
      const e = window.__cowartEditor, s = e.getShape(id), image = e.getCurrentPageShapes().find(s => s.type === 'image')
      e.updateShape({ id: image.id, type: 'image', x: s.x + 360, y: s.y + 20, props: { w: 100, h: 100 } })
      // Import selects the image and its floating toolbar can cover the source port.
      // Clear that selection before testing the actual node-to-image drag gesture.
      e.setSelectedShapes([])
      e.zoomToBounds({ x: s.x, y: s.y, w: 500, h: 180 }, { targetZoom: 1, animation: { duration: 0 }, force: true })
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return { id: image.id, assetId: image.props.assetId, point: e.pageToScreen({ x: s.x + 410, y: s.y + 70 }) }
    }, source.id)
    await page.screenshot({ path: join(output, 'image-binding-before.png') })
    await drag(page.getByRole('button', { name: `参考素材输出 ${source.id}`, exact: true }), target.point.x, target.point.y)
    await page.screenshot({ path: join(output, 'image-binding-after.png') })
    const refs = await page.evaluate(async id => { const { readCanvasGraph } = await import('/src/workflows/canvasNodeEditor.js'); return readCanvasGraph(window.__cowartEditor, [id]).nodes.find(n => n.id === id).data.references }, source.id)
    if (!refs.some(r => r.shapeId === target.id && r.assetId === target.assetId)) console.log(JSON.stringify({ target, refs, bindingState: await bindings() }))
    assert.ok(refs.some(r => r.shapeId === target.id && r.assetId === target.assetId))
  })
  assert.deepEqual(report.errors, []); report.passed = true
} catch (error) {
  report.failure = error.stack; console.error(error); process.exitCode = 1
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2)); await writeFile(join(output, 'vite.log'), logs)
  await browser?.close(); server.kill('SIGTERM'); console.log(`Report: ${output}`)
}
