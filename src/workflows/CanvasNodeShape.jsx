import { GeoShapeUtil, HTMLContainer, useEditor } from 'tldraw'
import { useSyncExternalStore } from 'react'
import { canvasNode } from './canvasNodes.js'
import { connectCanvasShapes, getConnection, setConnection, startPortDrag, subscribeConnection } from './canvasNodeEditor.js'
import { NODE_TYPES } from './workflow.js'
import './canvasNodes.css'

function NodeCard({ shape }) {
  const editor = useEditor(), node = canvasNode(shape)
  const from = useSyncExternalStore(subscribeConnection, getConnection)
  const data = node.data
  const summary = node.type === 'source' ? data.text || data.product?.productName || (data.references?.length ? `${data.references.length} 张固定参考图` : '文章、产品与参考图片')
    : node.type === 'brief' ? data.goal || '写下设计要求或外部提示词'
    : node.type === 'director' ? `${data.directions} 个创意方向 · 先策划再生产`
    : node.type === 'generate' ? `${data.count} 张 / ${data.ratio}`
    : data.format === 'editable' ? '可编辑 HTML 版式' : '完整图片 · 保留原作'
  function connect(event) {
    event.stopPropagation()
    if (from && from !== shape.id) { editor.markHistoryStoppingPoint('连接节点'); connectCanvasShapes(editor, from, shape.id); setConnection(null) }
  }
  return <HTMLContainer className="lc-canvas-node" data-canvas-node={shape.id} style={{ width: shape.props.w, height: shape.props.h + shape.props.growY }}>
    <div className="lc-cn-card" data-kind={node.type}>
      <header><span className="lc-cn-dot" /><strong>{NODE_TYPES[node.type]}</strong><small>{String(Object.keys(NODE_TYPES).indexOf(node.type) + 1).padStart(2, '0')}</small></header>
      <p>{summary}</p><footer>选择以编辑 <span>拖右侧圆点关联 →</span></footer>
    </div>
    <button className="lc-cn-port lc-cn-input" aria-label={`${NODE_TYPES[node.type]}输入 ${shape.id}`} title="连接到此节点" disabled={shape.isLocked} onPointerDown={e => { e.stopPropagation(); e.preventDefault() }} onPointerUp={e => e.stopPropagation()} onClick={connect} />
    <button className="lc-cn-port lc-cn-output" data-connecting={from === shape.id} aria-label={`${NODE_TYPES[node.type]}输出 ${shape.id}`} title="拖动连线，或点击后点另一节点的左侧圆点" disabled={shape.isLocked} onPointerDown={e => startPortDrag(e, editor, shape.id)} onPointerUp={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); if (e.detail === 0) setConnection(from === shape.id ? null : shape.id) }} />
  </HTMLContainer>
}

export class CanvasNodeShapeUtil extends GeoShapeUtil {
  component(shape) { return canvasNode(shape) ? <NodeCard shape={shape} /> : super.component(shape) }
  canEdit(shape) { return canvasNode(shape) ? false : super.canEdit(shape) }
  onDoubleClick(shape) {
    if (!canvasNode(shape)) return super.onDoubleClick(shape)
    this.editor.select(shape.id)
    window.dispatchEvent(new Event('local-creative:edit-node'))
    // Consume the native double-click; otherwise tldraw creates a text shape
    // because these node cards intentionally do not use inline rich-text editing.
    return { id: shape.id, type: 'geo' }
  }
}
