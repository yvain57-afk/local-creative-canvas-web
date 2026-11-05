import { randomUUID, createHash } from 'node:crypto';
import { rm, mkdir, readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { inspectImageFile } from './image-artifacts.mjs';
import { recordsPageBounds, pageIdForRecord } from './canvas-geometry.mjs';
import { readCowartCanvasState, readCowartPageAsset, readCowartContentRevision, withCowartCanvasTransaction, writeCowartFocusRequest, resolveCanvasDir } from './canvas-storage.mjs';
import { readDesignWorkflow, updateDesignRun } from './design-workflow.mjs';

async function deliveryAuthorization(args, snapshot, count) {
  if (args.intent === 'edit_image') {
    const { assertEditSource } = await import('./edit-source.mjs');
    await assertEditSource(args, args.source, snapshot);
  }
  if (!args.taskId) return; // Read-only-compatible legacy insertions remain supported.
  const run = (await readDesignWorkflow(args)).runs.find(r => r.id === args.taskId);
  if (!run || run.mode !== 'produce' || !['prepared', 'submitted', 'running'].includes(run.status)) throw new Error('交付需要本次仍有效的生产任务。');
  const requested = run.graph.nodes.find(n => n.type === 'generate').data;
  if (count !== requested.count) throw new Error('交付数量与任务不匹配。');
  if (run.request && (run.request.intent !== args.intent || JSON.stringify(run.request.source || null) !== JSON.stringify(args.source || null))) throw new Error('交付意图或源版本与固定任务不匹配。');
  if (args.pageId && run.request?.pageId && args.pageId !== run.request.pageId) throw new Error('交付页面与任务不匹配。');
}

async function readJournal(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error('Delivery journal is not a safe regular file.');
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function writeJournal(path, value) {
  await mkdir(join(path, '..'), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temp, JSON.stringify(value), { flag: 'wx' }); await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
}
async function cleanUnreferenced(args, snapshot, files) {
  const referenced = new Set(Object.values(snapshot?.store || {}).filter(r => r.typeName === 'asset').map(r => r.props?.src));
  for (const file of files) {
    const child = relative(resolveCanvasDir(args), file.path);
    if (isAbsolute(child) || child.startsWith('..') || !child || referenced.has(file.assetUrl)) continue;
    await rm(file.path, { force: true });
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])]));
  return value;
}
function operationFingerprint(args, images) {
  const { operationId, projectDir, canvasDir, cowartUrl, dryRun, originSessionId, imagePath, images: ignored, ...parameters } = args;
  const items = args.images?.map(({ imagePath, ...item }) => item);
  return createHash('sha256').update(JSON.stringify(canonical({ parameters, items, outputs: images.map(({ sha256, width, height }) => ({ sha256, width, height })) }))).digest('hex');
}
function operationShapes(snapshot, operationId) {
  return Object.values(snapshot?.store || {}).filter(r => r.typeName === 'shape' && r.meta?.localCreative?.delivery?.operationId === operationId).sort((a, b) => a.meta.localCreative.delivery.outputIndex - b.meta.localCreative.delivery.outputIndex);
}
async function verifyRecords(args, snapshot, shapes, fingerprint) {
  if (!shapes.length) return null;
  const meta = shapes[0].meta.localCreative.delivery;
  if (fingerprint && shapes.some(s => s.meta.localCreative.delivery.fingerprint !== fingerprint)) throw new Error('Operation fingerprint conflict / 操作指纹冲突；已有结果未改动。');
  if (shapes.length !== meta.outputCount || shapes.some((s, i) => s.meta.localCreative.delivery.outputIndex !== i)) throw new Error('Delivery incomplete; result pending verification.');
  const pageId = pageIdForRecord(snapshot.store, shapes[0].id), artifacts = [];
  for (const shape of shapes) {
    if (pageIdForRecord(snapshot.store, shape.id) !== pageId) throw new Error('Delivery page conflict.');
    const asset = snapshot.store[shape.props?.assetId];
    if (asset?.type !== 'image' || asset.meta?.localCreative?.delivery?.operationId !== meta.operationId) throw new Error('Delivery asset changed; rebind explicitly.');
    if (asset.meta.localCreative.delivery.fingerprint !== shape.meta.localCreative.delivery.fingerprint || asset.meta.localCreative.delivery.contentSha256 !== shape.meta.localCreative.delivery.contentSha256) throw new Error('Delivery asset identity changed; result pending verification.');
    const file = await readCowartPageAsset(args, { assetUrl: asset.props.src });
    const inspected = await inspectImageFile(file.assetPath);
    if (inspected.sha256 !== shape.meta.localCreative.delivery.contentSha256) throw new Error('Saved image hash changed; result pending verification.');
    artifacts.push(inspected);
  }
  const revision = await readCowartContentRevision(args);
  const assetBindings = shapes.map(s => ({ shapeId: s.id, assetId: s.props.assetId, assetUrl: snapshot.store[s.props.assetId].props.src, contentSha256: s.meta.localCreative.delivery.contentSha256 }));
  return { operationId: meta.operationId, taskId: meta.taskId, fingerprint: meta.fingerprint, assetBindings, batchId: shapes[0].meta.localCreative.batchId, batchTitle: shapes[0].meta.localCreative.batchTitle, pageId, shapeId: shapes[0].id, assetId: shapes[0].props.assetId, index: shapes[0].index, assetFile: artifacts[0].path, imageSize: { width: artifacts[0].width, height: artifacts[0].height }, shapeIds: shapes.map(s => s.id), assetIds: shapes.map(s => s.props.assetId), assetFiles: artifacts.map(a => a.path), images: artifacts, pageBounds: recordsPageBounds(snapshot.store, shapes.map(s => s.id)), revision: revision.revision, persistenceState: 'verified', presentationState: 'pending', warnings: [] };
}

export async function queueDeliveryFocus(args, receipt, writeFocus = writeCowartFocusRequest) {
  const request = { version: 1, requestId: `focus-${randomUUID()}`, operationId: receipt.operationId, taskId: receipt.taskId, assetBindings: receipt.assetBindings, batchId: receipt.batchId || null, batchTitle: receipt.batchTitle || null, originSessionId: args.originSessionId || null, targetRevision: receipt.revision, pageId: receipt.pageId, shapeIds: receipt.shapeIds, bounds: receipt.pageBounds, createdAt: new Date().toISOString() };
  try {
    await writeFocus(args, request);
    return { ...receipt, focusRequest: request, focusWarning: null };
  } catch (error) {
    // Display has its own transaction. Its failure cannot rewind an image commit.
    try { await withCowartCanvasTransaction(args, tx => tx.readCanvasState()); } catch { /* Keep the explicit presentation warning. */ }
    const warning = `Images saved; automatic focus / 定位待恢复: ${error.message}`;
    return { ...receipt, presentationState: 'focus_failed', focusRequest: null, focusWarning: warning, warnings: [...receipt.warnings, warning] };
  }
}

export async function runImageDelivery(args, mutate, dependencies = {}) {
  const operationId = args.operationId || `operation-${randomUUID()}`;
  if (!/^[a-zA-Z0-9:_-]{1,160}$/.test(operationId)) throw new Error('Invalid operationId.');
  const inputs = args.images || [{ imagePath: args.imagePath }];
  let artifacts;
  try { artifacts = await Promise.all(inputs.map(i => inspectImageFile(i.imagePath))); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // A temporary input may disappear after a successful commit. Recover only
    // the same verified operation and semantic request, never a new generation.
    artifacts = await withCowartCanvasTransaction(args, async tx => {
      const state = await tx.readCanvasState({ hydrateAssets: false });
      const receipt = await verifyRecords(args, state.snapshot, operationShapes(state.snapshot, operationId));
      if (!receipt || receipt.images.length !== inputs.length || receipt.fingerprint !== operationFingerprint(args, receipt.images)) throw error;
      for (const [index,input] of inputs.entries()) {
        try { const available = await inspectImageFile(input.imagePath); if (available.sha256 !== receipt.images[index].sha256) throw new Error('Operation fingerprint conflict / 操作指纹冲突。'); }
        catch (inputError) { if (inputError.code !== 'ENOENT') throw inputError; }
      }
      return receipt.images;
    });
  }
  if (artifacts.some(a => a.decodeState !== 'verified')) throw new Error('unsupported: delivery requires a verified PNG/JPEG decode; convert WebP explicitly first.');
  const fingerprint = operationFingerprint(args, artifacts), copiedFiles = [];
  const journalPath = join(resolveCanvasDir(args), 'delivery-journal', `${createHash('sha256').update(operationId).digest('hex')}.json`);
  const context = {
    operationId, fingerprint, artifacts, copiedFiles, snapshot: null,
    async registerFile(file) {
      copiedFiles.push(file);
      await writeJournal(journalPath, { version: 1, operationId, fingerprint, state: 'inserting', files: copiedFiles });
    },
    stamp(record, outputIndex) {
      record.meta = { ...record.meta, localCreative: { ...record.meta?.localCreative, delivery: { operationId, fingerprint, taskId: args.taskId || operationId, outputIndex, outputCount: artifacts.length, contentSha256: artifacts[outputIndex].sha256, intent: context.intent || args.intent || 'create_image', ...(args.source ? { source: args.source } : {}) }, adoption: 'unreviewed' } };
    },
  };
  const transact = dependencies.withCanvasTransaction || withCowartCanvasTransaction;
  let result, recovered = false, reused = false;
  try {
    result = await transact(args, async tx => {
      const state = dependencies.readCanvasState ? await dependencies.readCanvasState(args, { hydrateAssets: false }) : await tx.readCanvasState({ hydrateAssets: false });
      const existing = operationShapes(state.snapshot, operationId);
      if (existing.length) {
        reused = true;
        return verifyRecords(args, state.snapshot, existing, fingerprint);
      }
      await deliveryAuthorization(args, state.snapshot, artifacts.length);
      if (!args.dryRun) {
        const journal = await readJournal(journalPath);
        if (journal && journal.fingerprint !== fingerprint) throw new Error('Operation fingerprint conflict / 操作指纹冲突。');
        if (journal?.state === 'verified') throw new Error('Previously saved delivery records changed or were removed; create an explicitly new operation.');
        if (journal) await cleanUnreferenced(args, state.snapshot, journal.files || []);
        await writeJournal(journalPath, { version: 1, operationId, fingerprint, state: 'inserting', files: [] });
      }
      return mutate(tx, context);
    });
  } catch (error) {
    if (/fingerprint conflict|指纹冲突/.test(error.message)) throw error;
    try {
      result = await withCowartCanvasTransaction(args, async tx => {
        const state = await tx.readCanvasState({ hydrateAssets: false });
        const existing = operationShapes(state.snapshot, operationId);
        if (!existing.length) { await cleanUnreferenced(args, state.snapshot, copiedFiles); throw error; }
        return verifyRecords(args, state.snapshot, existing, fingerprint);
      });
      recovered = true;
    } catch (recoveryError) {
      if (recoveryError === error || /fingerprint conflict|指纹冲突/.test(recoveryError.message)) throw error;
      return { operationId, fingerprint, persistenceState: 'result_pending', presentationState: 'pending', shapeIds: [], assetIds: [], assetFiles: copiedFiles.map(f => f.path), warnings: [error.message, recoveryError.message] };
    }
  }
  if (args.dryRun) return { ...result, operationId, fingerprint, persistenceState: 'not_inserted', presentationState: 'pending', warnings: [] };
  let verified;
  try {
  const state = dependencies.readCanvasState && dependencies.saveCanvasSnapshot
    ? { snapshot: context.snapshot }
    : await readCowartCanvasState(args, { hydrateAssets: false });
  verified = await verifyRecords(args, state.snapshot, operationShapes(state.snapshot, operationId), fingerprint);
  if (!verified) throw new Error('Result was not found after save. Retry the same operationId, not generation.');
  } catch (error) {
    return { operationId, fingerprint, persistenceState: 'result_pending', presentationState: 'pending', shapeIds: [], assetIds: [], assetFiles: copiedFiles.map(f => f.path), warnings: [error.message] };
  }
  const receipt = { ...result, ...verified, bounds: result.bounds || verified.pageBounds, reused, recovered, dryRun: false };
  if (args.taskId) {
    try {
      const run = (await readDesignWorkflow(args)).runs.find(r => r.id === args.taskId);
      if (run?.request) await updateDesignRun(args, args.taskId, { status: 'complete', shapeIds: verified.shapeIds });
    } catch (error) {
      receipt.warnings.push(`Saved delivery; task completion pending: ${error.message}`);
      try { const { recordSavedDesignRunFailure } = await import('./design-workflow.mjs'); await recordSavedDesignRunFailure(args, args.taskId, verified.shapeIds, error.message); }
      catch (recoveryError) { receipt.warnings.push(`Task state recovery pending: ${recoveryError.message}`); }
    }
  }
  try {
    const existingJournal = await readJournal(journalPath);
    receipt.committedRevision = existingJournal?.state === 'verified' ? existingJournal.revision : verified.revision;
    if (existingJournal?.state !== 'verified') await writeJournal(journalPath, { version: 1, operationId, fingerprint, state: 'verified', files: verified.assetFiles, requiredRecordIds: [...verified.assetIds, ...verified.shapeIds], revision: verified.revision });
  }
  catch(error) { receipt.warnings.push(`Recovery journal pending: ${error.message}`); }
  if (reused) return receipt;
  return queueDeliveryFocus(args, receipt, dependencies.writeFocusRequest);
}

export async function requestDeliveryFocus(args) {
  const state = await readCowartCanvasState(args, { hydrateAssets: false });
  const receipt = await verifyRecords(args, state.snapshot, operationShapes(state.snapshot, args.operationId));
  if (!receipt) throw new Error('No verified delivery exists for this operationId.');
  return queueDeliveryFocus(args, receipt);
}

export async function inspectSavedTaskDelivery(args, snapshot, taskId) {
  const shapes = Object.values(snapshot?.store || {}).filter(s => s.typeName === 'shape' && s.meta?.localCreative?.delivery?.taskId === taskId);
  const operations = [...new Set(shapes.map(s => s.meta.localCreative.delivery.operationId))];
  if (operations.length !== 1) return null;
  return verifyRecords(args, snapshot, operationShapes(snapshot, operations[0]));
}
