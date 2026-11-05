import assert from "node:assert/strict";
import test from "node:test";
import { createCanvasSaveController } from "../src/runtime/canvasSaveController.js";

function timerHarness() {
  const callbacks = new Map();
  let id = 0;
  return {
    callbacks,
    setTimeout(callback) { callbacks.set(++id, callback); return id; },
    clearTimeout(handle) { callbacks.delete(handle); },
  };
}

test("a failed save retains dirty changes and deletion acknowledgements without a retry loop", async () => {
  const timer = timerHarness();
  let fail = true;
  const writes = [];
  const controller = createCanvasSaveController({
    timer,
    readSnapshot: () => ({ store: { draft: "kept" } }),
    writeSnapshot: async (snapshot, options) => {
      writes.push({ snapshot, options });
      if (fail) throw new Error("offline");
      return { ok: true, revision: 2 };
    },
  });
  controller.markChanged({ acknowledgedImageShapeDeletes: ["shape:removed"] });
  assert.equal(await controller.flush(), false);
  assert.equal(controller.getState().dirty, true);
  assert.equal(controller.getState().status, "error");
  assert.equal(timer.callbacks.size, 0);
  controller.markChanged();
  assert.equal(timer.callbacks.size, 0, "editing after an error does not restart an unbounded save loop");
  fail = false;
  assert.equal(await controller.flush(), true);
  assert.deepEqual(writes[1].options.acknowledgedImageShapeDeletes, ["shape:removed"]);
  assert.equal(controller.getState().dirty, false);
  assert.equal(controller.getState().status, "saved");
});

test("changes arriving during a save are serialized and the latest snapshot is saved", async () => {
  let current = { store: { value: 1 } };
  let resolveFirst;
  const gate = new Promise((resolve) => { resolveFirst = resolve; });
  const writes = [];
  const controller = createCanvasSaveController({
    timer: timerHarness(),
    readSnapshot: () => current,
    writeSnapshot: async (snapshot) => {
      writes.push(snapshot);
      if (writes.length === 1) await gate;
      return { ok: true };
    },
  });
  controller.markChanged();
  const save = controller.flush();
  await Promise.resolve();
  current = { store: { value: 2 } };
  controller.markChanged();
  assert.equal(controller.flush(), save);
  resolveFirst();
  assert.equal(await save, true);
  assert.deepEqual(writes.map((entry) => entry.store.value), [1, 2]);
  assert.equal(controller.getState().dirty, false);
});

test("an explicit refused save is an error and a no-op save never reports new persistence", async () => {
  const controller = createCanvasSaveController({
    timer: timerHarness(),
    readSnapshot: () => ({ store: {} }),
    writeSnapshot: async () => ({ ok: false, message: "write refused" }),
  });
  assert.equal(await controller.flush(), true);
  assert.equal(controller.getState().status, "ready");
  controller.markChanged();
  assert.equal(await controller.flush(), false);
  assert.equal(controller.getState().dirty, true);
});

test("a repeated deletion during an in-flight write remains acknowledged for the next save", async () => {
  let resolveFirst;
  const gate = new Promise((resolve) => { resolveFirst = resolve; });
  const writes = [];
  const controller = createCanvasSaveController({
    timer: timerHarness(),
    readSnapshot: () => ({ store: {} }),
    writeSnapshot: async (_snapshot, options) => {
      writes.push(options.acknowledgedImageShapeDeletes);
      if (writes.length === 1) await gate;
      return { ok: true };
    },
  });
  controller.markChanged({ acknowledgedImageShapeDeletes: ["shape:a"] });
  const saving = controller.flush();
  await Promise.resolve();
  controller.markChanged({ acknowledgedImageShapeDeletes: ["shape:a", "shape:b"] });
  resolveFirst();
  await saving;
  assert.deepEqual(writes, [["shape:a"], ["shape:a", "shape:b"]]);
});

test("disposing cancels scheduled writes and never silently clears dirty state", async () => {
  const timer = timerHarness();
  let writes = 0;
  const controller = createCanvasSaveController({
    timer,
    readSnapshot: () => ({ store: {} }),
    writeSnapshot: async () => { writes += 1; return { ok: true }; },
  });
  controller.markChanged();
  controller.dispose();
  assert.equal(timer.callbacks.size, 0);
  assert.equal(controller.getState().dirty, true);
  assert.equal(await controller.flush(), false);
  assert.equal(writes, 0);
});
