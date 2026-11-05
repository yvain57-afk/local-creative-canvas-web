import { randomUUID, createHash } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { resolveCanvasDir, withCowartCanvasTransaction, readCowartCanvasState, readCowartPresentationState } from './canvas-storage.mjs';
import { compileDesignRequest, createWorkflow, parseWorkflow, validateWorkflow, runPatchSchema } from '../../src/workflows/workflow.js';
import { assertEditSource } from './edit-source.mjs';
import { inspectImageFile } from './image-artifacts.mjs';
import { readCowartPageAsset } from './canvas-storage.mjs';

const FILE = 'design-workflow.v1.json';
const MAX_BYTES = 8 * 1024 * 1024;
const ACTIVE = new Set(['prepared', 'submitted', 'running']);
export const createRunSchema = z.object({ mode: z.enum(['plan', 'produce']), expectedRevision: z.number().int().nonnegative(), parentRunId: z.string().max(100).optional(), conceptId: z.string().max(100).optional() });
export const directRunSchema = z.object({
  mode: z.enum(['plan', 'produce']), entry: z.enum(['chat', 'external_prompt', 'annotation']).default('chat'),
  intent: z.enum(['create_image', 'edit_image', 'editable_layout']).default('create_image'),
  prompt: z.string().trim().min(1).max(50000), pageId: z.string().min(1), originSessionId: z.string().optional(),
  source: z.object({ sourceShapeId: z.string(), sourceAssetId: z.string(), parentVersionId: z.string(), baselineVersionId: z.string().optional(), contentSha256: z.string().regex(/^[a-f0-9]{64}$/), originalWidth: z.number().int().positive(), originalHeight: z.number().int().positive() }).optional(),
  output: z.object({ count: z.number().int().min(1).max(12), ratio: z.enum(['9:16', '1:1', '16:9', '4:5', '3:2', '3:4']), format: z.enum(['bitmap', 'editable']).default('bitmap'), targetWidth: z.number().int().positive().max(16384).optional(), targetHeight: z.number().int().positive().max(16384).optional() }),
  authorization: z.object({ channel: z.literal('native_codex'), basis: z.enum(['explicit_user_request', 'selected_concept']), maxGeneratedImages: z.number().int().min(1).max(12), allowAdditionalPaidRetry: z.literal(false) }).optional(),
});

export async function createDirectCreativeRun(args, input) {
  const request = directRunSchema.parse(input);
  if (request.mode === 'plan' && request.authorization) throw new Error('策划不能携带生产授权。');
  if (request.mode === 'produce' && (!request.authorization || request.output.count > request.authorization.maxGeneratedImages)) throw new Error('缺少匹配数量的原生生产授权；不能切换 API 或额外生图。');
  if (Boolean(request.output.targetWidth) !== Boolean(request.output.targetHeight)) throw new Error('目标宽高需同时指定。');
  return withCowartCanvasTransaction(args, async tx => {
    await recoverSavedDirectRuns(args, tx);
    const state = await readState(args);
    if (state.runs.some(r => ACTIVE.has(r.status))) throw new Error('已有未结束任务，请继续该任务或结束其记录。');
    const canvas = await tx.readCanvasState({ hydrateAssets: false });
    if (canvas.snapshot?.store?.[request.pageId]?.typeName !== 'page') throw new Error('目标页面已删除。');
    if (request.intent === 'edit_image') await assertEditSource(args, request.source, canvas.snapshot);
    const graph = createWorkflow();
    graph.nodes.find(n => n.type === 'brief').data.goal = request.prompt;
    graph.nodes.find(n => n.type === 'generate').data = { ...request.output };
    graph.nodes.find(n => n.type === 'output').data.format = request.output.format;
    if (request.source) graph.nodes.find(n => n.type === 'source').data.references = [{ shapeId: request.source.sourceShapeId, assetId: request.source.sourceAssetId, name: '固定干净原图' }];
    const run = { id: `run-${randomUUID()}`, mode: request.mode, status: 'prepared', request, generationState: 'not_started', persistenceState: 'not_inserted', presentationState: 'pending', adoptionState: 'unreviewed', graph: parseWorkflow(graph), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), existingShapeIds: Object.values(canvas.snapshot.store).filter(r => r.typeName === 'shape').map(r => r.id) };
    run.prompt = compileDesignRequest(run, resolveCanvasDir(args));
    await writeState(args, { ...state, runs: [...state.runs, run] });
    return run;
  });
}
function semanticKey(graph) {
  return createHash('sha256').update(JSON.stringify({ nodes: graph.nodes.map(({ x, y, ...n }) => n).sort((a, b) => a.id.localeCompare(b.id)), edges: graph.edges.toSorted((a, b) => `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`)) })).digest('hex');
}
async function readState(args) {
  const path = join(resolveCanvasDir(args), FILE);
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_BYTES) throw new Error('工作流文件类型或大小异常，已停止读取；原文件保留。');
    const state = JSON.parse(await readFile(path, 'utf8'));
    if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.runs)) throw new Error('工作流文件格式不兼容，原文件保留。');
    state.graph = parseWorkflow(state.graph);
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, revision: 0, graph: createWorkflow(), runs: [] };
    throw error;
  }
}
async function writeState(args, state) {
  const path = join(resolveCanvasDir(args), FILE);
  const data = JSON.stringify(state, null, 2);
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('工作流记录已达到 8 MB，请先导出备份；没有删除历史。');
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
  return state;
}
function assertRevision(state, expected) {
  if (state.revision !== expected) throw new Error('工作流已在另一个窗口修改。请先导出当前草稿，再重新载入，避免覆盖。');
}
export async function readDesignWorkflow(args = {}) {
  const state = await readState(args), presentation = await readCowartPresentationState(args);
  const canvas = presentation.records.length ? await readCowartCanvasState(args, { hydrateAssets: false }) : null;
  const visible = new Set(presentation.records.filter(r => r.assetBindings?.length && r.assetBindings.every(b => canvas?.snapshot?.store?.[b.shapeId]?.props?.assetId === b.assetId && canvas.snapshot.store[b.assetId]?.props?.src === b.assetUrl && canvas.snapshot.store[b.assetId]?.meta?.localCreative?.delivery?.contentSha256 === b.contentSha256)).flatMap(r => r.shapeIds || []));
  return { ...state, runs: state.runs.map(run => run.shapeIds?.length && run.shapeIds.every(id => visible.has(id)) ? {...run,presentationState:'displayed'} : run), canvasDir: resolveCanvasDir(args) };
}

// Only a complete, decoded, hash-verified local delivery can release an active
// direct run after a task-state write failed. No external timeout is cancelled.
async function recoverSavedDirectRuns(args, tx) {
  const state = await readState(args);
  const active = state.runs.filter(r => r.request && r.mode === 'produce' && ACTIVE.has(r.status));
  if (!active.length) return;
  const canvas = await tx.readCanvasState({ hydrateAssets: false });
  const { inspectSavedTaskDelivery } = await import('./image-delivery.mjs');
  for (const run of active) {
    const receipt = await inspectSavedTaskDelivery(args, canvas.snapshot, run.id);
    if (!receipt || receipt.shapeIds.length !== run.request.output.count) continue;
    try { await updateDesignRun(args, run.id, { status: 'complete', shapeIds: receipt.shapeIds }); }
    catch (error) { await recordSavedDesignRunFailure(args, run.id, receipt.shapeIds, error.message); }
  }
}

export async function recordSavedDesignRunFailure(args, runId, shapeIds, message) {
  return withCowartCanvasTransaction(args, async tx => {
    const state = await readState(args), index = state.runs.findIndex(r => r.id === runId);
    if (index < 0 || !ACTIVE.has(state.runs[index].status)) return;
    const canvas = await tx.readCanvasState({ hydrateAssets: false });
    const { inspectSavedTaskDelivery } = await import('./image-delivery.mjs');
    const receipt = await inspectSavedTaskDelivery(args, canvas.snapshot, runId);
    if (!receipt || JSON.stringify(receipt.shapeIds) !== JSON.stringify(shapeIds)) throw new Error('Saved task recovery requires verified delivery.');
    state.runs[index] = { ...state.runs[index], status: 'failed', generationState: 'file_ready', persistenceState: 'verified', presentationState: 'pending', shapeIds, message: `结果已保存，但未达到任务验收：${message}。只需处理已有结果，不自动重新生图。`, updatedAt: new Date().toISOString() };
    await writeState(args, state);
    return state.runs[index];
  });
}
export async function saveDesignWorkflow(args, graph, expectedRevision) {
  const parsed = parseWorkflow(graph);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('缺少有效的工作流版本。');
  return withCowartCanvasTransaction(args, async () => {
    const state = await readState(args);
    assertRevision(state, expectedRevision);
    return writeState(args, { ...state, graph: parsed, revision: state.revision + 1 });
  });
}
export async function createDesignRun(args, input) {
  const params = createRunSchema.parse(input);
  return withCowartCanvasTransaction(args, async () => {
    const state = await readState(args);
    assertRevision(state, params.expectedRevision);
    if (state.runs.some(r => ACTIVE.has(r.status))) throw new Error('已有未结束的任务。请继续该任务，或确认不再执行后将它标记为失败，再创建新任务。');
    validateWorkflow(state.graph);
    const refs = state.graph.nodes.filter(n => n.type === 'source').flatMap(n => n.data.references);
    const canvas = refs.length || params.mode === 'produce' ? await readCowartCanvasState(args) : null;
    if (refs.length) {
      for (const ref of refs) {
        const shape = canvas.snapshot?.store?.[ref.shapeId];
        if (shape?.type !== 'image' || shape.props.assetId !== ref.assetId) throw new Error('参考图片已变化或删除，请重新引用。');
      }
    }
    let concept;
    if (params.mode === 'produce') {
      const parent = state.runs.find(r => r.id === params.parentRunId && r.mode === 'plan' && r.status === 'awaiting_approval');
      if (!parent || semanticKey(parent.graph) !== semanticKey(state.graph)) throw new Error('需求或连接已变化，请重新策划后选择方案。');
      concept = parent.concepts?.find(c => c.id === params.conceptId);
      if (!concept) throw new Error('请选择已返回的设计方案。');
    }
    const run = { id: `run-${randomUUID()}`, mode: params.mode, status: 'prepared', graph: state.graph, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...(concept ? { concept, parentRunId: params.parentRunId } : {}) };
    if (params.mode === 'produce') run.existingShapeIds = Object.values(canvas?.snapshot?.store || {}).filter(r => r.typeName === 'shape').map(r => r.id);
    run.prompt = compileDesignRequest(run, resolveCanvasDir(args));
    await writeState(args, { ...state, runs: [...state.runs, run] });
    return run;
  });
}
export async function updateDesignRun(args, runId, input) {
  const patch = runPatchSchema.parse(input);
  return withCowartCanvasTransaction(args, async () => {
    const state = await readState(args);
    const index = state.runs.findIndex(r => r.id === runId);
    if (index < 0) throw new Error('找不到该运行记录。');
    const run = state.runs[index];
    if (patch.handoffState === 'not_sent' && (run.status !== 'prepared' || !['not_started',undefined].includes(run.generationState))) return run;
    if (run.request && run.status === 'complete' && patch.status === 'complete' && JSON.stringify(run.shapeIds) === JSON.stringify(patch.shapeIds)) return run;
    if (patch.status === 'submitted' && run.status !== 'prepared') return run; // Late bridge ACK cannot rewind agent progress.
    if (!ACTIVE.has(run.status)) throw new Error('该任务已结束，不接受迟到或重复的状态变更。');
    if (patch.activeNodeId && !run.graph.nodes.some(n => n.id === patch.activeNodeId)) throw new Error('进度引用了不存在的节点。');
    if (patch.concepts && patch.status !== 'awaiting_approval') throw new Error('方案只能随策划完成回执提交。');
    if (patch.shapeIds && patch.status !== 'complete') throw new Error('交付结果只能随完成回执提交。');
    if (patch.status === 'awaiting_approval') {
      if (run.mode !== 'plan' || !patch.concepts?.length) throw new Error('策划完成必须提供设计方案。');
      const expected = run.graph.nodes.find(n => n.type === 'director').data.directions;
      if (patch.concepts.length !== expected || new Set(patch.concepts.map(c => c.id)).size !== expected) throw new Error(`请返回 ${expected} 个不同 ID 的方案。`);
    }
    if (patch.status === 'complete') {
      if (run.mode !== 'produce' || !patch.shapeIds?.length) throw new Error('生产完成必须提供实际交付的 shapeIds。');
      const generation = run.graph.nodes.find(n => n.type === 'generate').data;
      if (new Set(patch.shapeIds).size !== patch.shapeIds.length || patch.shapeIds.length !== generation.count) throw new Error(`应交付 ${generation.count} 个不同作品。`);
      const canvas = await readCowartCanvasState(args);
      for (const shapeId of patch.shapeIds) {
        if (run.existingShapeIds?.includes(shapeId)) throw new Error('请交付新版本，不能将运行前已有作品作为本次新结果。');
        const shape = canvas.snapshot?.store?.[shapeId];
        const format = run.graph.nodes.find(n => n.type === 'output').data.format;
        if (!shape || shape.typeName !== 'shape') throw new Error('结果尚未写入画布，不能标记完成。');
        if (format === 'bitmap' && shape.type !== 'image') throw new Error('图片交付需要真实图片对象。');
        if (shape.type === 'image') {
          const asset = canvas.snapshot.store[shape.props.assetId];
          if (!asset) throw new Error('交付图片资源缺失。');
          const file = await readCowartPageAsset(args, { assetUrl: asset.props.src });
          const inspected = await inspectImageFile(file.assetPath);
          if (asset.props.w !== inspected.width || asset.props.h !== inspected.height) throw new Error('交付图片尺寸与记录不符。');
          if (generation.targetWidth && (inspected.width !== generation.targetWidth || inspected.height !== generation.targetHeight)) throw new Error('实际原生像素未达到任务目标；不能通过拉伸显示尺寸冒充完成。');
          if (!generation.targetWidth) { const [w,h]=generation.ratio.split(':').map(Number); if (Math.abs(inspected.width / inspected.height - w / h) / (w / h) > 0.015) throw new Error('实际图片比例与任务不符，请明确重排/裁切/扩图，不可静默拉伸。'); }
          if (run.request && shape.meta?.localCreative?.delivery?.taskId !== run.id) throw new Error('作品不属于本次直接任务。');
        }
        if (format === 'editable' && !(shape.type === 'embed' && shape.meta?.cowartHtmlDraft === true)) throw new Error('可编辑交付需要 HTML 版式对象，不能用完整位图代替。');
      }
    }
    if (patch.status === 'failed' && !patch.message?.trim()) throw new Error('请填写失败原因。');
    state.runs[index] = { ...run, ...patch, ...(run.request ? { generationState: patch.status === 'complete' ? 'file_ready' : patch.status === 'failed' ? 'failed' : patch.status === 'running' ? 'executing' : run.generationState } : {}), ...(patch.status === 'complete' ? { persistenceState: 'verified', presentationState: 'pending', adoptionState: 'unreviewed' } : {}), updatedAt: new Date().toISOString() };
    await writeState(args, state);
    return state.runs[index];
  });
}
