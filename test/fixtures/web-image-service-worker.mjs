import { parentPort } from 'node:worker_threads'
const cases = []; const test = (name, run) => cases.push({ name, run })
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { PNG } from 'pngjs'
import { createWebImageService } from '../../web/image-service.mjs'
import { webApiPlugin } from '../../web/api-plugin.mjs'
import { saveCowartCanvasSnapshot, readCowartCanvasState } from '../../mcp/lib/canvas-storage.mjs'
import { insertLocalCreativeImageBatch } from '../../mcp/lib/image-batch.mjs'

const key = 'sk-test-only-not-a-real-secret-123456'
const id = () => 'web-' + randomUUID()
const input = () => ({ id: id(), prompt: 'Test image, do not call a model', pageId: 'page:page' })
const snapshot = () => ({ schema: { schemaVersion: 2, sequences: {} }, store: { 'page:page': { id: 'page:page', typeName: 'page', name: 'Test', index: 'a1', meta: {} } } })
const png = new PNG({ width: 1024, height: 1024 }); png.data.fill(160)
const encoded = PNG.sync.write(png).toString('base64')
const response = () => new Response(JSON.stringify({ data: [{ b64_json: encoded }], usage: { total_tokens: 10 } }), { headers: { 'x-request-id': 'req-test' } })
async function fixture(t) {
  const projectDir = await mkdtemp(join(tmpdir(), 'lcc-web-test-')), scope = { projectDir, canvasDir: join(projectDir, 'canvas') }
  t.after(() => rm(projectDir, { recursive: true, force: true }))
  await saveCowartCanvasSnapshot(scope, snapshot())
  return scope
}
test('missing key stops before a job or API call is created', async t => {
  const scope = await fixture(t), service = createWebImageService(scope)
  await assert.rejects(service.start(input()), /API Key/)
  assert.deepEqual(await service.list(), [])
})
test('saved credentials restore after service recreation and failed storage cannot report success', async t => {
  const scope = await fixture(t); let stored = null
  const credentialStore = { read: async () => stored, write: async key => { stored = key } }
  const first = createWebImageService(scope, { credentialStore })
  await first.configure(key)
  assert.equal(first.status().credentialSaved, true)
  const restarted = createWebImageService(scope, { credentialStore })
  await restarted.ready
  assert.equal(restarted.status().configured, true); assert.equal(restarted.status().credentialSaved, true)
  assert.ok(!JSON.stringify(restarted.status()).includes(key))
  const failed = createWebImageService(scope, { credentialStore: { read: async () => null, write: async () => { throw new Error('keychain unavailable') } } })
  await assert.rejects(failed.configure(key), /keychain/)
  assert.equal(failed.status().configured, false); assert.equal(failed.status().credentialSaved, false)
})
test('one API request, verified local pixels, original IDs reused across duplicate submissions', async t => {
  const scope = await fixture(t); let calls = 0, sent
  const service = createWebImageService(scope, { fetch: async (url, options) => { calls++; sent = { url, body: JSON.parse(options.body) }; return response() } })
  service.configure(key); const request = input()
  await Promise.all([service.start(request), service.start(request)])
  await service.wait(request.id)
  const job = await service.get(request.id)
  assert.equal(job.status, 'saved'); assert.equal(job.receipt.persistenceState, 'verified'); assert.equal(job.requestId, 'req-test')
  assert.equal(sent.body.model, 'gpt-image-2.5-sunburst'); assert.equal(sent.body.n, 1); assert.equal(sent.body.output_format, 'png')
  assert.equal(sent.url, 'https://api.openai.com/v1/images/generations')
  await service.start(request); await service.recover(request.id)
  assert.equal(calls, 1)
  assert.equal((await readCowartCanvasState(scope)).snapshot.store[job.receipt.shapeIds[0]].type, 'image')
  await assert.rejects(service.start({ ...request, prompt: 'changed' }), /另一条请求/)
  assert.ok(!JSON.stringify(job).includes(key)); assert.ok(!JSON.stringify(await service.list()).includes(key))
  assert.ok(!JSON.stringify(job).includes('outputPath'))
  // Upgrading placement must not change a pre-upgrade operation fingerprint.
  const legacy = createWebImageService(scope, { fetch: async () => response(), deliver: ({ webLayout, ...args }) => insertLocalCreativeImageBatch(args) })
  legacy.configure(key); const old = input(); await legacy.start(old); await legacy.wait(old.id)
  const path = join(scope.canvasDir, 'web-image-jobs', old.id + '.json')
  const record = JSON.parse(await readFile(path, 'utf8')); delete record.webLayout; await writeFile(path, JSON.stringify(record))
  const restored = createWebImageService(scope, { fetch: () => { throw new Error('must not regenerate') } })
  assert.equal((await restored.recover(old.id)).status, 'saved')
})
test('transport timeout stays unknown through restart and cannot regenerate by retrying its ID', async t => {
  const scope = await fixture(t); let calls = 0
  const service = createWebImageService(scope, { fetch: async () => { calls++; throw new Error('connection timeout') } })
  service.configure(key); const request = input(); await service.start(request); await service.wait(request.id)
  const restarted = createWebImageService(scope, { fetch: () => { throw new Error('must not call') } })
  await restarted.start(request)
  assert.equal((await restarted.get(request.id)).status, 'unknown'); assert.equal(calls, 1)
  await assert.rejects(restarted.recover(request.id), /不会重新调用 API/)
})
test('failed canvas delivery recovers saved bytes without another image API request', async t => {
  const scope = await fixture(t); let calls = 0
  const service = createWebImageService(scope, { fetch: async () => { calls++; return response() }, deliver: async () => { throw new Error('disk write failed') } })
  service.configure(key); const request = input(); await service.start(request); await service.wait(request.id)
  assert.equal((await service.get(request.id)).status, 'file_ready')
  const restarted = createWebImageService(scope, { fetch: () => { throw new Error('must not call') } })
  assert.equal((await restarted.recover(request.id)).status, 'saved'); assert.equal(calls, 1)
})
test('edit uses the bound original bytes and preserves the original shape and file', async t => {
  const scope = await fixture(t), service = createWebImageService(scope, { fetch: async () => response() })
  service.configure(key); const first = input(); await service.start(first); await service.wait(first.id)
  const original = await service.get(first.id), shapeId = original.receipt.shapeIds[0]
  const before = (await readCowartCanvasState(scope)).snapshot.store[shapeId]
  let editBody
  const editor = createWebImageService(scope, { fetch: async (url, options) => { assert.match(url, /\/edits$/); editBody = JSON.parse(options.body); return response() } })
  editor.configure(key); const request = { ...input(), mode: 'edit', sourceShapeId: shapeId }
  await editor.start(request); await editor.wait(request.id)
  assert.equal((await editor.get(request.id)).status, 'saved')
  assert.equal(editBody.size, '1024x1024'); assert.match(editBody.images[0].image_url, /^data:image\/png;base64,/)
  assert.deepEqual((await readCowartCanvasState(scope)).snapshot.store[shapeId], before)
})
test('source changed during generation is retained but cannot receive a falsely bound edit', async t => {
  const scope = await fixture(t), initial = createWebImageService(scope, { fetch: async () => response() })
  initial.configure(key); const first = input(); await initial.start(first); await initial.wait(first.id)
  const original = await initial.get(first.id), shapeId = original.receipt.shapeIds[0]
  let release, started
  const gate = new Promise(r => { release = r }), entered = new Promise(r => { started = r })
  const service = createWebImageService(scope, { fetch: async () => { started(); await gate; return response() } })
  service.configure(key); const request = { ...input(), mode: 'edit', sourceShapeId: shapeId }
  await service.start(request); await entered
  await writeFile(original.receipt.assetFiles[0], Buffer.from('tampered original'))
  release(); await service.wait(request.id)
  assert.equal((await service.get(request.id)).status, 'file_ready')
  await assert.rejects(service.recover(request.id))
})
test('restart recovers a decoded output after interruption before the image receipt was recorded', async t => {
  const scope = await fixture(t), service = createWebImageService(scope, { fetch: async () => response() })
  service.configure(key); const request = input(); await service.start(request); await service.wait(request.id)
  const path = join(scope.canvasDir, 'web-image-jobs', request.id + '.json')
  const recorded = JSON.parse(await readFile(path, 'utf8')), originalShapeIds = recorded.receipt.shapeIds
  recorded.status = 'generating'; recorded.owner = 'terminated-process'; delete recorded.image; delete recorded.receipt
  await writeFile(path, JSON.stringify(recorded))
  const restarted = createWebImageService(scope, { fetch: () => { throw new Error('must not regenerate') } })
  assert.equal((await restarted.get(request.id)).status, 'file_ready')
  assert.deepEqual((await restarted.recover(request.id)).receipt.shapeIds, originalShapeIds)
})
test('web API rejects foreign origins, DNS rebinding hosts, and non-JSON writes before storage access', async t => {
  const scope = await fixture(t), handlers = []
  webApiPlugin(scope).configureServer({ middlewares: { use(...args) { handlers.push(args) } } })
  const guard = handlers[0][0]
  for (const headers of [{ host: '127.0.0.1:43218', origin: 'https://attacker.test', 'content-type': 'application/json' }, { host: 'attacker.test', 'content-type': 'application/json' }, { host: '127.0.0.1:43218', 'content-type': 'text/plain' }]) {
    let body; const res = { setHeader() {}, end(value) { body = value } }
    guard({ url: '/api/canvas', method: 'PUT', headers }, res, () => assert.fail('must not reach storage'))
    assert.ok([403, 415].includes(res.statusCode)); assert.match(body, /error/)
  }
})

const results = []
try {
  for (const { name, run } of cases) {
    const cleanup = []
    try { await run({ after: fn => cleanup.push(fn) }); results.push(name) }
    finally { for (const fn of cleanup.reverse()) await fn() }
  }
  parentPort.postMessage({ ok: true, count: results.length, results })
} catch (error) { parentPort.postMessage({ ok: false, error: error.stack, results }) }

