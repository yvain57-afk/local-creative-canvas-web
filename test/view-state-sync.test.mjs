import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createViewStateSynchronizer,
  viewStateIdentityKey,
} from "../src/runtime/viewStateSync.js";

function viewState(overrides = {}) {
  return {
    version: 1,
    currentPageId: "page:first",
    camera: { x: 0, y: 20, z: 1 },
    ...overrides,
  };
}

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

test("view identity includes only page and finite camera coordinates", () => {
  const baseline = viewState({
    updatedAt: "2026-08-29T00:00:00.000Z",
    futureMetadata: { ignored: true },
  });
  const sameView = viewState({
    updatedAt: "2026-08-30T00:00:00.000Z",
    futureMetadata: { ignored: false },
  });

  assert.equal(viewStateIdentityKey(baseline), viewStateIdentityKey(sameView));
  assert.equal(
    viewStateIdentityKey(viewState({ camera: { x: -0, y: 20, z: 1 } })),
    viewStateIdentityKey(viewState({ camera: { x: 0, y: 20, z: 1 } })),
  );
  for (const changed of [
    viewState({ currentPageId: "page:second" }),
    viewState({ camera: { x: 1, y: 20, z: 1 } }),
    viewState({ camera: { x: 0, y: 21, z: 1 } }),
    viewState({ camera: { x: 0, y: 20, z: 2 } }),
  ]) {
    assert.notEqual(viewStateIdentityKey(baseline), viewStateIdentityKey(changed));
  }
  assert.throws(
    () => viewStateIdentityKey(viewState({ camera: { x: Number.NaN, y: 20, z: 1 } })),
    /camera\.x must be a finite number/,
  );
});

test("markPersisted makes repeated idle syncs no-ops", async () => {
  let currentView = viewState({ updatedAt: "ignored-on-read" });
  const writes = [];
  const synchronizer = createViewStateSynchronizer({
    readViewState: () => currentView,
    writeViewState: async (nextView) => writes.push(nextView),
    now: () => "2026-08-30T01:02:03.000Z",
  });
  synchronizer.markPersisted(viewState({ updatedAt: "persisted-earlier" }));

  await synchronizer.sync();
  currentView = viewState({ updatedAt: "changed-but-ignored" });
  await synchronizer.sync();

  assert.deepEqual(writes, []);
});

test("timer and cleanup syncs before the RAF baseline never write", async () => {
  let currentView = viewState();
  let readCount = 0;
  const writes = [];
  const synchronizer = createViewStateSynchronizer({
    readViewState: () => {
      readCount += 1;
      return currentView;
    },
    writeViewState: async (nextView) => writes.push(nextView),
    now: () => "2026-08-30T01:02:03.000Z",
  });

  await synchronizer.sync();
  await synchronizer.sync();

  assert.equal(readCount, 0);
  assert.deepEqual(writes, []);

  synchronizer.markPersisted(currentView);
  currentView = viewState({ camera: { x: 10, y: 20, z: 1 } });
  assert.equal(await synchronizer.sync(), true);
  assert.equal(readCount, 1);
  assert.equal(writes.length, 1);
});

test("sync serializes writes and coalesces pending changes to the latest view", async () => {
  let currentView = viewState();
  const writes = [];
  const writeGates = [];
  const secondWriteStarted = deferred();
  let activeWrites = 0;
  let maximumActiveWrites = 0;
  const synchronizer = createViewStateSynchronizer({
    readViewState: () => currentView,
    writeViewState: async (nextView) => {
      writes.push(nextView);
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      const gate = deferred();
      writeGates.push(gate);
      if (writes.length === 2) secondWriteStarted.resolve();
      try {
        await gate.promise;
      } finally {
        activeWrites -= 1;
      }
    },
    now: () => `write-${writes.length + 1}`,
  });
  synchronizer.markPersisted(currentView);

  currentView = viewState({ camera: { x: 10, y: 20, z: 1 } });
  const firstSync = synchronizer.sync();
  currentView = viewState({ camera: { x: 20, y: 20, z: 1 } });
  const middleSync = synchronizer.sync();
  currentView = viewState({
    currentPageId: "page:second",
    camera: { x: 30, y: 40, z: 2 },
  });
  const latestSync = synchronizer.sync();
  const syncs = [firstSync, middleSync, latestSync];

  try {
    assert.equal(writes.length, 1);
    assert.equal(maximumActiveWrites, 1);
    writeGates[0].resolve();
    await secondWriteStarted.promise;
    assert.equal(writes.length, 2);
    assert.equal(writes[1].currentPageId, "page:second");
    assert.deepEqual(writes[1].camera, { x: 30, y: 40, z: 2 });
    assert.equal(maximumActiveWrites, 1);
    writeGates[1].resolve();
    await Promise.all(syncs);
    assert.equal(activeWrites, 0);
  } finally {
    for (const gate of writeGates) gate.resolve();
    await Promise.allSettled(syncs);
  }
});

test("a failed write keeps the view dirty so the next sync retries it", async () => {
  let currentView = viewState();
  const writes = [];
  let shouldFail = true;
  const synchronizer = createViewStateSynchronizer({
    readViewState: () => currentView,
    writeViewState: async (nextView) => {
      writes.push(nextView);
      if (shouldFail) {
        shouldFail = false;
        throw new Error("temporary write failure");
      }
    },
    now: () => "2026-08-30T01:02:03.000Z",
  });
  synchronizer.markPersisted(currentView);
  currentView = viewState({ camera: { x: 99, y: 20, z: 1 } });

  await assert.rejects(synchronizer.sync(), /temporary write failure/);
  assert.equal(await synchronizer.sync(), true);

  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].camera, writes[1].camera);
  assert.equal(await synchronizer.sync(), false);
});

test("App restores the view baseline and delegates later saves to the synchronizer", async () => {
  const appSource = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");

  assert.match(
    appSource,
    /createViewStateSynchronizer\(\{[\s\S]*?readViewState:\s*\(\) => getCowartViewState\(editor\),[\s\S]*?writeViewState:\s*saveCowartViewState[\s\S]*?\}\)/,
  );
  assert.match(
    appSource,
    /restoreCowartViewState\(editor, viewState\)\s*viewStateSynchronizer\.markPersisted\(getCowartViewState\(editor\)\)\s*focusLatestBatch\(focusRequest\)/,
  );
  assert.match(appSource, /viewStateSynchronizer\.sync\(\)\.catch/);
  assert.doesNotMatch(
    appSource,
    /lastSyncedViewState|isViewStateSaving|hasPendingViewState/,
  );
});

test("the repository check script validates the view-state synchronizer", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.match(
    packageJson.scripts.check,
    /node --check \.\/src\/runtime\/viewStateSync\.js/,
  );
});
