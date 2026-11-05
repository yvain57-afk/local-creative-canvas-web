function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function isCowartFocusRequest(request) {
  return Boolean(
    request &&
    typeof request === 'object' &&
    request.version === 1 &&
    nonEmptyString(request.requestId) &&
    nonEmptyString(request.pageId) &&
    Array.isArray(request.shapeIds) &&
    request.shapeIds.length > 0 &&
    request.shapeIds.every(nonEmptyString) &&
    request.bounds &&
    Number.isFinite(request.bounds.x) &&
    Number.isFinite(request.bounds.y) &&
    Number.isFinite(request.bounds.width) &&
    request.bounds.width > 0 &&
    Number.isFinite(request.bounds.height) &&
    request.bounds.height > 0
  )
}

export function applyCowartFocusRequest(editor, request, lastRequestId) {
  if (!isCowartFocusRequest(request)) {
    return { applied: false, requestId: lastRequestId ?? null, reason: 'invalid' }
  }
  if (request.requestId === lastRequestId) {
    return { applied: false, requestId: lastRequestId, reason: 'already-applied' }
  }
  if (!editor.getPage(request.pageId)) {
    return { applied: false, requestId: lastRequestId ?? null, reason: 'page-unavailable' }
  }
  if (request.shapeIds.some((shapeId) => !editor.getShape(shapeId))) {
    return { applied: false, requestId: lastRequestId ?? null, reason: 'shapes-unavailable' }
  }

  editor.setCurrentPage(request.pageId)
  editor.setSelectedShapes(request.shapeIds)
  editor.zoomToBounds(
    {
      x: request.bounds.x,
      y: request.bounds.y,
      w: request.bounds.width,
      h: request.bounds.height
    },
    { animation: { duration: 220 }, force: true }
  )
  return { applied: true, requestId: request.requestId, reason: null }
}
