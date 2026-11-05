import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os';
const { default: playwright } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const repo = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const scratch = await realpath(tmpdir())
const output = join(scratch, '2026-09-17', 'design-workflow-qa', new Date().toISOString().replace(/[:.]/g, '-'))
const fixture = join(output, 'project')
await mkdir(fixture, { recursive: true })
const origin = 'http://127.0.0.1:43223'
const report = { output, checks: [], errors: [] }
const env = { ...process.env, COWART_PROJECT_DIR: fixture, COWART_CANVAS_DIR: join(fixture, 'canvas') }
const server = spawn(process.execPath, [join(repo, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '43223', '--strictPort'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
let logs = '', browser, page, client
server.stdout.on('data', d => logs += d); server.stderr.on('data', d => logs += d)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await predicate()) return; await pause(100) }
  throw new Error('Timed out waiting for acceptance condition')
}
async function state() { return (await fetch(`${origin}/api/design-workflow`)).json() }
async function canvasNodes() { return page.evaluate(() => window.__cowartEditor.getCurrentPageShapes().filter(s => s.meta.localCreativeNode)) }
async function selectNode(type) { const n = (await canvasNodes()).findLast(n => n.meta.localCreativeNode.type === type); await page.evaluate(id => { window.__cowartEditor.select(id) }, n.id); return n }
async function check(name, fn) { await fn(); report.checks.push(name); console.log(`PASS ${name}`) }
async function tool(name, args) {
  const result = await client.callTool({ name, arguments: { projectDir: fixture, ...args } })
  if (result.isError) throw Error(result.content[0].text)
  return result.structuredContent
}
const concepts = Array.from({ length: 3 }, (_, i) => ({ id: `concept-${i}`, title: ['读懂果岭', '一杆之前', '球场观察仪'][i], idea: 'QA 回执示例：用地形结构组织视觉，不是实际 AI 策划。', composition: '大留白与单一聚焦方向', palette: '灰绿 / 暖白', copy: '读懂果岭', preservation: '原始产品轮廓', risks: '生成后需要核对表盘' }))

try {
  await until(async () => { if (server.exitCode !== null) throw Error(logs); try { return (await fetch(origin)).ok } catch { return false } })
  client = new Client({ name: 'workflow-acceptance', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(repo, 'scripts/start-mcp.mjs')], env }))
  browser = await playwright.chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] })
  page = await context.newPage()
  page.on('pageerror', error => report.errors.push(error.message))
  await page.goto(origin)
  await page.waitForFunction(() => Boolean(window.__cowartEditor))
  await check('open, enter brief, persist to isolated project', async () => {
    await page.getByRole('button', { name: '画布节点', exact: true }).click()
    await page.getByRole('button', { name: '添加一套设计流程', exact: true }).click()
    await selectNode('brief')
    await page.getByRole('textbox', { name: '设计需求', exact: true }).fill('给 S70 做一张高尔夫海报，产品不变形')
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    await until(async () => (await state()).graph.nodes.find(n => n.type === 'brief').data.goal.includes('S70'))
    assert.equal((await state()).canvasDir, join(fixture, 'canvas'))
    await page.getByRole('button', { name: '关闭工作流', exact: true }).click()
  })
  await check('real pointer drag and disconnect/reconnect persist', async () => {
    const before = await selectNode('source')
    // Position the chosen chain at readable scale for direct pointer operations.
    await page.evaluate(id => { const e = window.__cowartEditor; e.select(id); e.zoomToBounds(e.getShapePageBounds(id), { targetZoom: 1 }) }, before.id)
    const pos = await page.evaluate(id => { const e = window.__cowartEditor, b = e.getShapePageBounds(id); return e.pageToScreen({ x: b.x + 100, y: b.y + 30 }) }, before.id)
    await page.mouse.move(pos.x, pos.y); await page.mouse.down(); await page.mouse.move(pos.x + 38, pos.y + 50, { steps: 8 }); await page.mouse.up()
    await until(async () => (await canvasNodes()).find(n => n.id === before.id).y > before.y + 10)
    await page.getByRole('button', { name: /^断开画布连线 / }).first().click()
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    assert.equal(await page.getByRole('dialog', { name: '设计工作流', exact: true }).count(), 0)
    const brief = (await canvasNodes()).find(n => n.meta.localCreativeNode.type === 'brief')
    await page.getByRole('button', { name: `参考素材输出 ${before.id}`, exact: true }).click()
    await page.evaluate(id => { const e = window.__cowartEditor; e.select(id); e.zoomToBounds(e.getShapePageBounds(id), { targetZoom: 1 }) }, brief.id)
    await page.getByRole('button', { name: `设计要求输入 ${brief.id}`, exact: true }).click()
    await page.getByRole('button', { name: '保存画布', exact: true }).click()
    await until(async () => (await page.getByRole('status').allTextContents()).some(t => t.includes('已保存到本机')))
  })
  await check('refresh restores graph and browser copy prepares without invoking a model', async () => {
    await page.reload(); await page.waitForFunction(() => Boolean(window.__cowartEditor))
    await page.getByRole('button', { name: '画布节点', exact: true }).click()
    await selectNode('brief')
    await page.getByRole('textbox', { name: '设计需求', exact: true }).waitFor()
    assert.match(await page.getByRole('textbox', { name: '设计需求', exact: true }).inputValue(), /S70/)
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    await page.getByRole('button', { name: '准备设计方案', exact: true }).click()
    await page.getByRole('textbox', { name: '完整工作流任务', exact: true }).waitFor()
    await page.getByRole('button', { name: '复制完整任务', exact: true }).click()
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /不要生成图片/)
    assert.equal((await state()).runs[0].status, 'prepared')
    await page.getByRole('button', { name: '关闭任务预览', exact: true }).click()
  })
  await check('MCP returns real structured concepts; production is explicit and pinned', async () => {
    const run = (await state()).runs[0]
    await tool('update_local_creative_workflow_run', { runId: run.id, patch: { status: 'running', activeNodeId: run.graph.nodes.find(n => n.type === 'director').id } })
    await tool('update_local_creative_workflow_run', { runId: run.id, patch: { status: 'awaiting_approval', concepts } })
    await page.getByRole('heading', { name: '读懂果岭', exact: true }).waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(output, 'desktop-concepts.png') })
    await page.getByRole('button', { name: '采用此方案' }).first().click()
    await page.getByRole('textbox', { name: '完整工作流任务', exact: true }).waitFor()
    const run2 = (await state()).runs[1]
    assert.equal(run2.mode, 'produce'); assert.equal(run2.concept.id, 'concept-0')
    assert.match(run2.prompt, /可编辑版式/)
    await page.getByRole('button', { name: '关闭任务预览', exact: true }).click()
  })
  await check('editable delivery uses actual HTML canvas object and verifies result', async () => {
    const run = (await state()).runs[1]
    const result = await tool('insert_cowart_html_draft', {
      htmlContent: '<!doctype html><html><body style="margin:0;background:#f2efe7;color:#283525;padding:40px;box-sizing:border-box;font-family:serif"><p>WORKFLOW ACCEPTANCE / NOT AI GENERATED</p><h1 style="font-size:70px">读懂果岭</h1><p>真实 HTML 交付链路测试 · 不调用图像模型</p></body></html>',
      displayWidth: 360, displayHeight: 640, fileName: 'workflow-qa.html', updateExistingDraft: false, replaceDraftHolder: false,
    })
    assert.ok(result.shapeId)
    await tool('update_local_creative_workflow_run', { runId: run.id, patch: { status: 'complete', shapeIds: [result.shapeId], message: 'QA 实际写入 HTML 对象；没有调用生图。' } })
    await page.getByRole('button', { name: '查看作品', exact: true }).waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: '查看作品', exact: true }).click()
    await page.waitForFunction(id => Boolean(window.__cowartEditor.getShape(id)), result.shapeId)
    await page.getByRole('dialog', { name: '设计工作流', exact: true }).waitFor({ state: 'detached' })
    await page.screenshot({ path: join(output, 'editable-delivery.png') })
    await page.getByRole('button', { name: '关闭节点面板', exact: true }).click()
  })
  await check('chat brief uses same graph; host handoff is acknowledged once, not marked complete', async () => {
    await page.evaluate(() => { window.openai = { sendFollowUpMessage: async payload => { window.__workflowSent = (window.__workflowSent || 0) + 1; window.__workflowPayload = payload; return {} } } })
    await page.getByRole('button', { name: /描述你想生成什么/ }).click()
    await page.getByRole('textbox', { name: '告诉 Codex 你想在画布上完成什么', exact: true }).fill('用聊天开启一个新设计需求')
    await page.getByRole('button', { name: '先做设计方案', exact: true }).click()
    await selectNode('brief')
    await page.getByRole('textbox', { name: '设计需求', exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: '设计需求', exact: true }).inputValue(), '用聊天开启一个新设计需求')
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    await page.getByRole('button', { name: '准备设计方案', exact: true }).click()
    await page.getByRole('button', { name: '发送到 Codex', exact: true }).click()
    await until(async () => (await state()).runs.at(-1).status === 'submitted')
    assert.equal(await page.evaluate(() => window.__workflowSent), 1)
    assert.equal(await page.getByRole('button', { name: '发送到 Codex', exact: true }).isDisabled(), true)
    await page.getByRole('button', { name: '关闭任务预览', exact: true }).click()
    const run = (await state()).runs.at(-1)
    await tool('update_local_creative_workflow_run', { runId: run.id, patch: { status: 'failed', message: 'QA 结束模拟交接；没有执行模型。' } })
    await page.getByRole('button', { name: '关闭工作流', exact: true }).click()
  })
  await check('save failure keeps edits and exposes export plus reload recovery', async () => {
    await selectNode('brief')
    await page.getByRole('textbox', { name: '设计需求', exact: true }).waitFor()
    await page.route('**/api/design-workflow', route => route.request().method() === 'PUT' ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'QA 保存失败' }) }) : route.continue())
    await page.getByRole('textbox', { name: '设计需求', exact: true }).fill('这个草稿必须保留')
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    await page.getByRole('button', { name: '导出当前草稿', exact: true }).waitFor()
    assert.equal((await canvasNodes()).findLast(n => n.meta.localCreativeNode.type === 'brief').meta.localCreativeNode.data.goal, '这个草稿必须保留')
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出当前草稿', exact: true }).click()
    await (await downloading).saveAs(join(output, 'recovered-draft.json'))
    await page.unroute('**/api/design-workflow')
    await page.getByRole('button', { name: '保存工作流', exact: true }).click()
    await until(async () => (await state()).graph.nodes.find(n => n.type === 'brief').data.goal === '这个草稿必须保留')
    await page.getByRole('button', { name: '关闭工作流', exact: true }).click()
  })
  await check('mobile layout, accessible labels and keyboard close', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '用这组节点准备设计方案', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '设计工作流', exact: true })
    await dialog.waitFor()
    const bbox = await dialog.boundingBox(); assert.ok(bbox.x >= 0 && bbox.x + bbox.width <= 390)
    for (const name of ['关闭工作流', '保存工作流']) {
      const button = page.getByRole('button', { name, exact: true })
      assert.equal(await button.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }), true)
    }
    assert.equal(await dialog.getByRole('textbox').evaluateAll(elements => elements.every(el => el.labels?.length || el.getAttribute('aria-label'))), true)
    await page.screenshot({ path: join(output, 'mobile.png') })
    await page.getByRole('button', { name: '关闭工作流', exact: true }).focus(); await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  })
  assert.deepEqual(report.errors, [])
  report.passed = true
} catch (error) {
  report.failure = error.stack
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  console.error(error); process.exitCode = 1
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2))
  await writeFile(join(output, 'vite.log'), logs)
  await browser?.close(); await client?.close(); server.kill('SIGTERM')
  console.log(`Report: ${output}`)
}
