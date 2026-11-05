import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import { materializeCanvasFixture, loadFixtureConfig } from "../../scripts/measure-widget-performance.mjs";
import { createCanvasRevisionSynchronizer } from "../../src/runtime/canvasRevisionSync.js";
import { applyCowartRemoteCanvasState } from "../../src/runtime/remoteCanvasState.js";

function createFakeEditor(initialRecords = {}) {
  const records = { ...initialRecords };
  let mergeCalls = 0;
  return {
    editor: {
      store: {
        get(id) {
          return records[id];
        },
        getStoreSnapshot() {
          return { store: { ...records } };
        },
        mergeRemoteChanges(operation) {
          mergeCalls += 1;
          operation();
        },
        put(nextRecords) {
          for (const record of nextRecords) records[record.id] = record;
        },
        remove(ids) {
          for (const id of ids) delete records[id];
        },
      },
    },
    getMergeCalls: () => mergeCalls,
    getRecords: () => ({ ...records }),
  };
}

async function smallSyntheticSnapshot() {
  const snapshot = await materializeCanvasFixture(await loadFixtureConfig());
  const page = Object.values(snapshot.store).find((record) => record.typeName === "page");
  const shape = Object.values(snapshot.store).find((record) => record.typeName === "shape");
  const asset = snapshot.store[shape.props.assetId];
  return {
    schema: snapshot.schema,
    store: {
      [page.id]: page,
      [asset.id]: asset,
      [shape.id]: shape,
    },
  };
}

async function applySynchronously() {
  const snapshot = await smallSyntheticSnapshot();
  const staleShape = {
    id: "shape:stale-local",
    typeName: "shape",
    type: "geo",
    parentId: "page:performance",
  };
  const fake = createFakeEditor({ [staleShape.id]: staleShape });
  let focusedRequest = null;
  const focusRequest = { requestId: "focus:external-write" };
  const result = applyCowartRemoteCanvasState({
    editor: fake.editor,
    fullState: { snapshot, focusRequest },
    focusLatestBatch(request) {
      focusedRequest = request;
      return { applied: true, requestId: request.requestId };
    },
  });
  return {
    accepted: result.accepted,
    changedRecords: result.changedRecords,
    hasThen: typeof result?.then !== "undefined",
    mergeCalls: fake.getMergeCalls(),
    recordIds: Object.keys(fake.getRecords()).sort(),
    remoteRecordIds: Object.keys(snapshot.store).sort(),
    stalePresent: staleShape.id in fake.getRecords(),
    skippedRecords: result.skippedRecords,
    focusedRequest,
  };
}

async function rejectAsyncFocus() {
  const snapshot = await smallSyntheticSnapshot();
  const fake = createFakeEditor();
  try {
    applyCowartRemoteCanvasState({
      editor: fake.editor,
      fullState: { snapshot, focusRequest: null },
      focusLatestBatch: () => Promise.resolve({ applied: false }),
    });
    return { error: null };
  } catch (error) {
    return { error: error.message };
  }
}

async function preserveLocalChanges() {
  const snapshot = await smallSyntheticSnapshot();
  const localShape = {
    id: "shape:local-draft",
    typeName: "shape",
    type: "geo",
    parentId: "page:performance",
  };
  const fake = createFakeEditor({ [localShape.id]: localShape });
  let focusCalls = 0;
  const result = applyCowartRemoteCanvasState({
    editor: fake.editor,
    fullState: { snapshot, focusRequest: { requestId: "focus:preserved" } },
    focusLatestBatch() {
      focusCalls += 1;
      return { applied: false };
    },
    preserveLocalChanges: true,
  });
  return {
    changedRecords: result.changedRecords,
    focusCalls,
    mergeCalls: fake.getMergeCalls(),
    records: fake.getRecords(),
    localShape,
  };
}

async function runExternalFlow() {
  const storage = await import("../../mcp/lib/canvas-storage.mjs");
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-remote-flow-"));
  const canvasDir = join(projectDir, "canvas");
  try {
    await mkdir(canvasDir, { recursive: true });
    const initialSnapshot = await smallSyntheticSnapshot();
    await storage.saveCowartCanvasSnapshot({ projectDir, canvasDir }, initialSnapshot);
    const initialState = await storage.readCowartCanvasState({ projectDir, canvasDir });
    const fake = createFakeEditor(initialSnapshot.store);
    const focusedRequests = [];
    let lightReads = 0;
    let fullReads = 0;
    let applies = 0;
    const synchronizer = createCanvasRevisionSynchronizer({
      async readRevision() {
        lightReads += 1;
        return storage.readCowartContentRevision({ projectDir, canvasDir });
      },
      async loadFullState() {
        fullReads += 1;
        return storage.readCowartCanvasState({ projectDir, canvasDir });
      },
      applyFullState(fullState, commitMutation) {
        return commitMutation(() => {
          const result = applyCowartRemoteCanvasState({
            editor: fake.editor,
            fullState,
            focusLatestBatch(request) {
              focusedRequests.push(request);
              return { applied: true, requestId: request?.requestId ?? null };
            },
          });
          if (typeof result?.then !== "undefined") {
            throw new Error("Remote adapter returned a thenable.");
          }
          applies += 1;
          return result.accepted;
        });
      },
      canApplyRemote: () => true,
    });
    synchronizer.markLoaded(initialState.contentRevision);

    const externalSnapshot = structuredClone(initialSnapshot);
    const externalShape = Object.values(externalSnapshot.store).find(
      (record) => record.typeName === "shape",
    );
    externalShape.x += 240;
    const externalFocus = {
      requestId: "focus:external-storage-write",
      pageId: externalShape.parentId,
      shapeIds: [externalShape.id],
      bounds: {
        x: externalShape.x,
        y: externalShape.y,
        width: externalShape.props.w,
        height: externalShape.props.h,
      },
    };
    await storage.withCowartCanvasTransaction(
      { projectDir, canvasDir },
      async (transaction) => {
        await transaction.saveCanvasSnapshot(externalSnapshot);
        await transaction.writeFocusRequest(externalFocus);
      },
    );

    const pollResult = await synchronizer.poll();
    return {
      applies,
      focusedRequestId: focusedRequests[0]?.requestId ?? null,
      fullReads,
      knownRevision: synchronizer.getDebugState().knownRevision,
      lightReads,
      pollResult,
      shapeX: fake.getRecords()[externalShape.id].x,
      expectedShapeX: externalShape.x,
      expectedRevision: initialState.contentRevision.revision + 1,
    };
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
}

async function rejectInvalidSnapshotThenRetry() {
  const validSnapshot = await smallSyntheticSnapshot();
  const fake = createFakeEditor();
  const focusRequests = [];
  let fullReads = 0;
  let applies = 0;
  const revision = {
    version: 1,
    revision: 4,
    state: "clean",
    updatedAt: "2026-08-30T00:00:00.000Z",
  };
  const fullStates = [
    {
      snapshot: { invalid: true },
      focusRequest: { requestId: "focus:invalid-snapshot" },
      contentRevision: revision,
    },
    {
      snapshot: validSnapshot,
      focusRequest: { requestId: "focus:valid-retry" },
      contentRevision: revision,
    },
  ];
  const synchronizer = createCanvasRevisionSynchronizer({
    async readRevision() {
      return revision;
    },
    async loadFullState() {
      const fullState = fullStates[fullReads];
      fullReads += 1;
      return fullState;
    },
    applyFullState(fullState, commitMutation) {
      return commitMutation(() => {
        const result = applyCowartRemoteCanvasState({
          editor: fake.editor,
          fullState,
          focusLatestBatch(request) {
            focusRequests.push(request);
            return { applied: true };
          },
        });
        applies += 1;
        return result.accepted;
      });
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded({ ...revision, revision: 3 });

  const firstResult = await synchronizer.poll();
  const afterInvalid = synchronizer.getDebugState();
  const mergeCallsAfterInvalid = fake.getMergeCalls();
  const focusCallsAfterInvalid = focusRequests.length;
  const secondResult = await synchronizer.retryPending();

  return {
    afterInvalid,
    applies,
    finalState: synchronizer.getDebugState(),
    firstResult,
    focusCallsAfterInvalid,
    focusRequestIds: focusRequests.map((request) => request?.requestId ?? null),
    fullReads,
    mergeCallsAfterInvalid,
    mergeCallsFinal: fake.getMergeCalls(),
    secondResult,
  };
}

async function acceptValidSnapshotWithoutChanges() {
  const snapshot = await smallSyntheticSnapshot();
  const fake = createFakeEditor(snapshot.store);
  let focusCalls = 0;
  const result = applyCowartRemoteCanvasState({
    editor: fake.editor,
    fullState: {
      snapshot,
      focusRequest: { requestId: "focus:no-change" },
    },
    focusLatestBatch() {
      focusCalls += 1;
      return { applied: true };
    },
  });
  return {
    accepted: result.accepted,
    changedRecords: result.changedRecords,
    focusCalls,
    mergeCalls: fake.getMergeCalls(),
  };
}

const scenarios = {
  "apply-sync": applySynchronously,
  "async-focus": rejectAsyncFocus,
  preserve: preserveLocalChanges,
  "external-flow": runExternalFlow,
  "invalid-then-valid-retry": rejectInvalidSnapshotThenRetry,
  "valid-no-change": acceptValidSnapshotWithoutChanges,
};

try {
  const scenario = scenarios[workerData?.scenario];
  if (!scenario) throw new Error(`Unknown remote canvas worker scenario: ${workerData?.scenario}`);
  parentPort.postMessage({ ok: true, value: await scenario() });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
  });
}
