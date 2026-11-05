export function pageIdForRecord(store, id) {
  const seen = new Set();
  for (let record = store[id]; record && !seen.has(record.id); record = store[record.parentId]) {
    if (record.typeName === 'page') return record.id;
    seen.add(record.id);
  }
  return null;
}

export function shapePageBounds(store, shape) {
  if (!shape || shape.typeName !== 'shape') throw new Error('Missing shape geometry.');
  const w = Number(shape.props?.w) || 1, h = Number(shape.props?.h) || 1;
  let points = [[0, 0], [w, 0], [w, h], [0, h]];
  const seen = new Set();
  for (let record = shape; record?.typeName === 'shape'; record = store[record.parentId]) {
    if (seen.has(record.id)) throw new Error('Cyclic canvas parent geometry.');
    seen.add(record.id);
    const cos = Math.cos(record.rotation || 0), sin = Math.sin(record.rotation || 0);
    points = points.map(([x, y]) => [x * cos - y * sin + (record.x || 0), x * sin + y * cos + (record.y || 0)]);
  }
  const x = Math.min(...points.map(p => p[0])), y = Math.min(...points.map(p => p[1]));
  return { x, y, width: Math.max(...points.map(p => p[0])) - x, height: Math.max(...points.map(p => p[1])) - y };
}

export function recordsPageBounds(store, ids) {
  const b = ids.map(id => shapePageBounds(store, store[id]));
  const x = Math.min(...b.map(v => v.x)), y = Math.min(...b.map(v => v.y));
  return { x, y, width: Math.max(...b.map(v => v.x + v.width)) - x, height: Math.max(...b.map(v => v.y + v.height)) - y };
}

export function viewOrigin(viewState) {
  const c = viewState?.camera;
  if (!c || !Number.isFinite(c.z) || c.z <= 0) return { x: 0, y: 0 };
  return { x: -c.x + 80 / c.z, y: -c.y + 80 / c.z };
}
