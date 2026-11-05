// Called inside the canvas delivery transaction: concurrent insertions see the
// latest occupied bounds, including user-moved and rotated existing pictures.
export function nextWebImageOrigin({ occupied, groupId, index, columns = 4, width, height, fallback = { x: 0, y: 0 }, gap = 40 }) {
  if (typeof groupId !== 'string' || !groupId || groupId.length > 120 || !Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(columns) || columns < 1) throw new Error('无效的图片排列信息')
  const group = occupied.filter(b => b.groupId === groupId)
  const row = Math.floor(index / columns)
  const rowItems = group.filter(b => Math.floor(b.index / columns) === row)
  let x, y
  if (rowItems.length) {
    x = Math.max(...rowItems.map(b => b.x + b.width)) + gap
    y = Math.min(...rowItems.map(b => b.y))
  } else if (group.length) {
    x = Math.min(...group.map(b => b.x))
    y = Math.max(...group.map(b => b.y + b.height)) + gap
  } else {
    x = occupied.length ? Math.min(...occupied.map(b => b.x)) : fallback.x
    y = occupied.length ? Math.max(...occupied.map(b => b.y + b.height)) + gap * 2 : fallback.y
  }
  const overlaps = b => x < b.x + b.width + gap / 2 && x + width + gap / 2 > b.x && y < b.y + b.height + gap / 2 && y + height + gap / 2 > b.y
  // A user can move another object into a future slot while generation runs.
  // Stay on this row and skip the obstruction rather than splitting the series.
  let obstructions = occupied.filter(overlaps)
  while (obstructions.length) {
    x = Math.max(...obstructions.map(b => b.x + b.width)) + gap
    obstructions = occupied.filter(overlaps)
  }
  return { x, y }
}
