import { applyCowartFocusRequest, isCowartFocusRequest } from '../canvasFocus.js'

export function createDeliveryPresenter({ editor, sessionId, canApply, decodeAsset, acknowledge, onState, layoutEpoch = () => 0, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), openedAt = Date.now() }) {
  let pending = null, running = false, disposed = false
  const displayed = new Set()
  async function show(manual = false) {
    const request = pending
    if (!request || running || disposed || (!manual && displayed.has(request.requestId))) return false
    if (!canApply()) { onState({ presentationState: 'pending', presentationMessage: '已保存 · 等待当前修改保存' }); return false }
    if (!manual && (request.originSessionId !== sessionId || Date.parse(request.createdAt) < openedAt || editor.getCurrentPageId() !== request.pageId || editor.getEditingShapeId?.() || editor.getInstanceState?.().isDragging)) return false
    if (!editor.getPage(request.pageId) || request.shapeIds.some(id => !editor.getShape(id))) return false
    running = true
    const epoch = layoutEpoch()
    const isCurrent = () => !disposed && pending?.requestId === request.requestId
    let targets = []
    const canPublish = () => isCurrent() && canApply() && layoutEpoch() === epoch && targets.every(target => {
      const shape = editor.getShape(target.id)
      if (!shape || shape.type !== target.type) return false
      if (target.type !== 'image') return true
      const asset = editor.getAsset(shape.props.assetId)
      return Boolean(asset) && shape.props.assetId === target.assetId && asset.props?.src === target.src && asset.meta?.localCreative?.delivery?.contentSha256 === target.contentSha256
    })
    try {
      targets = request.shapeIds.map(id => {
        const shape = editor.getShape(id)
        if (shape.type !== 'image') return { id, type: shape.type }
        const asset = editor.getAsset(shape.props.assetId)
        if (!asset) throw new Error('作品资源暂时不可用')
        return { id, type: shape.type, assetId: shape.props.assetId, src: asset.props?.src, contentSha256: asset.meta?.localCreative?.delivery?.contentSha256, asset }
      })
      for (const target of targets) {
        if (!canPublish()) return false
        if (target.type === 'image') await decodeAsset(target.asset)
      }
      if (!canPublish()) return false
      if (!manual && (editor.getCurrentPageId() !== request.pageId || editor.getEditingShapeId?.() || editor.getInstanceState?.().isDragging)) return false
      const actual = editor.getShapesPageBounds(request.shapeIds)
      if (!actual) throw new Error('作品位置暂时不可用')
      const focus = { ...request, bounds: { x: actual.x, y: actual.y, width: actual.w, height: actual.h } }
      const applied = applyCowartFocusRequest(editor, focus, null)
      if (!applied.applied) return false
      await wait(260)
      if (!canPublish() || editor.getCurrentPageId() !== request.pageId) return false
      const current = editor.getShapesPageBounds(request.shapeIds)
      if (!current || ['x','y','w','h'].some(key => current[key] !== actual[key])) return false
      const view = editor.getViewportPageBounds()
      const overlap = Math.max(0, Math.min(actual.x + actual.w, view.x + view.w) - Math.max(actual.x, view.x)) * Math.max(0, Math.min(actual.y + actual.h, view.y + view.h) - Math.max(actual.y, view.y))
      if (overlap < actual.w * actual.h * 0.9) throw new Error('作品尚未完整进入视野，请重试定位')
      const assetBindings = targets.filter(t => t.type === 'image').map(t => ({ shapeId: t.id, assetId: t.assetId, assetUrl: t.src, contentSha256: t.contentSha256 }))
      if (request.operationId) await acknowledge({ requestId: request.requestId, operationId: request.operationId, sessionId, shapeIds: request.shapeIds, assetBindings })
      if (!canPublish() || editor.getCurrentPageId() !== request.pageId) return false
      displayed.add(request.requestId)
      onState({ presentationState: 'displayed', presentationMessage: '已保存 · 已在画布显示' })
      return true
    } catch (error) {
      if (!isCurrent()) return false
      onState({ presentationState: 'focus_failed', presentationMessage: `已保存 · 定位待恢复：${error.message}` })
      return false
    } finally { running = false; if (!disposed && pending?.requestId !== request.requestId) void show() }
  }
  return {
    offer(request) {
      if (!isCowartFocusRequest(request)) return
      pending = request
      if (!displayed.has(request.requestId)) onState({ presentationState: 'pending', presentationMessage: '已保存 · 有结果待查看' })
      void show()
    },
    retry: () => show(), locate: () => show(true),
    dispose() { disposed = true; pending = null },
  }
}
