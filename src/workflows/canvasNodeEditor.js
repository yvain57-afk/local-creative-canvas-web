import { createShapeId, toRichText } from 'tldraw'
import { canvasNode, graphFromCanvasRecords, nodeMeta, NODE_META } from './canvasNodes.js'
import { NODE_TYPES } from './workflow.js'

export function addCanvasNode(editor, type, point, data = {}) {
  const id = createShapeId()
  editor.createShape({ id, type: 'geo', x: point.x, y: point.y,
    props: { w: 260, h: 156, geo: 'rectangle', fill: 'solid', dash: 'solid', font: 'sans', size: 's', richText: toRichText(NODE_TYPES[type]) },
    meta: nodeMeta(type, data) })
  return id
}
export function updateCanvasNode(editor, id, patch) {
  const s = editor.getShape(id), n = canvasNode(s)
  if (!n) return
  editor.updateShape({ id, type: 'geo', meta: { ...s.meta, [NODE_META]: { ...n, data: { ...n.data, ...patch } } } })
}
export function connectCanvasShapes(editor, from, to) {
  if (from === to || !editor.getShape(from) || !editor.getShape(to)) return null
  const a = editor.getShapePageBounds(from), b = editor.getShapePageBounds(to)
  if (!a || !b) return null
  const id = createShapeId()
  editor.run(() => {
    editor.createShape({ id, type: 'arrow', x: a.maxX, y: a.center.y,
      props: { start: { x: 0, y: 0 }, end: { x: b.minX - a.maxX, y: b.center.y - a.center.y }, kind: 'arc', bend: 0, color: 'grey', dash: 'solid', size: 's', arrowheadEnd: 'arrow' } })
    editor.createBindings([
      { type: 'arrow', fromId: id, toId: from, props: { terminal: 'start', normalizedAnchor: { x: 1, y: .5 }, isExact: true, isPrecise: true } },
      { type: 'arrow', fromId: id, toId: to, props: { terminal: 'end', normalizedAnchor: { x: 0, y: .5 }, isExact: true, isPrecise: true } },
    ])
  })
  return id
}
export function readCanvasGraph(editor, selectedIds = editor.getSelectedShapeIds()) {
  return graphFromCanvasRecords(editor.getCurrentPageShapes(), editor.store.allRecords().filter(r => r.typeName === 'binding'), selectedIds)
}
export function placeCanvasWorkflow(editor, graph) {
  // Append next to existing work. Never replace or move the user's objects.
  const bounds = editor.getCurrentPageShapes().map(s => editor.getShapePageBounds(s)).filter(Boolean)
  const origin = bounds.length ? { x: Math.max(...bounds.map(b => b.maxX)) + 100, y: Math.min(...bounds.map(b => b.minY)) } : editor.getViewportPageBounds().center
  const minX = Math.min(...graph.nodes.map(n => n.x)), minY = Math.min(...graph.nodes.map(n => n.y))
  const ids = new Map()
  editor.markHistoryStoppingPoint('添加节点流程')
  editor.run(() => {
    for (const n of graph.nodes) ids.set(n.id, addCanvasNode(editor, n.type, { x: origin.x + (n.x - minX) * 1.25, y: origin.y + n.y - minY }, n.data))
    for (const e of graph.edges) connectCanvasShapes(editor, ids.get(e.from), ids.get(e.to))
  })
  editor.select(...ids.values())
  editor.zoomToBounds(editor.getSelectionPageBounds(), { animation: { duration: 180 }, inset: Math.min(680, editor.getViewportScreenBounds().w - 240), targetZoom: 1 })
  return [...ids.values()]
}

let connectingFrom = null
const listeners = new Set()
export const subscribeConnection = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export const getConnection = () => connectingFrom
function cancelClickConnection(event) { if (event.key === 'Escape') setConnection(null) }
export function setConnection(id) {
  connectingFrom = id
  window.removeEventListener('keydown', cancelClickConnection)
  if (id) window.addEventListener('keydown', cancelClickConnection)
  listeners.forEach(fn => fn())
}

// Pointer gestures live on the main canvas; no second coordinate space or store.
export function startPortDrag(event, editor, from) {
  if (event.button !== 0) return
  event.preventDefault(); event.stopPropagation()
  const start = { x: event.clientX, y: event.clientY }, pointerId = event.pointerId
  let moved = false, ghost = null, mark = null
  const cancel = () => { cleanup(); if (mark) editor.bailToMark(mark); setConnection(null) }
  function move(e) {
    if (e.pointerId !== pointerId) return
    if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return
    const bounds = editor.getShapePageBounds(from)
    if (!bounds) { cancel(); return }
    if (!moved) {
      moved = true; setConnection(null); mark = editor.markHistoryStoppingPoint('连接节点'); ghost = createShapeId()
      editor.createShape({ id: ghost, type: 'arrow', x: bounds.maxX, y: bounds.center.y, props: { dash: 'solid', color: 'grey', size: 's', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } } })
    }
    const point = editor.screenToPage({ x: e.clientX, y: e.clientY })
    editor.updateShape({ id: ghost, type: 'arrow', props: { end: { x: point.x - bounds.maxX, y: point.y - bounds.center.y } } })
  }
  function end(e) {
    if (e.pointerId !== pointerId) return
    cleanup()
    if (!moved) { setConnection(getConnection() === from ? null : from); return }
    const point = editor.screenToPage({ x: e.clientX, y: e.clientY })
    const target = editor.getShapeAtPoint(point, { hitInside: true, filter: s => s.id !== from && s.type !== 'arrow' && !s.isLocked })
    editor.bailToMark(mark)
    if (target) { editor.markHistoryStoppingPoint('连接节点'); connectCanvasShapes(editor, from, target.id) }
  }
  function key(e) { if (e.key === 'Escape') cancel() }
  function cleanup() { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key); window.removeEventListener('blur', cancel) }
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key); window.addEventListener('blur', cancel)
}
