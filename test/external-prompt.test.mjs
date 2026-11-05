import assert from 'node:assert/strict'
import test from 'node:test'
import { buildExternalPromptRequest, fillPromptVariables, promptVariables, canvasImageReferences } from '../src/prompts/externalPrompt.js'
import { readPromptDraft, savePromptDraft } from '../src/prompts/promptDraft.js'
import { isPromptSubmissionPending, runPromptSubmission, subscribePromptSubmission } from '../src/prompts/promptSubmission.js'

test('external prompts preserve literal text and only substitute named variables', () => {
  const source = '请用 {{主题}}，{{ 主题 }}；中文标题：____\n原样 $& 和 <script>。'
  assert.deepEqual(promptVariables(source), ['主题'])
  const filled = fillPromptVariables(source, { 主题: '$& 高尔夫' })
  assert.equal(filled, '请用 $& 高尔夫，$& 高尔夫；中文标题：____\n原样 $& 和 <script>。')
  assert.ok(buildExternalPromptRequest({ source: filled }).includes(JSON.stringify(filled)))
  assert.throws(() => fillPromptVariables(source), /请填写/)
  assert.throws(() => fillPromptVariables('{{constructor}}'), /请填写/)
  assert.throws(() => fillPromptVariables('{{__proto__}}'), /请填写/)
  assert.equal(fillPromptVariables('{{__proto__}}', JSON.parse('{"__proto__":"标题"}')), '标题')
})

test('submission lock survives panel subscriber replacement and clears on failure', async () => {
  let finish
  let count = 0
  const events = []
  const unsubscribe = subscribePromptSubmission(() => events.push(isPromptSubmissionPending()))
  const first = runPromptSubmission(async () => { count++; await new Promise((resolve) => { finish = resolve }) })
  assert.equal(isPromptSubmissionPending(), true)
  unsubscribe()
  const cleanup = subscribePromptSubmission(() => events.push(isPromptSubmissionPending()))
  assert.equal(await runPromptSubmission(async () => { count++ }), false)
  finish()
  assert.equal(await first, true)
  assert.equal(count, 1)
  assert.deepEqual(events, [true, false])
  await assert.rejects(runPromptSubmission(async () => { throw Error('failed') }), /failed/)
  assert.equal(isPromptSubmissionPending(), false)
  cleanup()
})

test('explicit settings and pinned image identity are included without leaking private paths', () => {
  const request = buildExternalPromptRequest({ source: '9:16 系列', count: '2', ratio: '1:1', referenceMode: 'selection',
    references: [{ shapeId: 'shape:watch', assetId: 'asset:watch', name: 'S70', path: '/private/secret' }] })
  assert.match(request, /数量：2 张/)
  assert.match(request, /比例：1:1/)
  assert.match(request, /shape:watch/)
  assert.doesNotMatch(request, /\/private\/secret/)
  assert.match(request, /新批次\/新版本/)
  assert.throws(() => buildExternalPromptRequest({ source: 'test', referenceMode: 'selection' }), /先选中/)
  assert.throws(() => buildExternalPromptRequest({ source: 'test', count: '13' }), /1–12/)
})

test('product mode uses explicit variant while text mode never inherits a product', () => {
  const productContext = { selection: { productMasterId: 's70', variantId: 'gray', productName: 'S70', variantName: '灰色', preserveFeatures: ['灰色表带'] } }
  const request = buildExternalPromptRequest({ source: '我的 {{主题}}', variables: { 主题: '海报' }, referenceMode: 'product', productContext })
  assert.match(request, /产品母版 ID：s70/)
  assert.match(request, /变体 ID：gray/)
  assert.match(request, /灰色表带/)
  assert.doesNotMatch(buildExternalPromptRequest({ source: 'test', productContext }), /s70/)
})

test('image references are collected only from selected image assets', () => {
  const editor = { getSelectedShapes: () => [{ id: 'shape:1', type: 'image', props: { assetId: 'asset:1' } }, { id: 'shape:2', type: 'text' }], getAsset: () => ({ props: { name: '表.png' } }) }
  assert.deepEqual(canvasImageReferences(editor), [{ shapeId: 'shape:1', assetId: 'asset:1', name: '表.png' }])
})

test('drafts survive reopen in their own scope and storage failure is nonfatal', () => {
  const map = new Map()
  const storage = { getItem: (key) => map.get(key), setItem: (key, value) => map.set(key, value) }
  assert.equal(savePromptDraft(storage, '/project/a', { source: '稿件', count: '2', ratio: '9:16' }), true)
  assert.equal(readPromptDraft(storage, '/project/a').source, '稿件')
  assert.equal(readPromptDraft(storage, '/project/b'), null)
  const blocked = { getItem() { throw Error('blocked') }, setItem() { throw Error('quota') } }
  assert.equal(readPromptDraft(blocked, 'a'), null)
  assert.equal(savePromptDraft(blocked, 'a', {}), false)
})
