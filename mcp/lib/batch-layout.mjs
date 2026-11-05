const MAX_BATCH_ITEMS = 200;
const MAX_CANVAS_COORDINATE = 10_000_000;

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return value;
}

function finiteNumber(value, label, { positive = false, nonNegative = false } = {}) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (positive && value <= 0) ||
    (nonNegative && value < 0)
  ) {
    const qualifier = positive ? "positive" : nonNegative ? "non-negative" : "finite";
    throw new Error(`${label} must be a ${qualifier} number.`);
  }
  return value;
}

function validateBatchGeometry({ itemCount, columns, origin, anchor, placement, margin, itemSize, gap }) {
  positiveInteger(itemCount, "itemCount");
  if (itemCount > MAX_BATCH_ITEMS) {
    throw new Error(`itemCount must be at most ${MAX_BATCH_ITEMS}.`);
  }
  positiveInteger(columns, "columns");
  finiteNumber(itemSize?.width, "itemSize.width", { positive: true });
  finiteNumber(itemSize?.height, "itemSize.height", { positive: true });
  finiteNumber(gap?.x, "gap.x", { nonNegative: true });
  finiteNumber(gap?.y, "gap.y", { nonNegative: true });
  finiteNumber(margin, "margin", { nonNegative: true });
  if (origin && anchor) {
    throw new Error("origin and anchor cannot both be provided.");
  }
  if (origin) {
    finiteNumber(origin.x, "origin.x");
    finiteNumber(origin.y, "origin.y");
  } else if (anchor) {
    finiteNumber(anchor.x, "anchor.x");
    finiteNumber(anchor.y, "anchor.y");
    finiteNumber(anchor.width, "anchor.width", { nonNegative: true });
    finiteNumber(anchor.height, "anchor.height", { nonNegative: true });
  }
  if (!new Set(["right", "left", "below"]).has(placement)) {
    throw new Error("placement must be right, left, or below.");
  }
}

function resolveOrigin({ origin, anchor, placement, margin, groupWidth }) {
  if (origin) return origin;
  if (!anchor) return { x: 0, y: 0 };
  if (placement === "left") {
    return { x: anchor.x - groupWidth - margin, y: anchor.y };
  }
  if (placement === "below") {
    return { x: anchor.x, y: anchor.y + anchor.height + margin };
  }
  return { x: anchor.x + anchor.width + margin, y: anchor.y };
}

export function planBatchLayout({
  itemCount,
  columns,
  origin,
  anchor,
  placement = "right",
  margin = 40,
  itemSize,
  gap,
}) {
  validateBatchGeometry({ itemCount, columns, origin, anchor, placement, margin, itemSize, gap });
  const usedColumns = Math.min(itemCount, columns);
  const rows = Math.ceil(itemCount / columns);
  const groupWidth = usedColumns * itemSize.width + Math.max(0, usedColumns - 1) * gap.x;
  const groupHeight = rows * itemSize.height + Math.max(0, rows - 1) * gap.y;
  if (!Number.isFinite(groupWidth) || !Number.isFinite(groupHeight)) {
    throw new Error("batch layout produced non-finite geometry.");
  }
  const resolvedOrigin = resolveOrigin({
    origin,
    anchor,
    placement,
    margin,
    groupWidth,
  });
  const items = Array.from({ length: itemCount }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    return {
      index,
      row,
      column,
      x: resolvedOrigin.x + column * (itemSize.width + gap.x),
      y: resolvedOrigin.y + row * (itemSize.height + gap.y),
      width: itemSize.width,
      height: itemSize.height,
    };
  });
  const boundsRight = resolvedOrigin.x + groupWidth;
  const boundsBottom = resolvedOrigin.y + groupHeight;
  const geometryValues = [
    resolvedOrigin.x,
    resolvedOrigin.y,
    groupWidth,
    groupHeight,
    boundsRight,
    boundsBottom,
    ...items.flatMap((item) => [
      item.x,
      item.y,
      item.x + item.width,
      item.y + item.height,
    ]),
  ];
  if (geometryValues.some((value) => !Number.isFinite(value))) {
    throw new Error("batch layout produced non-finite geometry.");
  }
  if (geometryValues.some((value) => Math.abs(value) > MAX_CANVAS_COORDINATE)) {
    throw new Error(
      `batch layout must stay within ${MAX_CANVAS_COORDINATE} canvas units.`,
    );
  }
  if (new Set(items.map((item) => `${item.x}:${item.y}`)).size !== items.length) {
    throw new Error("batch layout must produce distinct item positions.");
  }
  if (
    (usedColumns > 1 && resolvedOrigin.x + itemSize.width + gap.x === resolvedOrigin.x) ||
    (rows > 1 && resolvedOrigin.y + itemSize.height + gap.y === resolvedOrigin.y)
  ) {
    throw new Error("batch layout must produce distinct item positions.");
  }

  return {
    items,
    bounds: {
      x: resolvedOrigin.x,
      y: resolvedOrigin.y,
      width: groupWidth,
      height: groupHeight,
    },
  };
}
