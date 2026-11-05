export function planSelectedImageGrid(bounds, columns = 4, gap = 40) {
  if (!bounds.length) return []
  const x = Math.min(...bounds.map(b => b.x)), cellWidth = Math.max(...bounds.map(b => b.width))
  let y = Math.min(...bounds.map(b => b.y)), rowHeight = 0
  return bounds.map((b, index) => {
    if (index && index % columns === 0) { y += rowHeight + gap; rowHeight = 0 }
    rowHeight = Math.max(rowHeight, b.height)
    return { x: x + (index % columns) * (cellWidth + gap), y }
  })
}

export function arrangeSelectedImages(editor) {
  const shapes = editor.getSelectedShapes().filter(s => s.type === 'image' && !editor.isShapeOrAncestorLocked(s))
    .sort((a, b) => String(a.index).localeCompare(String(b.index)) || a.id.localeCompare(b.id))
  if (shapes.length < 2) return
  const bounds = shapes.map(s => editor.getShapePageBounds(s))
  if (bounds.some(b => !b)) throw new Error('图片位置暂时不可用，请稍后重试')
  const positions = planSelectedImageGrid(bounds)
  const changes = shapes.map((shape, i) => {
    const origin = editor.getShapePageTransform(shape).point()
    const local = editor.getPointInParentSpace(shape, { x: origin.x + positions[i].x - bounds[i].x, y: origin.y + positions[i].y - bounds[i].y })
    return { id: shape.id, type: shape.type, x: local.x, y: local.y }
  })
  editor.markHistoryStoppingPoint('arrange-images')
  editor.updateShapes(changes)
}
