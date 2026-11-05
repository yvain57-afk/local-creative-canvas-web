import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';
const tests = []; const test = (name, run) => tests.push({name, run});
import { insertLocalCreativeImageBatch } from '../../mcp/lib/image-batch.mjs';
import { readCowartCanvasState, saveCowartCanvasSnapshot, withCowartCanvasTransaction, acknowledgeCowartPresentation } from '../../mcp/lib/canvas-storage.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=', 'base64');
const snapshot = () => ({ schema: { schemaVersion: 2, sequences: {} }, store: { 'page:page': { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} } } });
async function fixture(t) {
  const projectDir = await mkdtemp(join(tmpdir(), 'creative-delivery-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const imagePath = join(projectDir, 'source.png');
  await writeFile(imagePath, png);
  await saveCowartCanvasSnapshot({ projectDir }, snapshot());
  return { projectDir, images: [{ imagePath }], operationId: 'delivery-stable' };
}

test('real focus storage failure preserves committed images and returns a presentation warning', async t => {
  const args = await fixture(t);
  await mkdir(join(args.projectDir, 'canvas', 'local-creative-focus.json'));
  const result = await insertLocalCreativeImageBatch(args);
  assert.equal(result.persistenceState, 'verified');
  assert.equal(result.presentationState, 'focus_failed');
  assert.match(result.focusWarning, /focus|定位/i);
  const state = await readCowartCanvasState(args);
  assert.ok(state.snapshot.store[result.shapeIds[0]]);
  await stat(result.assetFiles[0]);
  const retry = await insertLocalCreativeImageBatch(args);
  assert.deepEqual(retry.shapeIds, result.shapeIds);
});

test('three retries of an operation reuse its ordered outputs; different tasks can reuse the bitmap', async t => {
  const args = await fixture(t);
  args.images.push(args.images[0]);
  const first = await insertLocalCreativeImageBatch(args);
  for (let i = 0; i < 3; i++) {
    const next = await insertLocalCreativeImageBatch(args);
    assert.deepEqual(next.shapeIds, first.shapeIds);
    assert.deepEqual(next.assetIds, first.assetIds);
    assert.equal(next.reused, true);
  }
  assert.equal((await readdir(join(args.projectDir, 'canvas', 'pages', 'page', 'assets'))).length, 2);
  const another = await insertLocalCreativeImageBatch({ ...args, operationId: 'another-task' });
  assert.notDeepEqual(another.shapeIds, first.shapeIds);
});

test('an operation reused with a changed fingerprint rejects without changing the original', async t => {
  const args = await fixture(t);
  const first = await insertLocalCreativeImageBatch(args);
  await assert.rejects(insertLocalCreativeImageBatch({ ...args, prompt: 'changed' }), /conflict|冲突/i);
  const state = await readCowartCanvasState(args);
  assert.ok(state.snapshot.store[first.shapeIds[0]]);
});

test('a committed operation recovers after temporary input removal but rejects changed semantics', async t => {
  const args = await fixture(t), first = await insertLocalCreativeImageBatch(args);
  await rm(args.images[0].imagePath);
  const retry = await insertLocalCreativeImageBatch(args);
  assert.deepEqual(retry.shapeIds, first.shapeIds);
  assert.equal(retry.committedRevision, first.committedRevision);
  await assert.rejects(insertLocalCreativeImageBatch({ ...args, prompt: 'changed after input expired' }));
});

test('the server rejects a stale presentation after saved file bytes are changed', async t => {
  const args = await fixture(t), first = await insertLocalCreativeImageBatch(args);
  const ack = { ...first.focusRequest, sessionId: 'native-qa' };
  assert.equal((await acknowledgeCowartPresentation(args, ack)).ok, true);
  await writeFile(first.assetFiles[0], Buffer.from('not a PNG'));
  await assert.rejects(acknowledgeCowartPresentation(args, ack));
});

test('an error after snapshot write never removes files now referenced by that snapshot', async t => {
  const args = await fixture(t);
  const result = await insertLocalCreativeImageBatch(args, {
    saveCanvasSnapshot: async (input, snap) => {
      await saveCowartCanvasSnapshot(input, snap);
      throw new Error('simulated interruption after snapshot commit');
    },
  });
  assert.equal(result.persistenceState, 'verified');
  const state = await withCowartCanvasTransaction(args, tx => tx.readCanvasState());
  assert.ok(state.snapshot.store[result.assetIds[0]]);
  await stat(result.assetFiles[0]);
});

test('a real partial copy failure cleans only unreferenced attempt files and recovers without duplication',async t=>{
  const args=await fixture(t),original=await insertLocalCreativeImageBatch(args),second=join(args.projectDir,'second.png');await writeFile(second,png);
  let reads=0;
  const failed={...args,operationId:'partial-copy',images:[args.images[0],{imagePath:second}]};
  await assert.rejects(insertLocalCreativeImageBatch(failed,{readCanvasState:async(input,options)=>{const state=await readCowartCanvasState(input,options);if(++reads===2)await rm(second);return state}}));
  await stat(original.assetFiles[0]);assert.equal((await readdir(join(args.projectDir,'canvas/pages/page/assets'))).length,1);
  await writeFile(second,png);const recovered=await insertLocalCreativeImageBatch(failed);assert.equal(recovered.persistenceState,'verified');assert.equal(recovered.shapeIds.length,2);assert.equal((await readdir(join(args.projectDir,'canvas/pages/page/assets'))).length,3);
});

test('corrupt journal blocks an uncertain attempt without cleaning unrelated referenced assets',async t=>{
  const args=await fixture(t),original=await insertLocalCreativeImageBatch(args),operationId='corrupt-journal';
  const path=join(args.projectDir,'canvas/delivery-journal',createHash('sha256').update(operationId).digest('hex')+'.json');await writeFile(path,'{corrupt');
  await assert.rejects(insertLocalCreativeImageBatch({...args,operationId}));await stat(original.assetFiles[0]);
  assert.equal((await readCowartCanvasState(args)).snapshot.store[original.shapeIds[0]].props.assetId,original.assetIds[0]);
});

const cleanups = []; try { for (const {name, run} of tests) { await run({ after: fn => cleanups.push(fn) }); } for(const fn of cleanups) await fn(); parentPort.postMessage({ok:true, count:tests.length}); } catch(error) { for(const fn of cleanups) await fn(); parentPort.postMessage({ok:false, error:error.stack}); }
