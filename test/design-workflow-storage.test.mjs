import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDesignWorkflow, saveDesignWorkflow, createDesignRun, updateDesignRun } from '../mcp/lib/design-workflow.mjs'

const concepts = Array.from({ length: 3 }, (_, i) => ({ id: `c${i}`, title: `方案 ${i}`, idea: '产品和果岭结构关联', composition: '地形向表盘聚焦', palette: '灰绿', copy: '读懂果岭', preservation: '产品轮廓', risks: '表盘细节检查' }))
async function setup(t) {
  const projectDir = await mkdtemp(join(tmpdir(), 'design-workflow-'))
  t.after(() => rm(projectDir, { recursive: true, force: true }))
  const args = { projectDir }
  const state = await readDesignWorkflow(args)
  state.graph.nodes.find(n => n.type === 'brief').data.goal = 'S70 高尔夫海报'
  await saveDesignWorkflow(args, state.graph, 0)
  return args
}
test('graph saves survive readback, reject stale writes, and retain run history', async t => {
  const args = await setup(t)
  const run = await createDesignRun(args, { mode: 'plan', expectedRevision: 1 })
  const state = await readDesignWorkflow(args)
  assert.equal(state.runs[0].id, run.id)
  await assert.rejects(saveDesignWorkflow(args, state.graph, 0), /另一个窗口/)
  await saveDesignWorkflow(args, { ...state.graph, title: '更新名称' }, 1)
  assert.equal((await readDesignWorkflow(args)).runs[0].id, run.id)
  assert.equal(JSON.parse(await readFile(join(args.projectDir, 'canvas/design-workflow.v1.json'))).graph.title, '更新名称')
})
test('one active task, planning boundary, mandatory receipt and late transport ACK', async t => {
  const args = await setup(t)
  const run = await createDesignRun(args, { mode: 'plan', expectedRevision: 1 })
  await assert.rejects(createDesignRun(args, { mode: 'plan', expectedRevision: 1 }), /已有未结束/)
  await assert.rejects(updateDesignRun(args, run.id, { status: 'complete', shapeIds: ['shape:fake'] }), /生产完成/)
  await assert.rejects(updateDesignRun(args, run.id, { status: 'awaiting_approval' }), /设计方案/)
  await updateDesignRun(args, run.id, { status: 'running', activeNodeId: 'director' })
  assert.equal((await updateDesignRun(args, run.id, { status: 'submitted' })).status, 'running')
  await updateDesignRun(args, run.id, { status: 'awaiting_approval', concepts })
  assert.equal((await updateDesignRun(args, run.id, { status: 'submitted' })).status, 'awaiting_approval')
  await assert.rejects(updateDesignRun(args, run.id, { status: 'running' }), /已结束/)
})
test('production pins chosen concept, accepts layout-only moves, rejects changed requirements and fake output', async t => {
  const args = await setup(t)
  const plan = await createDesignRun(args, { mode: 'plan', expectedRevision: 1 })
  await updateDesignRun(args, plan.id, { status: 'awaiting_approval', concepts })
  const state = await readDesignWorkflow(args)
  state.graph.nodes[0].x += 40
  await saveDesignWorkflow(args, state.graph, 1)
  const run = await createDesignRun(args, { mode: 'produce', expectedRevision: 2, parentRunId: plan.id, conceptId: 'c0' })
  assert.equal(run.concept.title, concepts[0].title)
  await assert.rejects(updateDesignRun(args, run.id, { status: 'complete', shapeIds: ['shape:fake'] }), /尚未写入/)
  await updateDesignRun(args, run.id, { status: 'failed', message: '测试结束' })
  state.graph.nodes.find(n => n.type === 'brief').data.goal = '另一个需求'
  await saveDesignWorkflow(args, state.graph, 2)
  await assert.rejects(createDesignRun(args, { mode: 'produce', expectedRevision: 3, parentRunId: plan.id, conceptId: 'c0' }), /需求或连接已变化/)
})
test('malformed files are preserved instead of silently reset', async t => {
  const args = await setup(t)
  const path = join(args.projectDir, 'canvas/design-workflow.v1.json')
  await writeFile(path, '{bad')
  await assert.rejects(readDesignWorkflow(args))
  assert.equal(await readFile(path, 'utf8'), '{bad')
})
test('concurrent creation cannot launch duplicate tasks', async t => {
  const args = await setup(t)
  const results = await Promise.allSettled([1, 2].map(() => createDesignRun(args, { mode: 'plan', expectedRevision: 1 })))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal((await readDesignWorkflow(args)).runs.length, 1)
})
