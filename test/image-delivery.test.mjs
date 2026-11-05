import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
test('real storage: focus failure, deduplication, fingerprint conflict and post-commit recovery', async () => {
  const worker = new Worker(new URL('./fixtures/image-delivery-worker.mjs', import.meta.url));
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Delivery worker timeout')), 15000);
      worker.once('error', e => { clearTimeout(timer); reject(e); });
      worker.once('message', value => { clearTimeout(timer); resolve(value); });
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.count, 8);
  } finally { await worker.terminate(); }
});
