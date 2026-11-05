import { newNode, NODE_TYPES } from './workflow.js'

// Standard geo/arrow records keep nodes compatible with the existing snapshot
// validator, undo history, migrations and the MCP canvas writer.
export const NODE_META = 'localCreativeNode'
export function nodeMeta(type, data = {}) {
  return { [NODE_META]: { version: 1, type, data: { ...newNode(type).data, ...data } } }
}
export function canvasNode(shape) {
  const node = shape?.meta?.[NODE_META]
  return shape?.type === 'geo' && node?.version === 1 && node.data && typeof node.data === 'object' && Object.hasOwn(NODE_TYPES, node.type) ? node : null
}
export function canvasLinks(bindings) {
  const arrows = new Map()
  for (const b of bindings) {
    if (b.type !== 'arrow') continue
    if (!arrows.has(b.fromId)) arrows.set(b.fromId, { id: b.fromId })
    arrows.get(b.fromId)[b.props.terminal] = b.toId
  }
  return [...arrows.values()].filter(a => a.start && a.end)
}
export function graphFromCanvasRecords(shapes, bindings, selectedIds = []) {
  const nodes = shapes.filter(canvasNode)
  if (!nodes.length) throw new Error('先拖入节点，或添加一套设计流程。')
  const byId = new Map(shapes.map(s => [s.id, s]))
  const links = canvasLinks(bindings).filter(l => byId.has(l.start) && byId.has(l.end))
  const seeds = selectedIds.filter(id => canvasNode(byId.get(id)))
  const connected = new Set(seeds.length ? seeds : [nodes[0].id])
  let changed = true
  while (changed) {
    changed = false
    for (const link of links) {
      if (connected.has(link.start) || connected.has(link.end)) {
        for (const id of [link.start, link.end]) if (!connected.has(id)) { connected.add(id); changed = true }
      }
    }
  }
  if (!seeds.length && nodes.some(n => !connected.has(n.id))) throw new Error('有多组独立节点，请先选择要执行的那组中的一个节点。')
  const picked = nodes.filter(n => connected.has(n.id))
  const ids = new Set(picked.map(n => n.id))
  for (const l of links.filter(l => connected.has(l.start))) {
    if (ids.has(l.start) && ids.has(l.end)) continue
    if (byId.get(l.start)?.type === 'image' && canvasNode(byId.get(l.end))?.type === 'source') continue
    if (byId.get(l.end)?.type === 'image' && canvasNode(byId.get(l.start))?.type === 'source') continue
    throw new Error('自由连线已保留；执行时请将图片关联到参考素材节点，其他关联请与执行链分开。')
  }
  return {
    version: 1, title: '画布节点流程',
    nodes: picked.map(s => {
      const n = canvasNode(s), data = structuredClone(n.data)
      if (n.type === 'source') {
        const refs = new Map((data.references || []).map(r => [r.shapeId, r]))
        for (const l of links.filter(l => (l.end === s.id && byId.get(l.start)?.type === 'image') || (l.start === s.id && byId.get(l.end)?.type === 'image'))) {
          const image = byId.get(l.start === s.id ? l.end : l.start)
          refs.set(image.id, { shapeId: image.id, assetId: image.props.assetId, name: image.props.altText || '画布关联图片' })
        }
        data.references = [...refs.values()]
      }
      return { id: s.id, type: n.type, x: s.x, y: s.y, data }
    }),
    edges: [...new Map(links.filter(l => ids.has(l.start) && ids.has(l.end)).map(l => [`${l.start}>${l.end}`, { from: l.start, to: l.end }])).values()],
  }
}
