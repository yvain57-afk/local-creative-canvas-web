import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'

test('conversational images: quantity, context, real reference bytes, incremental delivery and interruption recovery', async () => {
  const worker = new Worker(new URL('./fixtures/creative-session-worker.mjs', import.meta.url))
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Creative session integration timed out')), 60000)
      worker.once('error', e => { clearTimeout(timer); reject(e) })
      worker.once('message', r => { clearTimeout(timer); resolve(r) })
    })
    assert.equal(result.ok, true, result.error)
    for (const name of result.results) console.log('PASS ' + name)
    assert.equal(result.results.length, 13)
  } finally { await worker.terminate() }
})
