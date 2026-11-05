import assert from "node:assert/strict";
import test from "node:test";

test("a batch uses deterministic row and column coordinates", async () => {
  const module = await import("../mcp/lib/batch-layout.mjs").catch(() => null);
  assert.ok(module?.planBatchLayout, "planBatchLayout must be implemented");
  const input = {
    itemCount: 5,
    columns: 3,
    origin: { x: 100, y: 200 },
    itemSize: { width: 300, height: 400 },
    gap: { x: 24, y: 32 },
  };

  const first = module.planBatchLayout(input);
  const second = module.planBatchLayout(input);

  assert.deepEqual(first, second);
  assert.deepEqual(
    first.items.map(({ index, row, column, x, y }) => ({ index, row, column, x, y })),
    [
      { index: 0, row: 0, column: 0, x: 100, y: 200 },
      { index: 1, row: 0, column: 1, x: 424, y: 200 },
      { index: 2, row: 0, column: 2, x: 748, y: 200 },
      { index: 3, row: 1, column: 0, x: 100, y: 632 },
      { index: 4, row: 1, column: 1, x: 424, y: 632 },
    ],
  );
  assert.deepEqual(first.bounds, { x: 100, y: 200, width: 948, height: 832 });
});

test("a batch can derive one shared origin from a canvas anchor", async () => {
  const { planBatchLayout } = await import("../mcp/lib/batch-layout.mjs");

  const result = planBatchLayout({
    itemCount: 2,
    columns: 2,
    anchor: { x: 50, y: 100, width: 200, height: 300 },
    placement: "right",
    margin: 40,
    itemSize: { width: 120, height: 180 },
    gap: { x: 20, y: 20 },
  });

  assert.deepEqual(result.items.map(({ x, y }) => ({ x, y })), [
    { x: 290, y: 100 },
    { x: 430, y: 100 },
  ]);
  assert.deepEqual(result.bounds, { x: 290, y: 100, width: 260, height: 180 });
});

test("left and below placement use the actual item count when columns are wider than the batch", async () => {
  const { planBatchLayout } = await import("../mcp/lib/batch-layout.mjs");
  const base = {
    itemCount: 2,
    columns: 5,
    anchor: { x: 100, y: 100, width: 50, height: 50 },
    margin: 20,
    itemSize: { width: 100, height: 200 },
    gap: { x: 10, y: 10 },
  };

  assert.deepEqual(planBatchLayout({ ...base, placement: "left" }).bounds, {
    x: -130,
    y: 100,
    width: 210,
    height: 200,
  });
  assert.deepEqual(planBatchLayout({ ...base, placement: "below" }).bounds, {
    x: 100,
    y: 170,
    width: 210,
    height: 200,
  });
});

test("invalid batch geometry is rejected before canvas records are created", async () => {
  const { planBatchLayout } = await import("../mcp/lib/batch-layout.mjs");
  const base = {
    itemCount: 2,
    columns: 2,
    origin: { x: 0, y: 0 },
    itemSize: { width: 120, height: 180 },
    gap: { x: 20, y: 20 },
  };

  assert.throws(
    () => planBatchLayout({ ...base, itemCount: 0 }),
    /itemCount must be a positive integer/,
  );
  assert.throws(
    () => planBatchLayout({ ...base, columns: 0 }),
    /columns must be a positive integer/,
  );
  assert.throws(
    () => planBatchLayout({ ...base, gap: { x: -1, y: 20 } }),
    /gap.x must be a non-negative number/,
  );
  assert.throws(
    () => planBatchLayout({ ...base, itemCount: 201 }),
    /itemCount must be at most 200/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      anchor: { x: 0, y: 0, width: 100, height: 100 },
    }),
    /origin and anchor cannot both be provided/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      itemSize: { width: Number.MAX_VALUE, height: 180 },
      gap: { x: Number.MAX_VALUE, y: 20 },
    }),
    /batch layout produced non-finite geometry/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      origin: { x: Number.MAX_VALUE, y: 0 },
    }),
    /batch layout must stay within 10000000 canvas units/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      origin: { x: 9_999_950, y: 0 },
    }),
    /batch layout must stay within 10000000 canvas units/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      origin: { x: 1, y: 0 },
      itemSize: { width: Number.MIN_VALUE, height: 180 },
      gap: { x: 0, y: 20 },
    }),
    /batch layout must produce distinct item positions/,
  );
  assert.throws(
    () => planBatchLayout({
      ...base,
      itemCount: 10,
      columns: 10,
      origin: { x: 1_048_575.9999999998, y: 0 },
      itemSize: { width: 1e-10, height: 180 },
      gap: { x: 0, y: 20 },
    }),
    /batch layout must produce distinct item positions/,
  );
});
