import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";

import { createCanvasRevisionBroadcaster } from "../mcp/lib/canvas-revision-broadcaster.mjs";

const storageWorkerUrl = new URL(
  "./fixtures/canvas-revision-broadcaster-worker.mjs",
  import.meta.url,
);

function inertTimer() {
  return {
    setInterval() {
      return Symbol("inert-interval");
    },
    clearInterval() {},
  };
}

async function runStorageScenario(t, scenario) {
  const worker = new Worker(storageWorkerUrl, { workerData: { scenario } });
  let terminated = false;
  t.after(async () => {
    if (!terminated) await worker.terminate();
  });
  try {
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Revision broadcaster worker timed out: ${scenario}`)),
        5_000,
      );
      worker.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      worker.once("message", (message) => {
        clearTimeout(timeout);
        if (!message?.ok) {
          reject(new Error(message?.error || `Revision broadcaster worker failed: ${scenario}`));
          return;
        }
        resolve(message.value);
      });
    });
  } finally {
    await worker.terminate();
    terminated = true;
  }
}

test("the revision broadcaster performs no reads without subscribers", async () => {
  let reads = 0;
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      reads += 1;
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
  });

  const result = await broadcaster.check();
  broadcaster.dispose();

  assert.equal(result, false);
  assert.equal(reads, 0);
});

test("the first subscriber starts an immediate read and the last unsubscribe clears polling", async () => {
  let reads = 0;
  let intervalCallback = null;
  let intervalStarts = 0;
  let intervalClears = 0;
  const intervalHandle = Symbol("revision-interval");
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      reads += 1;
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
    timer: {
      setInterval(callback) {
        intervalStarts += 1;
        intervalCallback = callback;
        return intervalHandle;
      },
      clearInterval(handle) {
        assert.equal(handle, intervalHandle);
        intervalClears += 1;
      },
    },
  });

  const unsubscribe = broadcaster.subscribe({
    knownRevision: 0,
    onRevision() {},
  });
  await broadcaster.check();

  assert.equal(reads, 1);
  assert.equal(intervalStarts, 1);
  assert.equal(typeof intervalCallback, "function");

  unsubscribe();
  await broadcaster.check();

  assert.equal(intervalClears, 1);
  assert.equal(reads, 1);
});

test("an external storage revision is broadcast once and the same revision is not repeated", async (t) => {
  const result = await runStorageScenario(t, "external-once");

  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].revision, 1);
  assert.equal(result.events[0].version, 1);
});

test("updating revisions wait for clean state and each subscriber keeps its own known revision", async () => {
  let revision = { version: 1, revision: 1, state: "clean", updatedAt: null };
  const firstEvents = [];
  const secondEvents = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return revision;
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      firstEvents.push(payload.revision);
    },
  });
  broadcaster.subscribe({
    knownRevision: 1,
    onRevision(payload) {
      secondEvents.push(payload.revision);
    },
  });

  await broadcaster.check();
  revision = { version: 1, revision: 2, state: "updating", updatedAt: null };
  await broadcaster.check();
  revision = { version: 1, revision: 2, state: "clean", updatedAt: null };
  await broadcaster.check();
  await broadcaster.check();
  broadcaster.dispose();

  assert.deepEqual(firstEvents, [1, 2]);
  assert.deepEqual(secondEvents, [2]);
});

test("a subscriber never receives a storage revision older than its known high-water mark", async () => {
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 3, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 5,
    onRevision(payload) {
      events.push(payload.revision);
    },
  });

  const result = await broadcaster.check();
  broadcaster.dispose();

  assert.equal(result, false);
  assert.deepEqual(events, []);
});

test("publishing an older committed revision does not move a subscriber backward", () => {
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 5, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 5,
    onRevision(payload) {
      events.push(payload.revision);
    },
  });

  const result = broadcaster.publishCommitted(4);
  broadcaster.dispose();

  assert.equal(result, false);
  assert.deepEqual(events, []);
});

test("a reentrant newer publish cannot be overwritten by the older outer publish", () => {
  const events = [];
  let broadcaster;
  broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload.revision);
      if (payload.revision === 1) broadcaster.publishCommitted(2);
    },
  });

  broadcaster.publishCommitted(1);
  const duplicateResult = broadcaster.publishCommitted(2);
  broadcaster.dispose();

  assert.equal(duplicateResult, false);
  assert.deepEqual(events, [1, 2]);
});

test("a reserved outer revision blocks an older reentrant publish", () => {
  const events = [];
  let broadcaster;
  broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload.revision);
      if (payload.revision === 2) broadcaster.publishCommitted(1);
    },
  });

  broadcaster.publishCommitted(2);
  broadcaster.dispose();

  assert.deepEqual(events, [2]);
});

test("a failed callback rolls back its reservation so the same revision can retry", () => {
  let attempts = 0;
  const delivered = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary send failure");
      delivered.push(payload.revision);
    },
  });

  const failedResult = broadcaster.publishCommitted(1);
  const retryResult = broadcaster.publishCommitted(1);
  broadcaster.dispose();

  assert.equal(failedResult, false);
  assert.equal(retryResult, true);
  assert.equal(attempts, 2);
  assert.deepEqual(delivered, [1]);
});

test("a failed outer callback cannot roll back a successful higher reentrant publish", () => {
  const events = [];
  let broadcaster;
  broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision: 0, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      if (payload.revision === 1) {
        broadcaster.publishCommitted(2);
        throw new Error("outer delivery failed");
      }
      events.push(payload.revision);
    },
  });

  broadcaster.publishCommitted(1);
  const duplicateResult = broadcaster.publishCommitted(2);
  broadcaster.dispose();

  assert.equal(duplicateResult, false);
  assert.deepEqual(events, [2]);
});

test("publishing a committed revision sends metadata immediately and suppresses the next poll", async () => {
  let revision = 0;
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return { version: 1, revision, state: "clean", updatedAt: null };
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload);
    },
  });
  await broadcaster.check();

  revision = 1;
  const published = broadcaster.publishCommitted(1, {
    storage: "per-page",
    paths: ["canvas/pages/example/cowart-canvas.json"],
  });
  await broadcaster.check();
  broadcaster.dispose();

  assert.equal(published, true);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    version: 1,
    revision: 1,
    storage: "per-page",
    paths: ["canvas/pages/example/cowart-canvas.json"],
  });
});

test("a committed revision invalidates an older in-flight poll result", async () => {
  let resolveRead;
  let reads = 0;
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      reads += 1;
      return await new Promise((resolve) => {
        resolveRead = resolve;
      });
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload.revision);
    },
  });
  const pendingCheck = broadcaster.check();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(reads, 1);
  broadcaster.publishCommitted(2);
  resolveRead({ version: 1, revision: 1, state: "clean", updatedAt: null });
  await pendingCheck;
  broadcaster.dispose();

  assert.deepEqual(events, [2]);
});

test("a failed read and a failing error reporter do not stop a later revision check", async () => {
  let reads = 0;
  let reportedErrors = 0;
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      reads += 1;
      if (reads === 1) throw new Error("temporary revision read failure");
      return { version: 1, revision: 1, state: "clean", updatedAt: null };
    },
    onError() {
      reportedErrors += 1;
      throw new Error("logger unavailable");
    },
    timer: inertTimer(),
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload);
    },
  });

  const failedResult = await broadcaster.check();
  const retryResult = await broadcaster.check();
  broadcaster.dispose();

  assert.equal(failedResult, false);
  assert.equal(retryResult, true);
  assert.equal(reportedErrors, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].revision, 1);
});

test("dispose clears polling and prevents a deferred read from publishing late", async () => {
  let resolveRead;
  let intervalClears = 0;
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    async readRevision() {
      return await new Promise((resolve) => {
        resolveRead = resolve;
      });
    },
    timer: {
      setInterval() {
        return Symbol("revision-interval");
      },
      clearInterval() {
        intervalClears += 1;
      },
    },
  });
  broadcaster.subscribe({
    knownRevision: 0,
    onRevision(payload) {
      events.push(payload.revision);
    },
  });
  const pendingCheck = broadcaster.check();
  await Promise.resolve();
  await Promise.resolve();

  broadcaster.dispose();
  resolveRead({ version: 1, revision: 1, state: "clean", updatedAt: null });
  await pendingCheck;

  assert.equal(intervalClears, 1);
  assert.deepEqual(events, []);
});
