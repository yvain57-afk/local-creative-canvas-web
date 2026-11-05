import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'

test('web saves preserve existing pages and images while allowing acknowledged edits', async () => {
  const worker = new Worker(new URL('./fixtures/web-canvas-save-worker.mjs', import.meta.url))
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Canvas HTTP worker timed out')), 20000)
      worker.once('error', e => { clearTimeout(timer); reject(e) })
      worker.once('message', value => { clearTimeout(timer); resolve(value) })
    })
    assert.equal(result.ok, true, result.error)
  } finally { await worker.terminate() }
})
