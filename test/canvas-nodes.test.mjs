import test from 'node:test'
import assert from 'node:assert/strict'
import { nodeMeta, graphFromCanvasRecords } from '../src/workflows/canvasNodes.js'
import { validateWorkflow } from '../src/workflows/workflow.js'

const types = ['source', 'brief', 'director', 'generate', 'output']
function fixture(prefix = '') {
  const shapes = types.map((type, i) => ({ id: `shape:${prefix}${type}`, type: 'geo', x: -10000 + i * 300, y: -9000, meta: nodeMeta(type, type === 'brief' ? { goal: '高尔夫海报' } : {}) }))
  const bindings = types.slice(1).flatMap((type, i) => [
    { typeName: 'binding', type: 'arrow', fromId: `shape:${prefix}line${i}`, toId: shapes[i].id, props: { terminal: 'start' } },
    { typeName: 'binding', type: 'arrow', fromId: `shape:${prefix}line${i}`, toId: shapes[i + 1].id, props: { terminal: 'end' } },
  ])
  return { shapes, bindings }
}
test('canvas node graph preserves negative world coordinates and validates only for execution', () => {
  const { shapes, bindings } = fixture()
  const graph = graphFromCanvasRecords(shapes, bindings, [])
  assert.equal(graph.nodes[0].x, -10000)
  assert.equal(validateWorkflow(graph).graph.nodes.length, 5)
})
test('independent chains require a selection and compile only the selected connected component', () => {
  const a = fixture(), b = fixture('b')
  const shapes = [...a.shapes, ...b.shapes], bindings = [...a.bindings, ...b.bindings]
  assert.throws(() => graphFromCanvasRecords(shapes, bindings, []), /选择/)
  assert.equal(graphFromCanvasRecords(shapes, bindings, ['shape:brief']).nodes.length, 5)
})
test('free backward links remain graph data, but execution reports incompatible links', () => {
  const { shapes, bindings } = fixture()
  bindings.push({ type: 'arrow', fromId: 'shape:back', toId: 'shape:output', props: { terminal: 'start' } }, { type: 'arrow', fromId: 'shape:back', toId: 'shape:source', props: { terminal: 'end' } })
  const graph = graphFromCanvasRecords(shapes, bindings, [])
  assert.equal(graph.edges.length, 5)
  assert.throws(() => validateWorkflow(graph), /不兼容/)
})
test('connected image becomes pinned input; unrelated image and stale arrow are excluded', () => {
  const { shapes, bindings } = fixture()
  shapes.push({ id: 'shape:photo', type: 'image', props: { assetId: 'asset:photo' } }, { id: 'shape:other', type: 'image', props: { assetId: 'asset:other' } })
  bindings.push({ type: 'arrow', fromId: 'shape:ref', toId: 'shape:photo', props: { terminal: 'start' } }, { type: 'arrow', fromId: 'shape:ref', toId: 'shape:source', props: { terminal: 'end' } }, { type: 'arrow', fromId: 'shape:dangling', toId: 'shape:brief', props: { terminal: 'start' } })
  const graph = graphFromCanvasRecords(shapes, bindings, ['shape:brief'])
  assert.deepEqual(graph.nodes[0].data.references.map(r => r.assetId), ['asset:photo'])
  for (const b of bindings.filter(b => b.fromId === 'shape:ref')) b.props.terminal = b.props.terminal === 'start' ? 'end' : 'start'
  assert.deepEqual(graphFromCanvasRecords(shapes, bindings, ['shape:brief']).nodes[0].data.references.map(r => r.assetId), ['asset:photo'])
})
