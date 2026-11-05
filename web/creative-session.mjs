import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { readCowartCanvasState, withCowartCanvasTransaction } from '../mcp/lib/canvas-storage.mjs'
import { referenceIds } from './image-plan.mjs'

const running = status => ['planning', 'generating'].includes(status)
const validId = id => /^batch-[a-f0-9-]{36}$/.test(id || '')
const digest = value => createHash('sha256').update(value).digest('hex')
async function read(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
}
async function write(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 }); await rename(temp, path)
}

function retainReference(batch, index, job) {
  const shapeId = job.receipt?.shapeIds?.[0] || null
  batch.referenceShapeId ||= shapeId
  const groupIndex = batch.items[index].groupIndex
  if (batch.plan.groups?.[groupIndex]) {
    batch.groupReferences ||= {}
    batch.groupReferences[groupIndex] ||= shapeId
  }
}

// Parent ledgers allocate immutable child IDs before any image request. Polling,
// refreshes and process restarts can never re-send an ambiguous image request.
export function createCreativeSession(scope, images) {
  const root = join(scope.canvasDir, 'creative-sessions'), owner = randomUUID(), active = new Map(), resuming = new Map()
  let disposed = false
  const path = id => { if (!validId(id)) throw new Error('无效创作编号'); return join(root, `${id}.json`) }
  const pagePath = id => join(root, `page-${digest(id)}.json`)
  const load = async id => { const b = await read(path(id)); if (!b) throw new Error('创作记录不存在'); return b }
  const update = (id, change) => withCowartCanvasTransaction(scope, async () => {
    const b = await load(id); await change(b); b.updatedAt = new Date().toISOString(); await write(path(id), b); return b
  })
  async function get(id) {
    const b = await load(id)
    const items = await Promise.all((b.items || []).map(async item => {
      let job = null
      if (item.submitted) { try { job = await images.get(item.id) } catch (error) { if (error.message !== '任务不存在') throw error } }
      return { ...item, status: job?.status || item.status || 'pending', job }
    }))
    const completed = items.filter(i => i.status === 'saved').length
    const status = items.length && completed === items.length ? 'saved' : running(b.status) && b.owner !== owner ? 'paused' : b.status
    const { owner: ignored, fingerprint, ...result } = b
    return { ...result, status, items, completed, total: items.length, error: status === 'paused' && running(b.status) ? '服务已重启，进度已保留；不会自动重新调用图片 API。' : b.error }
  }
  async function history(pageId) {
    if (typeof pageId !== 'string' || !pageId.startsWith('page:')) throw new Error('请先打开当前画布页面')
    const index = await read(pagePath(pageId), { ids: [] })
    return { turns: await Promise.all(index.ids.map(get)) }
  }
  async function execute(id) {
    try {
      let b = await load(id)
      if (!b.plan) {
        const previous = (await history(b.input.pageId)).turns.filter(t => t.id !== id && t.plan)
        const plan = await images.plan({ request: b.input.prompt, mode: b.input.mode, pageId: b.input.pageId,
          history: previous.map(t => ({ request: t.input.prompt, brief: t.plan.brief, groups: t.plan.groups, items: t.plan.items, completed: t.completed })),
        }, b.referenceSources || [])
        const reference = !b.referenceSources?.length && plan.usePreviousStyle ? previous.toReversed().flatMap(t => t.items).find(i => i.job?.receipt?.shapeIds?.length)?.job.receipt.shapeIds[0] : null
        b = await update(id, current => {
          if (current.owner !== owner) return
          current.plan = plan; current.referenceShapeId = reference
          current.groupReferences = {}
          current.items = plan.items.map(item => ({ ...item, id: 'web-' + randomUUID(), status: 'pending', submitted: false, attempts: [] }))
          current.status = 'generating'
        })
      }
      for (let index = 0; index < b.items.length; index++) {
        b = await load(id)
        if (disposed || b.owner !== owner || b.stopRequested) break
        const item = b.items[index], group = b.plan.groups?.[item.groupIndex]
        const referenceShapeId = group ? b.groupReferences?.[item.groupIndex] || b.referenceShapeId : b.referenceShapeId
        let job
        if (item.submitted) {
          try { job = await images.get(item.id) } catch (e) { if (e.message !== '任务不存在') throw e }
          if (job?.status === 'file_ready') job = await images.recover(item.id)
          if (job?.status === 'saved') {
            await update(id, c => { if (c.owner !== owner) return; c.items[index].status = 'saved'; retainReference(c, index, job) })
            continue
          }
          if (job) { await update(id, c => { c.status = 'paused'; c.error = job.error || '当前图片未完成，请核对状态。' }); return }
        }
        // Persist the precise input, including the full-quality style reference,
        // before starting the child. Reusing this ID is always idempotent.
        b = await update(id, c => {
          if (c.owner !== owner || c.stopRequested || disposed) return
          const i = c.items[index]
          i.submitted = true
          i.request ||= { id: i.id, prompt: `${c.plan.brief}${group ? `\n\n本组要求：${group.brief}\n本张顺序：${group.title} 第${i.position + 1}/${group.imageCount}张（顺序信息仅用于排队，不额外绘制标题或编号）。` : ''}\n\n本张要求：${i.prompt}\n只生成这一张独立图片。${referenceShapeId ? '参考图用于保持风格和角色一致，内容遵守本张要求，不复制原图构图。' : ''}`,
            size: i.size, mode: c.input.mode, pageId: c.input.pageId, sourceShapeId: c.input.sourceShapeId,
            webLayout: group ? { groupId: `${c.id}:group:${i.groupIndex}`, index: i.position, columns: group.imageCount } : { groupId: c.id, index, columns: 4 },
            referenceBindings: c.referenceSources || [], referenceShapeId: c.input.mode === 'edit' || c.referenceSources?.length ? null : referenceShapeId, originSessionId: c.input.originSessionId }
        })
        if (disposed || b.stopRequested || b.owner !== owner) break
        await images.start(b.items[index].request)
        await images.wait(item.id)
        job = await images.get(item.id)
        b = await update(id, c => {
          if (c.owner !== owner) return
          c.items[index].status = job.status
          if (job.status === 'saved') retainReference(c, index, job)
          else { c.status = 'paused'; c.error = job.error || '图片尚未加入画布，已暂停后续生成。' }
        })
        if (job.status !== 'saved') return
      }
      await update(id, c => { if (c.owner !== owner) return; c.status = c.stopRequested || disposed ? 'paused' : 'saved'; c.error = c.status === 'saved' ? null : '已停止后续生成，当前已发出的图片会保留结果。' })
    } catch (error) {
      await update(id, c => { if (c.owner !== owner) return; c.status = 'paused'; c.error = String(error.message).replace(/sk-[\w-]+/g, '[REDACTED]').slice(0, 500) })
    }
  }
  function launch(id) {
    const work = execute(id).finally(() => active.delete(id)); active.set(id, work)
    // Storage errors are visible on the next read; never retry paid work here.
    work.catch(() => {})
  }
  async function start(input) {
    await images.ready
    if (!validId(input.id)) throw new Error('无效创作编号')
    const normalized = { prompt: String(input.prompt || '').trim(), pageId: input.pageId, mode: input.mode || 'create', sourceShapeId: input.sourceShapeId || null, originSessionId: input.originSessionId || null,
      ...(input.referenceShapeIds !== undefined ? { referenceShapeIds: referenceIds(input.referenceShapeIds) } : {}) }
    if (!normalized.prompt || normalized.prompt.length > 32000) throw new Error('请输入1–32000字的创作要求')
    if (!['create', 'edit'].includes(normalized.mode)) throw new Error('无效创作方式')
    if (normalized.mode === 'edit' && !normalized.sourceShapeId) throw new Error('请先选中需要修改的图片')
    const fingerprint = digest(JSON.stringify(normalized))
    const created = await withCowartCanvasTransaction(scope, async () => {
      const existing = await read(path(input.id))
      if (existing) { if (existing.fingerprint !== fingerprint) throw new Error('创作编号已绑定另一条要求'); return false }
      if (!images.status().configured) throw new Error('请先配置 OpenAI API Key')
      const state = await readCowartCanvasState(scope, { hydrateAssets: false })
      if (state.snapshot?.store?.[normalized.pageId]?.typeName !== 'page') throw new Error('目标页面不存在')
      const refs = referenceIds([...(normalized.mode === 'edit' ? [normalized.sourceShapeId] : []), ...(normalized.referenceShapeIds || [])])
      const referenceSources = await images.bindReferences(normalized.pageId, refs, state.snapshot)
      const index = await read(pagePath(normalized.pageId), { ids: [] })
      for (const id of index.ids) { const old = await load(id); if (running(old.status) && old.owner === owner) throw new Error('当前页面还有一轮创作在进行，请先停止后续生成') }
      await mkdir(root, { recursive: true })
      await write(path(input.id), { id: input.id, input: normalized, referenceSources, fingerprint, owner, status: 'planning', createdAt: new Date().toISOString(), items: [] })
      index.ids.push(input.id); await write(pagePath(normalized.pageId), index); return true
    })
    if (created) launch(input.id)
    return get(input.id)
  }
  async function resumeOnce(id) {
    await images.ready
    if (active.has(id)) return get(id)
    const b = await get(id)
    if (b.status === 'saved') return b
    if (!images.status().configured) throw new Error('请先配置 OpenAI API Key')
    if (b.items.some(i => ['unknown', 'generating', 'saving'].includes(i.status))) throw new Error('有图片的 API 结果尚未确认，不能重复生成；请先核对用量和已保存结果。')
    await withCowartCanvasTransaction(scope, async () => {
      for (const other of (await history(b.input.pageId)).turns) if (other.id !== id && running(other.status)) throw new Error('当前页面另有创作在进行')
      const current = await load(id)
      for (let i = 0; i < b.items.length; i++) if (b.items[i].status === 'failed') {
        const item = current.items[i]; item.attempts.push(item.id); item.id = 'web-' + randomUUID(); item.submitted = false; item.status = 'pending'; delete item.request
      }
      current.owner = owner; current.stopRequested = false; current.error = null; current.status = current.plan ? 'generating' : 'planning'
      await write(path(id), current)
    })
    launch(id); return get(id)
  }
  function resume(id) {
    if (resuming.has(id)) return resuming.get(id)
    const work = resumeOnce(id).finally(() => resuming.delete(id))
    resuming.set(id, work); return work
  }
  return { start, get, history, resume, wait: id => active.get(id), dispose: () => { disposed = true },
    stop: async id => { await update(id, b => { b.stopRequested = true }); return get(id) } }
}
