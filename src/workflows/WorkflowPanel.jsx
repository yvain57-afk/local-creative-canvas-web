import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowRight, Check, Copy, Download, Plus, RefreshCw, Send, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react'
import { designWorkflowRequest, sendCowartFollowUpMessage } from '../cowartClient.js'
import { handoffPreparedTask, requireTaskSender } from '../runtime/taskHandoff.js'
import { requestCanvasSave, requestCanvasRefresh } from '../runtime/canvasRuntime.js'
import { canvasImageReferences } from '../prompts/externalPrompt.js'
import { isPromptSubmissionPending, runPromptSubmission, subscribePromptSubmission } from '../prompts/promptSubmission.js'
import { connectNodes, newNode, NODE_TYPES, parseWorkflow, RUN_LABELS, validateWorkflow } from './workflow.js'
import './workflow.css'

const active = run => ['prepared', 'submitted', 'running'].includes(run.status)
function download(graph) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(graph, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a'); link.href = url; link.download = 'design-workflow.json'; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export default function WorkflowPanel({ productContext, initialGoal = '', canvasGraph = null, readCanvasGraph = null, onClose }) {
  const [graph, setGraph] = useState(null)
  const [runs, setRuns] = useState([])
  const [selected, setSelected] = useState('brief')
  const [from, setFrom] = useState(null)
  const [message, setMessage] = useState('')
  const [saveState, setSaveState] = useState('loading')
  const [scale, setScale] = useState(.8)
  const [preview, setPreview] = useState(null)
  const [addType, setAddType] = useState('source')
  const [reload, setReload] = useState(0)
  const latest = useRef(null)
  const revision = useRef(0)
  const saved = useRef(null)
  const savePromise = useRef(null)
  const importInput = useRef(null)
  const board = useRef(null)
  const seeded = useRef(false)
  const pending = useSyncExternalStore(subscribePromptSubmission, isPromptSubmissionPending)
  const canSend = typeof window.cowartMcp?.sendFollowUpMessage === 'function' || typeof window.openai?.sendFollowUpMessage === 'function'
  const running = runs.find(active)

  const change = useCallback(updater => {
    const next = typeof updater === 'function' ? updater(latest.current) : updater
    latest.current = next; setGraph(next); setSaveState('dirty')
  }, [])
  useEffect(() => {
    let cancelled = false
    setSaveState('loading')
    designWorkflowRequest('read').then(state => {
      if (cancelled) return
      revision.current = state.revision; saved.current = state.graph; latest.current = state.graph
      setGraph(state.graph); setRuns(state.runs); setSaveState('saved'); setMessage('')
      if (canvasGraph) change(canvasGraph)
      if (initialGoal && !seeded.current) {
        seeded.current = true
        change(g => ({ ...g, nodes: g.nodes.map(n => n.type === 'brief' ? { ...n, data: { ...n.data, goal: initialGoal } } : n) }))
      }
    }).catch(error => { if (!cancelled) { setSaveState('error'); setMessage(error.message) } })
    return () => { cancelled = true }
  }, [reload, initialGoal, change])

  const save = useCallback(async () => {
    if (savePromise.current) return savePromise.current
    const task = (async () => {
      while (latest.current && saved.current !== latest.current) {
        const current = latest.current
        setSaveState('saving')
        const result = await designWorkflowRequest('save', { graph: current, expectedRevision: revision.current })
        revision.current = result.revision; saved.current = current
      }
      setSaveState('saved')
    })()
    savePromise.current = task
    try { await task } catch (error) { setSaveState('error'); setMessage(error.message); throw error }
    finally { savePromise.current = null }
  }, [])
  useEffect(() => {
    if (saveState !== 'dirty') return
    const timer = setTimeout(() => { void save().catch(() => {}) }, 450)
    return () => clearTimeout(timer)
  }, [graph, saveState, save])
  useEffect(() => {
    if (!graph) return
    let stopped = false
    let timer
    async function poll() {
      try {
        const next = await designWorkflowRequest('read')
        if (!stopped) setRuns(next.runs)
      } catch (error) { if (!stopped) setMessage(`任务状态读取失败：${error.message}`) }
      if (!stopped) timer = setTimeout(poll, running ? 2500 : 10000)
    }
    timer = setTimeout(poll, 2500)
    return () => { stopped = true; clearTimeout(timer) }
  }, [Boolean(graph), Boolean(running)])
  useEffect(() => {
    const handler = event => {
      if (latest.current && saved.current !== latest.current) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  async function close() {
    if (!latest.current) { onClose(); return }
    try { await save(); onClose() } catch { /* Keep the unsaved graph accessible. */ }
  }
  function updateData(patch) {
    change(g => ({ ...g, nodes: g.nodes.map(n => n.id === selected ? { ...n, data: { ...n.data, ...patch } } : n) }))
  }
  function startDrag(event, node) {
    if (event.button !== 0 || pending) return
    event.preventDefault(); setSelected(node.id)
    const element = event.currentTarget
    const start = { x: event.clientX, y: event.clientY, nx: node.x, ny: node.y }
    element.setPointerCapture(event.pointerId)
    const move = e => change(g => ({ ...g, nodes: g.nodes.map(n => n.id === node.id ? { ...n, x: Math.min(4000, Math.max(20, start.nx + (e.clientX - start.x) / scale)), y: Math.min(3000, Math.max(20, start.ny + (e.clientY - start.y) / scale)) } : n) }))
    const end = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', end); element.removeEventListener('pointercancel', end); element.removeEventListener('lostpointercapture', end) }
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', end); element.addEventListener('pointercancel', end); element.addEventListener('lostpointercapture', end)
  }
  function connect(to) {
    if (!from) { setMessage('先点击上游节点右侧的输出端口，再点击输入端口。'); return }
    try { change(g => connectNodes(g, from, to)); setMessage('已连接。'); setFrom(null) }
    catch (error) { setMessage(error.message); setFrom(null) }
  }
  async function importGraph(event) {
    const file = event.target.files?.[0]; event.target.value = ''
    if (!file) return
    try {
      if (file.size > 600000) throw new Error('流程文件不能超过 600 KB。')
      const next = parseWorkflow(JSON.parse(await file.text()))
      if (!window.confirm('用导入流程替换当前节点草稿？作品和运行历史不会删除。')) return
      change(next); setSelected(next.nodes[0].id); setMessage('已导入流程；执行前会重新检查所有参考图。')
    } catch (error) { setMessage(error.message) }
  }
  async function prepare(mode = 'plan', parentRunId, conceptId) {
    await runPromptSubmission(async () => {
      try {
        if (readCanvasGraph) change(readCanvasGraph())
        validateWorkflow(latest.current)
        await save()
        if (await requestCanvasSave({ ensureSnapshot: true }) !== true) throw new Error('请先保存画布，确保参考图已经落盘。')
        const run = await designWorkflowRequest('create', { mode, expectedRevision: revision.current, parentRunId, conceptId })
        setRuns(previous => [...previous, run]); setPreview(run)
        setMessage('任务已准备，尚未执行。检查后发送到 Codex；浏览器可复制完整任务。')
      } catch (error) { setMessage(error.message) }
    })
  }
  async function deliver(run, copy = false) {
    await runPromptSubmission(async () => {
      let invoked = false
      try {
        if (copy) {
          await navigator.clipboard.writeText(run.prompt)
          setMessage('任务已复制。粘贴到已加载新版插件的 Codex 对话执行；此处等待真实回执。')
        } else {
          requireTaskSender(canSend ? sendCowartFollowUpMessage : null)
          invoked = true
          await handoffPreparedTask({ sender: sendCowartFollowUpMessage, message: run.prompt, run,
            update: (runId, patch) => designWorkflowRequest('update', { runId, patch }) })
          setRuns((await designWorkflowRequest('read')).runs)
          setMessage('已交给 Codex；等待接手与回执，不代表作品已完成。')
        }
      } catch (error) {
        if (invoked) setRuns(previous => previous.map(item => item.id === run.id ? { ...item, status: error.handoffState === 'not_sent' ? 'failed' : 'submitted', handoffState: error.handoffState || 'unknown' } : item))
        setMessage(error.message)
      }
    })
  }
  async function abandon(run) {
    if (!window.confirm('此操作不会取消 Codex 或模型中的工作。请先在 Codex 停止该任务。确认不再执行后，才将本地任务标记为结束。')) return
    try {
      await designWorkflowRequest('update', { runId: run.id, patch: { status: 'failed', message: '用户确认已停止外部执行，结束本地任务。' } })
      setRuns((await designWorkflowRequest('read')).runs); setPreview(null)
    } catch (error) { setMessage(error.message) }
  }
  async function focusRun(run) {
    if (await requestCanvasRefresh() !== true) { setMessage('画布刷新失败，请先重试同步。'); return }
    const editor = window.__cowartEditor
    const ids = run.shapeIds.filter(id => editor?.getShape(id))
    if (!ids.length) { setMessage('当前画布未找到这些作品，请切换到作品所在页面。'); return }
    editor.select(...ids); editor.zoomToSelection({ animation: { duration: 180 } }); await close()
  }

  const node = graph?.nodes.find(n => n.id === selected)
  const width = graph ? Math.max(1350, ...graph.nodes.map(n => n.x + 270)) : 1350
  const height = graph ? Math.max(450, ...graph.nodes.map(n => n.y + 190)) : 450
  const errorText = (() => { try { if (graph) validateWorkflow(graph); return '' } catch (e) { return e.message } })()
  return <section className={`lc-workflow${canvasGraph ? ' lc-workflow--canvas' : ''}`} role="dialog" aria-modal="false" aria-label="设计工作流" onKeyDown={event => {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); if (from) setFrom(null); else if (preview) setPreview(null); else void close() }
  }}>
    {graph && saveState === 'error' && <div className="lc-wf-recovery" role="alert"><span>{message}</span><button onClick={() => download(graph)}>导出当前草稿</button><button onClick={() => { if (window.confirm('重新载入会放弃当前未保存的节点修改。建议先导出草稿；画布作品不会删除。')) setReload(n => n + 1) }}>重新载入流程</button></div>}
    <header className="lc-wf-header"><div><span>DESIGN WORKFLOW / 01</span><h2>把想法，连成作品。</h2></div><div className="lc-wf-header-actions"><span role="status">{{ loading: '加载中', saving: '保存中…', saved: '流程已保存', dirty: '待保存', error: '保存或读取失败' }[saveState]}</span><button aria-label="保存工作流" disabled={!graph || pending || saveState === 'saving'} onClick={() => void save().catch(() => {})}>保存</button><button aria-label="关闭工作流" disabled={pending} onClick={() => void close()}><X size={18} /></button></div></header>
    {!canvasGraph && <><div className="lc-wf-toolbar"><div className="lc-wf-tools"><select aria-label="新增节点类型" value={addType} onChange={e => setAddType(e.target.value)}>{Object.entries(NODE_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button disabled={!graph || pending || graph.nodes.length >= 20} onClick={() => { const n = newNode(addType, `${addType}-${Date.now()}`, 80, 320); change(g => ({ ...g, nodes: [...g.nodes, n] })); setSelected(n.id) }}><Plus size={15} />添加节点</button></div><div className="lc-wf-tools"><input type="file" ref={importInput} hidden accept=".json" onChange={importGraph} /><button disabled={pending} onClick={() => importInput.current?.click()}>导入流程</button><button disabled={!graph} onClick={() => download(graph)}><Download size={14} />导出</button><button aria-label="缩小工作流" onClick={() => setScale(s => Math.max(.35, s - .1))}><ZoomOut size={16} /></button><span>{Math.round(scale * 100)}%</span><button aria-label="放大工作流" onClick={() => setScale(s => Math.min(1.3, s + .1))}><ZoomIn size={16} /></button></div></div>
    {!graph ? <div className="lc-wf-empty"><p>{message || '正在读取项目工作流…'}</p><button onClick={() => setReload(n => n + 1)}><RefreshCw size={16} />重新读取</button></div> : <div className="lc-wf-main">
      <div className="lc-wf-stage"><div className="lc-wf-hint">{from ? '选择下游节点的左侧端口连接 · Esc 取消' : '拖动节点标题调整位置 · 点击两个端口连线 · 触控板或滚动条移动视图'}</div><div className="lc-wf-scroll" ref={board}><div style={{ width: width * scale, height: height * scale }}><div className="lc-wf-world" style={{ width, height, transform: `scale(${scale})` }}>
        <svg className="lc-wf-edges" width={width} height={height} aria-hidden="true">{graph.edges.map(e => {
          const a = graph.nodes.find(n => n.id === e.from), b = graph.nodes.find(n => n.id === e.to)
          if (!a || !b) return null
          return <path key={`${e.from}-${e.to}`} d={`M ${a.x + 220} ${a.y + 73} C ${a.x + 260} ${a.y + 73}, ${b.x - 40} ${b.y + 73}, ${b.x} ${b.y + 73}`} />
        })}</svg>
        {graph.nodes.map((n, index) => <article key={n.id} className="lc-wf-node" data-node={n.id} data-selected={selected === n.id} data-active={running?.activeNodeId === n.id} style={{ left: n.x, top: n.y }} onClick={() => setSelected(n.id)}>
          {n.type !== 'source' && <button className="lc-wf-port lc-wf-in" aria-label={`${NODE_TYPES[n.type]}输入 ${n.id}`} disabled={pending} onClick={e => { e.stopPropagation(); connect(n.id) }} />}
          <button className="lc-wf-node-title" aria-label={`移动${NODE_TYPES[n.type]} ${n.id}`} onPointerDown={e => startDrag(e, n)} onClick={() => setSelected(n.id)}><span>{String(index + 1).padStart(2, '0')}</span>{NODE_TYPES[n.type]}</button>
          <p>{n.type === 'source' ? n.data.product ? `${n.data.product.productName} · ${n.data.product.variantName}` : n.data.references.length ? `${n.data.references.length} 张固定参考图` : n.data.text || '图片、产品或文章素材' : n.type === 'brief' ? n.data.goal || '用一句话描述你想做什么' : n.type === 'director' ? `${n.data.directions} 个创意方向 · 先策划后生成` : n.type === 'generate' ? `${n.data.count} 张 · ${n.data.ratio}` : n.data.format === 'editable' ? '可编辑 HTML 版式' : '完整图片 · 新批次'}</p>
          <span className="lc-wf-node-foot">{running?.activeNodeId === n.id ? 'Codex 正在处理' : '点击配置'}</span>
          {n.type !== 'output' && <button className="lc-wf-port lc-wf-out" data-connecting={from === n.id} aria-label={`${NODE_TYPES[n.type]}输出 ${n.id}`} disabled={pending} onClick={e => { e.stopPropagation(); setFrom(from === n.id ? null : n.id) }} />}
        </article>)}
      </div></div></div><div className="lc-wf-stage-footer"><span>{graph.nodes.length} 个节点 · {graph.edges.length} 条连接</span><span>{errorText || '连接检查通过'}</span></div></div>
      <aside className="lc-wf-inspector" aria-label="节点配置">{node && <><div className="lc-wf-inspector-heading"><h3>{NODE_TYPES[node.type]}</h3><button aria-label="删除选中节点" disabled={pending || graph.nodes.length === 1} onClick={() => { change(g => ({ ...g, nodes: g.nodes.filter(n => n.id !== node.id), edges: g.edges.filter(e => e.from !== node.id && e.to !== node.id) })); setSelected(null) }}><Trash2 size={15} /></button></div><fieldset disabled={pending}>
        {node.type === 'source' && <><label>素材文字<textarea rows={5} value={node.data.text} maxLength={50000} onChange={e => updateData({ text: e.target.value })} placeholder="粘贴文章摘要、产品资料…" /></label><button onClick={() => { const refs = canvasImageReferences(window.__cowartEditor); if (!refs.length) { setMessage('先回画布选中图片，再打开工作流引用。'); return }; updateData({ references: refs, product: null }) }}>引用画布选中图片</button><button disabled={!productContext} onClick={() => updateData({ product: productContext.selection, references: [] })}>{productContext ? `使用 ${productContext.selection.productName} · ${productContext.selection.variantName}` : '先在产品架选择产品'}</button><p>{node.data.references.map(r => r.name).join('、') || (node.data.product ? `${node.data.product.productName} · ${node.data.product.variantName}` : '未引用产品或图片；可以只用文字。')}</p><button onClick={() => updateData({ references: [], product: null })}>清除图片引用</button></>}
        {node.type === 'brief' && <><label>设计需求<textarea aria-label="设计需求" rows={4} maxLength={50000} value={node.data.goal} onChange={e => updateData({ goal: e.target.value })} placeholder="例如：为 S70 做一组高级高尔夫海报" /></label><label>用途与受众<input value={node.data.audience} maxLength={1000} onChange={e => updateData({ audience: e.target.value })} placeholder="选填，未填时由导演提出合理假设" /></label><label>外部提示词 / 风格要求<textarea rows={4} maxLength={50000} value={node.data.style} onChange={e => updateData({ style: e.target.value })} placeholder="可直接粘贴；只作为视觉创作要求" /></label></>}
        {node.type === 'director' && <><p>理解目的，提出不同的视觉概念，并给出构图、配色、文案与推荐理由。不会在策划阶段生图。</p><label>候选方向<select value={node.data.directions} onChange={e => updateData({ directions: Number(e.target.value) })}>{[2, 3, 4].map(n => <option key={n} value={n}>{n} 个</option>)}</select></label><label>必须保留 / 避免<textarea rows={5} value={node.data.note} maxLength={50000} onChange={e => updateData({ note: e.target.value })} placeholder="例如：产品比例不可改变；避免霓虹与堆砌装饰" /></label></>}
        {node.type === 'generate' && <><label>数量<input type="number" min="1" max="12" value={node.data.count} onChange={e => updateData({ count: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })} /></label><label>画面比例<select value={node.data.ratio} onChange={e => updateData({ ratio: e.target.value })}>{['9:16', '1:1', '16:9', '4:5', '3:2', '3:4'].map(r => <option key={r}>{r}</option>)}</select></label><p>选定方案后才交给 Codex 生图。沿用已授权的模型，不静默切换付费 API。</p></>}
        {node.type === 'output' && <><label>交付方式<select value={node.data.format} onChange={e => updateData({ format: e.target.value })}><option value="editable">可编辑 HTML 版式</option><option value="bitmap">完整图片</option></select></label><p>{node.data.format === 'editable' ? '图像素材与文字分开组织。可在画布的 HTML 编辑入口调整；不是 PSD 原生图层。' : '由模型绘制完整海报。文字属于图片，不能当作独立文字层修改。'}</p><p>原作保留，新结果作为新版本放到空白位置。</p></>}
      </fieldset><h4>相关连接</h4>{graph.edges.filter(e => e.from === node.id || e.to === node.id).map(e => <div className="lc-wf-edge-item" key={`${e.from}-${e.to}`}><span>{NODE_TYPES[graph.nodes.find(n => n.id === e.from)?.type]} → {NODE_TYPES[graph.nodes.find(n => n.id === e.to)?.type]}</span><button aria-label={`断开 ${e.from} 到 ${e.to}`} disabled={pending} onClick={() => change(g => ({ ...g, edges: g.edges.filter(item => item !== e) }))}><X size={13} /></button></div>)}</>}
      {!node && <p>点击一个节点，编辑它的输入和参数。</p>}</aside>
    </div>}</>}
    <section className="lc-wf-runs" aria-label="方案与运行记录">{runs.length === 0 ? <p>先让设计导演给出方案，再选择你喜欢的方向。没有模拟进度，也不会自动消耗生图额度。</p> : runs.toReversed().slice(0, 6).map(run => <div className="lc-wf-run" key={run.id}><div className="lc-wf-run-title"><strong>{run.mode === 'plan' ? '设计策划' : run.concept?.title || '作品生产'}</strong><span data-status={run.status}>{RUN_LABELS[run.status]}</span><small>{new Date(run.createdAt).toLocaleString()}</small><button onClick={() => setPreview(run)}>查看任务</button>{active(run) && <button onClick={() => void abandon(run)} disabled={pending}>结束记录</button>}{run.status === 'complete' && <button onClick={() => void focusRun(run)}><Check size={14} />查看作品</button>}</div>{run.message && <p>{run.message}</p>}{run.status === 'awaiting_approval' && <div className="lc-wf-concepts">{run.concepts.map((c, i) => <article key={c.id}><span>{i === 0 ? '推荐方向' : `方向 ${i + 1}`}</span><h4>{c.title}</h4><p>{c.idea}</p><details><summary>构图与设计说明</summary><p>{c.composition}</p><p>配色：{c.palette}</p><p>文案：{c.copy}</p><p>保留：{c.preservation}</p><p>注意：{c.risks}</p></details><button disabled={pending || Boolean(running)} onClick={() => void prepare('produce', run.id, c.id)}>采用此方案 <ArrowRight size={14} /></button></article>)}</div>}</div>)}</section>
    <footer className="lc-wf-footer"><div><p role="status">{message || '流程保存在当前项目，可导出并重复使用。'}</p><small>{canSend ? '由当前 Codex 对话执行 · 状态以回执为准' : '浏览器负责编辑流程；执行需复制任务到 Codex。'}</small></div><button className="lc-wf-primary" disabled={!graph || pending || Boolean(running) || Boolean(errorText)} onClick={() => void prepare()}>{pending ? '正在处理…' : '准备设计方案'}<ArrowRight size={16} /></button></footer>
    {preview && <div className="lc-wf-preview" role="dialog" aria-label="任务交接"><header><h3>交给 Codex 执行</h3><button aria-label="关闭任务预览" onClick={() => setPreview(null)}><X size={18} /></button></header><p>{preview.mode === 'plan' ? '只分析设计，不生成图片。' : '执行选定方案，将调用图像生成工具。'}请勿在多个对话重复执行同一任务。</p><textarea readOnly aria-label="完整工作流任务" value={preview.prompt} /><div><button disabled={pending} onClick={() => void deliver(preview, true)}><Copy size={15} />复制完整任务</button>{canSend && <button className="lc-wf-primary" disabled={pending || runs.find(r => r.id === preview.id)?.status !== 'prepared'} onClick={() => void deliver(preview)}><Send size={15} />发送到 Codex</button>}</div></div>}
  </section>
}
