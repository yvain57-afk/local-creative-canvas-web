import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { X, GripVertical, Plus, Workflow, Trash2, ArrowRight } from 'lucide-react'
import { canvasNode, canvasLinks } from './canvasNodes.js'
import { addCanvasNode, updateCanvasNode, placeCanvasWorkflow, readCanvasGraph, getConnection, setConnection, subscribeConnection } from './canvasNodeEditor.js'
import { createWorkflow, NODE_TYPES, validateWorkflow } from './workflow.js'
import { designWorkflowRequest } from '../cowartClient.js'
import WorkflowPanel from './WorkflowPanel.jsx'
import './canvasNodes.css'

export default function CanvasNodesPanel({ productContext, initialGoal = '', onClose, active = true }) {
  const [selection, setSelection] = useState(null), [links, setLinks] = useState([])
  const [message, setMessage] = useState(''), [tasks, setTasks] = useState(null)
  const [ghost, setGhost] = useState(null)
  const [view, setView] = useState('library')
  const from = useSyncExternalStore(subscribeConnection, getConnection)
  const seeded = useRef(''), cleanupGesture = useRef(null)
  const editor = () => window.__cowartEditor
  useEffect(() => {
    let dispose, frame
    const attach = () => {
      const e = editor()
      if (!e) { frame = requestAnimationFrame(attach); return }
      let raf
      const update = () => {
        const node = e.getSelectedShapes().find(canvasNode)
        setSelection(node || null)
        setLinks(canvasLinks(e.store.allRecords().filter(r => r.typeName === 'binding')).filter(l => l.start === node?.id || l.end === node?.id))
      }
      update()
      const unlisten = e.store.listen(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update) })
      dispose = () => { cancelAnimationFrame(raf); unlisten() }
      if (initialGoal && seeded.current !== initialGoal) {
        seeded.current = initialGoal
        const graph = createWorkflow(); graph.nodes.find(n => n.type === 'brief').data.goal = initialGoal
        placeCanvasWorkflow(e, graph)
      }
    }
    attach()
    return () => { cancelAnimationFrame(frame); dispose?.(); cleanupGesture.current?.(); setConnection(null) }
  }, [initialGoal])
  useEffect(() => { if (active && selection) setView('details') }, [active,selection?.id])
  useEffect(() => { if (!active) { cleanupGesture.current?.(); setConnection(null) } }, [active])
  const node = canvasNode(selection)
  function update(patch) { updateCanvasNode(editor(), selection.id, patch) }
  function beginAdd(event, type) {
    if (event.button !== 0 || !editor()) return
    event.preventDefault()
    const start = { x: event.clientX, y: event.clientY }, pointerId = event.pointerId
    const button = event.currentTarget, rect = button.closest('.lc-nodes-panel').getBoundingClientRect()
    let point = start, moved = false
    const move = e => { if (e.pointerId !== pointerId) return; point = { x: e.clientX, y: e.clientY }; moved ||= Math.hypot(point.x - start.x, point.y - start.y) > 5; button.dataset.dragging = String(moved); if (moved) { setGhost({ ...point, type }); setMessage(`松开鼠标，在这里放置${NODE_TYPES[type]}`) } }
    const cancel = () => { cleanup(); setMessage('已取消放置。') }
    const key = e => { if (e.key === 'Escape') cancel() }
    const end = e => {
      if (e.pointerId !== pointerId) return
      cleanup()
      if (moved && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) { setMessage('请把节点拖到画布空白处。'); return }
      const canvas = editor().getViewportScreenBounds()
      if (moved && (point.x < canvas.minX || point.x > canvas.maxX || point.y < canvas.minY || point.y > canvas.maxY)) { setMessage('已取消：节点未放入画布。'); return }
      const p = moved ? editor().screenToPage(point) : editor().getViewportPageBounds().center
      editor().markHistoryStoppingPoint('添加画布节点')
      const id = addCanvasNode(editor(), type, { x: p.x - 130, y: p.y - 78 })
      editor().setCurrentTool('select'); editor().select(id); setMessage('节点已放到画布，拖动卡片可自由移动。')
    }
    function cleanup() { setGhost(null); delete button.dataset.dragging; window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key); window.removeEventListener('blur', cancel); cleanupGesture.current = null }
    cleanupGesture.current = cancel
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key); window.addEventListener('blur', cancel)
  }
  function taskGraph() { return readCanvasGraph(editor(), tasks?.nodes.map(n => n.id)) }
  function openTasks() {
    try { const graph = readCanvasGraph(editor()); validateWorkflow(graph); setTasks(graph); setView('tasks'); setMessage('') }
    catch (error) { setMessage(`节点和连线可自由编辑。执行前：${error.message}`) }
  }
  async function restoreLegacy() {
    try { const state = await designWorkflowRequest('read'); placeCanvasWorkflow(editor(), state.graph); setMessage('旧流程已作为新节点放到空白位置，原作品不变。') }
    catch (error) { setMessage(error.message) }
  }
  return <>
    {ghost && <div className="lc-node-drag-preview" aria-hidden="true" style={{ left: ghost.x + 15, top: ghost.y + 15 }}><Plus size={15} />{NODE_TYPES[ghost.type]}</div>}
    <nav className="lc-node-navigation" aria-label="节点内部导航"><button onClick={()=>setView('library')} aria-pressed={view==='library'}>节点库</button><button onClick={()=>setView('details')} disabled={!node} aria-pressed={view==='details'}>节点属性</button><button onClick={()=>{openTasks();setView('tasks')}} aria-pressed={view==='tasks'}>任务记录</button></nav>
    <aside className="lc-nodes-panel" hidden={view!=='library'} aria-label="画布节点" onKeyDown={e => { e.stopPropagation(); if (!e.nativeEvent.isComposing && e.key === 'Escape' && from) setConnection(null) }}>
      <header><div><small>CANVAS / NODES</small><h2>把想法放上画布</h2></div><button aria-label="关闭节点面板" onClick={onClose}><X size={17} /></button></header>
      <p className="lc-nodes-help">拖出节点，自由摆放。<br />从右侧圆点拉线到另一个节点。</p>
      <div className="lc-nodes-palette">{Object.entries(NODE_TYPES).map(([type, label]) => <button key={type} aria-label={`拖出${label}节点`} onPointerDown={e => beginAdd(e, type)} onClick={e => { if (e.detail !== 0) return; const p = editor().getViewportPageBounds().center; editor().markHistoryStoppingPoint('添加画布节点'); editor().select(addCanvasNode(editor(), type, p)) }}><GripVertical size={15} /><span>{label}</span><Plus size={14} /></button>)}</div>
      <button className="lc-nodes-starter" onClick={() => placeCanvasWorkflow(editor(), createWorkflow())}><Workflow size={15} />添加一套设计流程</button>
      <details><summary>已有流程</summary><button onClick={() => void restoreLegacy()}>将上次保存的流程放到画布</button></details>
      <p className="lc-nodes-message" role="status">{from ? '拖线或点击另一节点左侧圆点 · Esc 取消' : message || '与图片共用同一画布 · 自动保存 · ⌘Z 撤销'}</p>
      <button className="lc-nodes-run" onClick={openTasks}>用这组节点准备设计方案 <ArrowRight size={15} /></button>
    </aside>
    {node && <aside className="lc-node-inspector" hidden={view!=='details'} aria-label="画布节点配置" onKeyDown={e => e.stopPropagation()}>
      <header><div><small>NODE DETAILS</small><h3>{NODE_TYPES[node.type]}</h3></div><button aria-label="删除画布节点" disabled={selection.isLocked} onClick={() => { editor().markHistoryStoppingPoint('删除节点'); editor().deleteShapes([selection.id]) }}><Trash2 size={16} /></button></header>
      <fieldset disabled={selection.isLocked}>
      {node.type === 'source' && <><label>素材文字<textarea rows={6} maxLength={50000} value={node.data.text} onChange={e => update({ text: e.target.value })} placeholder="粘贴产品资料或文章内容…" /></label><p>图片也可以直接用画布箭头连入此节点（图片 → 素材）。</p><button disabled={!productContext} onClick={() => update({ product: productContext.selection, references: [] })}>{productContext ? `使用 ${productContext.selection.productName}` : '可先到产品架选择产品'}</button><p>{node.data.product ? `${node.data.product.productName} · ${node.data.product.variantName}` : `${node.data.references?.length || 0} 张固定参考图片`}</p><button onClick={() => update({ references: [], product: null })}>清除固定引用（不删除连线）</button></>}
      {node.type === 'brief' && <><label>设计需求<textarea aria-label="设计需求" rows={4} maxLength={50000} value={node.data.goal} onChange={e => update({ goal: e.target.value })} placeholder="想为谁设计什么？" /></label><label>用途与受众<input value={node.data.audience} maxLength={1000} onChange={e => update({ audience: e.target.value })} /></label><label>外部提示词 / 风格要求<textarea rows={5} maxLength={50000} value={node.data.style} onChange={e => update({ style: e.target.value })} placeholder="直接粘贴视觉创作要求…" /></label></>}
      {node.type === 'director' && <><p>先提出不同创意方向，选择后再生成。</p><label>候选方向<select value={node.data.directions} onChange={e => update({ directions: Number(e.target.value) })}>{[2, 3, 4].map(n => <option key={n} value={n}>{n} 个</option>)}</select></label><label>保留 / 避免<textarea rows={5} maxLength={50000} value={node.data.note} onChange={e => update({ note: e.target.value })} /></label></>}
      {node.type === 'generate' && <><label>数量<input type="number" min={1} max={12} value={node.data.count} onChange={e => update({ count: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })} /></label><label>比例<select value={node.data.ratio} onChange={e => update({ ratio: e.target.value })}>{['9:16', '1:1', '16:9', '4:5', '3:2', '3:4'].map(r => <option key={r}>{r}</option>)}</select></label><p>生成由 Codex 执行，添加或连线不消耗生图额度。</p></>}
      {node.type === 'output' && <label>交付方式<select value={node.data.format} onChange={e => update({ format: e.target.value })}><option value="editable">可编辑 HTML 版式</option><option value="bitmap">完整图片</option></select></label>}
      </fieldset>
      <h4>关联 · {links.length}</h4>{links.map(l => <div className="lc-node-link" key={l.id}><span>{NODE_TYPES[canvasNode(editor().getShape(l.start))?.type] || '图片 / 对象'} → {NODE_TYPES[canvasNode(editor().getShape(l.end))?.type] || '图片 / 对象'}</span><button aria-label={`断开画布连线 ${l.id}`} onClick={() => { editor().markHistoryStoppingPoint('断开连线'); editor().deleteShapes([l.id]) }}><X size={14} /></button></div>)}
      <p>自由关联不会自动执行。准备方案时才检查执行顺序。</p>
    </aside>}
    <div className="lc-node-task-slot" hidden={view!=='tasks'}>{tasks?<WorkflowPanel canvasGraph={tasks} readCanvasGraph={taskGraph} productContext={productContext} onClose={()=>setView('library')}/>:<p>{message||'选择有效的节点组后可准备或核对任务。'}</p>}</div>
  </>
}
