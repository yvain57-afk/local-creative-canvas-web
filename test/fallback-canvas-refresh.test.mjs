import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  buildCanvasEventsUrl,
  createFallbackCanvasRefreshController,
} from "../src/runtime/fallbackCanvasRefresh.js";

function createManualTimer() {
  const callbacks = new Map();
  let nextId = 1;
  return {
    callbacks,
    clearTimeout(id) {
      callbacks.delete(id);
    },
    setTimeout(callback) {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

test("a fallback event stays pending while local changes are unsafe and applies once clean", async () => {
  let safe = false;
  let fullReads = 0;
  let applies = 0;
  const timer = createManualTimer();
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      fullReads += 1;
      return { snapshot: { valid: true } };
    },
    applyFullState() {
      applies += 1;
      return true;
    },
    canApplyRemote: () => safe,
    timer,
  });

  const blockedResult = await controller.notify();

  assert.equal(blockedResult, false);
  assert.equal(fullReads, 0);
  assert.equal(applies, 0);
  assert.equal(controller.getDebugState().pending, true);
  assert.equal(timer.callbacks.size, 1);

  safe = true;
  const appliedResult = await controller.retryPending();

  assert.equal(appliedResult, true);
  assert.equal(fullReads, 1);
  assert.equal(applies, 1);
  assert.equal(controller.getDebugState().pending, false);
  assert.equal(timer.callbacks.size, 0);
  controller.dispose();
});

test("an event arriving during a full load remains pending for one later refresh", async () => {
  const firstLoad = deferred();
  let fullReads = 0;
  let applies = 0;
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      fullReads += 1;
      if (fullReads === 1) return firstLoad.promise;
      return { sequence: fullReads };
    },
    applyFullState() {
      applies += 1;
      return true;
    },
    canApplyRemote: () => true,
    timer: createManualTimer(),
  });

  const firstAttempt = controller.notify();
  await Promise.resolve();
  const secondAttempt = controller.notify();
  firstLoad.resolve({ sequence: 1 });
  await Promise.all([firstAttempt, secondAttempt]);

  assert.equal(fullReads, 1);
  assert.equal(applies, 0);
  assert.equal(controller.getDebugState().pending, true);

  const retryResult = await controller.retryPending();

  assert.equal(retryResult, true);
  assert.equal(fullReads, 2);
  assert.equal(applies, 1);
  assert.equal(controller.getDebugState().pending, false);
  controller.dispose();
});

test("a local edit invalidates an in-flight full load even if saving finishes before it resolves", async () => {
  const firstLoad = deferred();
  let safe = true;
  let fullReads = 0;
  let applies = 0;
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      fullReads += 1;
      if (fullReads === 1) return firstLoad.promise;
      return { sequence: fullReads };
    },
    applyFullState() {
      applies += 1;
      return true;
    },
    canApplyRemote: () => safe,
    timer: createManualTimer(),
  });

  const firstAttempt = controller.notify();
  await Promise.resolve();
  safe = false;
  controller.markLocalChange();
  safe = true;
  firstLoad.resolve({ sequence: 1 });
  const staleResult = await firstAttempt;

  assert.equal(staleResult, false);
  assert.equal(applies, 0);
  assert.equal(controller.getDebugState().pending, true);

  const retryResult = await controller.retryPending();

  assert.equal(retryResult, true);
  assert.equal(fullReads, 2);
  assert.equal(applies, 1);
  assert.equal(controller.getDebugState().pending, false);
  controller.dispose();
});

test("a load failure stays pending even when the diagnostic callback throws", async () => {
  let fullReads = 0;
  let applies = 0;
  const timer = createManualTimer();
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      fullReads += 1;
      if (fullReads === 1) throw new Error("temporary full-state failure");
      return { snapshot: { valid: true } };
    },
    applyFullState() {
      applies += 1;
      return true;
    },
    canApplyRemote: () => true,
    onError() {
      throw new Error("logger unavailable");
    },
    timer,
  });

  const failedResult = await controller.notify();

  assert.equal(failedResult, false);
  assert.equal(controller.getDebugState().pending, true);
  assert.equal(timer.callbacks.size, 1);

  const retryResult = await controller.retryPending();

  assert.equal(retryResult, true);
  assert.equal(fullReads, 2);
  assert.equal(applies, 1);
  assert.equal(controller.getDebugState().pending, false);
  controller.dispose();
});

test("a rejected remote snapshot remains pending until a later snapshot is accepted", async () => {
  let applies = 0;
  const timer = createManualTimer();
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      return { sequence: applies + 1 };
    },
    applyFullState() {
      applies += 1;
      return applies > 1;
    },
    canApplyRemote: () => true,
    timer,
  });

  const rejectedResult = await controller.notify();

  assert.equal(rejectedResult, false);
  assert.equal(controller.getDebugState().pending, true);
  assert.equal(timer.callbacks.size, 1);

  const acceptedResult = await controller.retryPending();

  assert.equal(acceptedResult, true);
  assert.equal(applies, 2);
  assert.equal(controller.getDebugState().pending, false);
  assert.equal(timer.callbacks.size, 0);
  controller.dispose();
});

test("dispose prevents a deferred full load from applying late and clears retry timers", async () => {
  const load = deferred();
  let applies = 0;
  const timer = createManualTimer();
  const controller = createFallbackCanvasRefreshController({
    async loadFullState() {
      return load.promise;
    },
    applyFullState() {
      applies += 1;
      return true;
    },
    canApplyRemote: () => true,
    timer,
  });

  const pendingAttempt = controller.notify();
  await Promise.resolve();
  controller.dispose();
  load.resolve({ snapshot: { valid: true } });
  const result = await pendingAttempt;

  assert.equal(result, false);
  assert.equal(applies, 0);
  assert.equal(timer.callbacks.size, 0);
  assert.equal(controller.getDebugState().disposed, true);
});

test("the canvas events URL carries only a valid initial content revision", () => {
  assert.equal(
    buildCanvasEventsUrl({ version: 1, revision: 7, state: "clean", updatedAt: null }),
    "/api/canvas-events?knownRevision=7",
  );
  assert.equal(buildCanvasEventsUrl(null), "/api/canvas-events");
  assert.equal(
    buildCanvasEventsUrl({ revision: -1 }),
    "/api/canvas-events",
  );
});

test("App wires browser events through the pending refresh controller and disposes it", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");

  assert.match(source, /buildCanvasEventsUrl/);
  assert.match(source, /createFallbackCanvasRefreshController/);
  assert.match(
    source,
    /new window\.EventSource\(buildCanvasEventsUrl\(contentRevision\)\)/,
  );
  assert.match(source, /canvas-changed'[\s\S]*?fallbackRefreshController\.notify\(\)/);
  assert.match(source, /fallbackRefreshController\?\.retryPending\(\)/);
  assert.match(source, /fallbackRefreshController\?\.markLocalChange\(\)/);
  assert.match(source, /fallbackRefreshController\?\.dispose\(\)/);
  assert.match(source, /return result\.accepted/);
});

test("the repository check script validates both fallback revision modules", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.match(
    packageJson.scripts.check,
    /node --check \.\/mcp\/lib\/canvas-revision-broadcaster\.mjs/,
  );
  assert.match(
    packageJson.scripts.check,
    /node --check \.\/src\/runtime\/fallbackCanvasRefresh\.js/,
  );
});
