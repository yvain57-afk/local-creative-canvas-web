import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'

// Match the repository's existing real-storage worker harness: the imported
// tldraw server runtime owns persistent timers, outside this service's lifecycle.
test('web images: real persistence, idempotency, failure recovery, source protection and HTTP guard', async () => {
  const worker = new Worker(new URL('./fixtures/web-image-service-worker.mjs', import.meta.url))
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Web image integration worker timed out')), 20000)
      worker.once('error', e => { clearTimeout(timer); reject(e) })
      worker.once('message', value => { clearTimeout(timer); resolve(value) })
    })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.count, 9)
    for (const name of result.results) console.log('PASS ' + name)
  } finally { await worker.terminate() }
})
