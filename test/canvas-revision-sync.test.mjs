import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createCanvasRevisionSynchronizer } from "../src/runtime/canvasRevisionSync.js";

function revision(revisionNumber, state = "clean") {
  return {
    version: 1,
    revision: revisionNumber,
    state,
    updatedAt: revisionNumber === 0 ? null : `2026-08-30T03:00:0${revisionNumber}.000Z`,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function installTestWindow(t, value) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value,
    writable: true,
  });
  t.after(() => {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, "window", originalDescriptor);
    } else {
      delete globalThis.window;
    }
  });
}

test("markLoaded during a light read invalidates the stale poll", async () => {
  const lightRevision = deferred();
  let fullLoads = 0;
  let applies = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: () => lightRevision.promise,
    loadFullState: async () => {
      fullLoads += 1;
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => {
      applies += 1;
      return true;
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  const polling = synchronizer.poll();
  synchronizer.markLoaded(revision(10));
  lightRevision.resolve(revision(2));

  assert.equal(await polling, false);
  assert.equal(fullLoads, 0);
  assert.equal(applies, 0);
  assert.equal(synchronizer.getDebugState().knownRevision, 10);
  assert.equal(synchronizer.getDebugState().pendingRevision, null);
});

test("markLoaded during a full read preserves the newer authoritative baseline", async () => {
  const fullLoadStarted = deferred();
  const fullState = deferred();
  let applies = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => {
      fullLoadStarted.resolve();
      return fullState.promise;
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => {
      applies += 1;
      return true;
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  const polling = synchronizer.poll();
  await fullLoadStarted.promise;
  synchronizer.markLoaded(revision(10));
  fullState.resolve({ contentRevision: revision(2) });

  assert.equal(await polling, false);
  assert.equal(applies, 0);
  assert.equal(synchronizer.getDebugState().knownRevision, 10);
  assert.equal(synchronizer.getDebugState().pendingRevision, null);
});

test("a local save during a light read invalidates the stale poll", async () => {
  const lightRevision = deferred();
  let fullLoads = 0;
  let applies = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: () => lightRevision.promise,
    loadFullState: async () => {
      fullLoads += 1;
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => {
      applies += 1;
      return true;
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  const polling = synchronizer.poll();
  synchronizer.markLocalSave(3);
  lightRevision.resolve(revision(2));

  assert.equal(await polling, false);
  assert.equal(fullLoads, 0);
  assert.equal(applies, 0);
  assert.equal(synchronizer.getDebugState().knownRevision, 3);
  assert.equal(synchronizer.getDebugState().pendingRevision, null);
});

test("an async apply callback is rejected before its body can start", async () => {
  let applyStarted = 0;
  let delayedMutationAttempts = 0;
  let synchronizer;
  const releaseApply = deferred();

  assert.throws(
    () => {
      synchronizer = createCanvasRevisionSynchronizer({
        readRevision: async () => revision(2),
        loadFullState: async () => ({ contentRevision: revision(2) }),
        applyFullState: async () => {
          applyStarted += 1;
          await releaseApply.promise;
          delayedMutationAttempts += 1;
          synchronizer?.markLocalSave(9);
          synchronizer?.dispose();
          return true;
        },
        canApplyRemote: () => true,
      });
    },
    /applyFullState must be synchronous/,
  );
  releaseApply.resolve();
  await Promise.resolve();
  assert.equal(applyStarted, 0);
  assert.equal(delayedMutationAttempts, 0);
  assert.equal(synchronizer, undefined);
});

test("a thenable apply result is rejected without advancing known or pending", async () => {
  let thenCalls = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: () => ({
      then(resolveThenable) {
        thenCalls += 1;
        resolveThenable(true);
      },
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  await assert.rejects(synchronizer.poll(), /applyFullState must return synchronously/);
  assert.equal(thenCalls, 0);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("a non-async apply returning async work cannot commit after generation changes", async () => {
  const releaseAsyncWork = deferred();
  let asyncWork;
  let lateCommitResult = null;
  let missingCapability = false;
  let mutated = false;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: (_state, commitMutation) => {
      asyncWork = (async () => {
        await releaseAsyncWork.promise;
        if (typeof commitMutation !== "function") {
          missingCapability = true;
          lateCommitResult = false;
          return;
        }
        lateCommitResult = commitMutation(() => {
          mutated = true;
          return true;
        });
      })();
      return asyncWork;
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  await assert.rejects(synchronizer.poll(), /applyFullState must return synchronously/);
  synchronizer.markLocalSave(3);
  synchronizer.dispose();
  releaseAsyncWork.resolve();
  await asyncWork;

  assert.equal(missingCapability, false);
  assert.equal(lateCommitResult, false);
  assert.equal(mutated, false);
  assert.equal(synchronizer.getDebugState().knownRevision, 3);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("a commit scheduled after synchronous apply returns is inactive", async () => {
  const delayedCommitFinished = deferred();
  let delayedCommitResult = null;
  let mutated = false;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: (_state, commitMutation) => {
      setTimeout(() => {
        if (typeof commitMutation !== "function") {
          delayedCommitResult = "missing";
        } else {
          delayedCommitResult = commitMutation(() => {
            mutated = true;
            return true;
          });
        }
        delayedCommitFinished.resolve();
      }, 0);
      return true;
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  assert.equal(await synchronizer.poll(), false);
  await delayedCommitFinished.promise;
  assert.equal(delayedCommitResult, false);
  assert.equal(mutated, false);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("one apply round allows only one synchronous mutation commit", async () => {
  const commitResults = [];
  let mutationCalls = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: (_state, commitMutation) => {
      if (typeof commitMutation !== "function") {
        commitResults.push("missing");
        return true;
      }
      commitResults.push(commitMutation(() => {
        mutationCalls += 1;
        return true;
      }));
      commitResults.push(commitMutation(() => {
        mutationCalls += 1;
        return true;
      }));
      return true;
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  assert.equal(await synchronizer.poll(), true);
  assert.deepEqual(commitResults, [true, false]);
  assert.equal(mutationCalls, 1);
  assert.equal(synchronizer.getDebugState().knownRevision, 2);
  assert.equal(synchronizer.getDebugState().pendingRevision, null);
});

test("an apply callback that never commits cannot consume pending work", async () => {
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: () => true,
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  assert.equal(await synchronizer.poll(), false);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("a thenable mutation result is rejected without consuming pending work", async () => {
  let missingCapability = false;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: (_state, commitMutation) => {
      if (typeof commitMutation !== "function") {
        missingCapability = true;
        return false;
      }
      return commitMutation(() => Promise.resolve(true));
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  await assert.rejects(synchronizer.poll(), /mutation must return synchronously/);
  assert.equal(missingCapability, false);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("same clean revision polls stay lightweight and ignore updatedAt ordering", async () => {
  let revisionReads = 0;
  let fullLoads = 0;
  let applies = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => {
      revisionReads += 1;
      return { ...revision(3), updatedAt: "2099-01-01T00:00:00.000Z" };
    },
    loadFullState: async () => {
      fullLoads += 1;
      return { contentRevision: revision(3) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => {
      applies += 1;
      return true;
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(3));

  assert.equal(await synchronizer.poll(), false);
  assert.equal(await synchronizer.poll(), false);
  assert.equal(revisionReads, 2);
  assert.equal(fullLoads, 0);
  assert.equal(applies, 0);
  assert.deepEqual(synchronizer.getDebugState(), {
    disposed: false,
    inFlight: false,
    knownRevision: 3,
    pendingRevision: null,
    stateGeneration: 1,
  });
});

test("pending remote work survives an own save and later loads the full response revision", async () => {
  let canApply = false;
  let fullLoads = 0;
  const appliedStates = [];
  const fullState = { marker: "actual-full", contentRevision: revision(5) };
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(4),
    loadFullState: async () => {
      fullLoads += 1;
      return fullState;
    },
    applyFullState: (state, commitMutation) => commitMutation(() => {
      appliedStates.push(state);
      return true;
    }),
    canApplyRemote: () => canApply,
  });
  synchronizer.markLoaded(revision(3));

  assert.equal(await synchronizer.poll(), false);
  assert.equal(fullLoads, 0);
  assert.equal(synchronizer.getDebugState().pendingRevision, 4);
  synchronizer.markLocalSave({ revision: 4 });
  assert.equal(synchronizer.getDebugState().pendingRevision, 4);

  canApply = true;
  assert.equal(await synchronizer.poll(), true);
  assert.deepEqual(appliedStates, [fullState]);
  assert.deepEqual(synchronizer.getDebugState(), {
    disposed: false,
    inFlight: false,
    knownRevision: 5,
    pendingRevision: null,
    stateGeneration: 2,
  });
});

test("an updating revision blocks a pending full load", async () => {
  let currentRevision = revision(2);
  let canApply = false;
  let fullLoads = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => currentRevision,
    loadFullState: async () => {
      fullLoads += 1;
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => true),
    canApplyRemote: () => canApply,
  });
  synchronizer.markLoaded(revision(1));

  await synchronizer.poll();
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  currentRevision = revision(2, "updating");
  canApply = true;

  assert.equal(await synchronizer.retryPending(), false);
  assert.equal(fullLoads, 0);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
});

test("concurrent poll and retry calls share one light read and one full load", async () => {
  const lightRevision = deferred();
  let revisionReads = 0;
  let fullLoads = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: () => {
      revisionReads += 1;
      return lightRevision.promise;
    },
    loadFullState: async () => {
      fullLoads += 1;
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => true),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  const first = synchronizer.poll();
  const second = synchronizer.retryPending();
  assert.equal(first, second);
  lightRevision.resolve(revision(2));

  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(revisionReads, 1);
  assert.equal(fullLoads, 1);
});

test("rejected and aborted full loads keep pending work for a successful retry", async () => {
  let fullLoads = 0;
  const loadFailure = new Error("full load failed");
  const abortFailure = new DOMException("full load aborted", "AbortError");
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => {
      fullLoads += 1;
      if (fullLoads === 1) throw loadFailure;
      if (fullLoads === 2) throw abortFailure;
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => true),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  await assert.rejects(synchronizer.poll(), (error) => error === loadFailure);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  await assert.rejects(synchronizer.retryPending(), (error) => error === abortFailure);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);

  assert.equal(await synchronizer.retryPending(), true);
  assert.equal(synchronizer.getDebugState().knownRevision, 2);
  assert.equal(synchronizer.getDebugState().pendingRevision, null);
});

test("an invalid full response revision is retryable without consuming pending work", async () => {
  let fullLoads = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => {
      fullLoads += 1;
      if (fullLoads === 1) {
        return { contentRevision: { ...revision(2), revision: 1.5 } };
      }
      return { contentRevision: revision(2) };
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => true),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  await assert.rejects(synchronizer.poll(), /non-negative safe integer/);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  assert.equal(await synchronizer.retryPending(), true);
});

test("apply false or throw leaves known and pending revisions retryable", async () => {
  let applyCalls = 0;
  const applyFailure = new Error("remote state apply failed");
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => ({ contentRevision: revision(2) }),
    applyFullState: (_state, commitMutation) => {
      applyCalls += 1;
      if (applyCalls === 1) return commitMutation(() => false);
      if (applyCalls === 2) throw applyFailure;
      return commitMutation(() => true);
    },
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  assert.equal(await synchronizer.poll(), false);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  await assert.rejects(synchronizer.retryPending(), (error) => error === applyFailure);
  assert.equal(synchronizer.getDebugState().knownRevision, 1);
  assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  assert.equal(await synchronizer.retryPending(), true);
});

const fullLoadInvalidationCases = [
  {
    name: "an own save",
    mutate: ({ synchronizer }) => synchronizer.markLocalSave(3),
    expectedKnownRevision: 3,
  },
  {
    name: "remote apply becoming unsafe",
    mutate: ({ setCanApply }) => setCanApply(false),
    expectedKnownRevision: 1,
  },
];

for (const invalidationCase of fullLoadInvalidationCases) {
  test(`a full load invalidated by ${invalidationCase.name} is not applied`, async () => {
    const fullLoadStarted = deferred();
    const fullState = deferred();
    let canApply = true;
    let applyCalls = 0;
    const synchronizer = createCanvasRevisionSynchronizer({
      readRevision: async () => revision(2),
      loadFullState: async () => {
        fullLoadStarted.resolve();
        return fullState.promise;
      },
      applyFullState: (_state, commitMutation) => commitMutation(() => {
        applyCalls += 1;
        return true;
      }),
      canApplyRemote: () => canApply,
    });
    synchronizer.markLoaded(revision(1));

    const polling = synchronizer.poll();
    await fullLoadStarted.promise;
    invalidationCase.mutate({
      synchronizer,
      setCanApply: (value) => {
        canApply = value;
      },
    });
    fullState.resolve({ contentRevision: revision(2) });

    assert.equal(await polling, false);
    assert.equal(applyCalls, 0);
    assert.equal(synchronizer.getDebugState().knownRevision, invalidationCase.expectedKnownRevision);
    assert.equal(synchronizer.getDebugState().pendingRevision, 2);
  });
}

test("dispose prevents a late full load from applying or advancing revision state", async () => {
  const fullLoadStarted = deferred();
  const fullState = deferred();
  let applyCalls = 0;
  const synchronizer = createCanvasRevisionSynchronizer({
    readRevision: async () => revision(2),
    loadFullState: async () => {
      fullLoadStarted.resolve();
      return fullState.promise;
    },
    applyFullState: (_state, commitMutation) => commitMutation(() => {
      applyCalls += 1;
      return true;
    }),
    canApplyRemote: () => true,
  });
  synchronizer.markLoaded(revision(1));

  const polling = synchronizer.poll();
  await fullLoadStarted.promise;
  synchronizer.dispose();
  fullState.resolve({ contentRevision: revision(2) });

  assert.equal(await polling, false);
  assert.equal(applyCalls, 0);
  assert.deepEqual(synchronizer.getDebugState(), {
    disposed: true,
    inFlight: false,
    knownRevision: 1,
    pendingRevision: 2,
    stateGeneration: 1,
  });
});

test("cowartClient uses the scoped native revision tool and preserves revision responses", async (t) => {
  const calls = [];
  const projectDir = "/tmp/cowart-client-project";
  const canvasDir = `${projectDir}/canvas`;
  const contentRevision = revision(7);
  installTestWindow(t, {
    openai: { toolOutput: { projectDir, canvasDir } },
    cowartMcp: {
      callServerTool: async (request) => {
        calls.push(request);
        if (request.name === "get_cowart_content_revision") {
          return { structuredContent: contentRevision };
        }
        if (request.name === "get_cowart_canvas_state") {
          return {
            structuredContent: {
              snapshot: { schema: {}, store: {} },
              viewState: null,
              focusRequest: null,
              storage: "per-page",
              contentRevision,
            },
          };
        }
        if (request.name === "save_cowart_canvas_state") {
          return { structuredContent: { ok: true, revision: 8 } };
        }
        throw new Error(`Unexpected test tool: ${request.name}`);
      },
    },
  });
  const client = await import(`../src/cowartClient.js?revision-client=${Date.now()}`);

  assert.deepEqual(await client.readCowartContentRevision(), contentRevision);
  assert.deepEqual((await client.loadCowartCanvasState()).contentRevision, contentRevision);
  assert.deepEqual((await client.refreshCowartCanvasState()).contentRevision, contentRevision);
  assert.equal((await client.saveCowartCanvasSnapshot({ schema: {}, store: {} })).revision, 8);
  assert.deepEqual(calls.map((call) => call.name), [
    "get_cowart_content_revision",
    "get_cowart_canvas_state",
    "get_cowart_canvas_state",
    "save_cowart_canvas_state",
  ]);
  assert.deepEqual(calls[0], {
    name: "get_cowart_content_revision",
    arguments: { projectDir, canvasDir },
  });
  assert.deepEqual(calls.slice(1).map((call) => call.arguments), [
    { projectDir, canvasDir, hydrateAssets: false },
    { projectDir, canvasDir, hydrateAssets: false },
    { projectDir, canvasDir, snapshot: { schema: {}, store: {} } },
  ]);
});

test("cowartClient does not add localhost revision polling without a native bridge", async (t) => {
  let fetchCount = 0;
  installTestWindow(t, {
    fetch: async () => {
      fetchCount += 1;
      throw new Error("revision polling must not use localhost in B2a");
    },
  });
  const client = await import(`../src/cowartClient.js?revision-fallback=${Date.now()}`);

  assert.equal(await client.readCowartContentRevision(), null);
  assert.equal(fetchCount, 0);
});

test("the repository check script validates the canvas revision synchronizer", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.match(
    packageJson.scripts.check,
    /node --check \.\/src\/runtime\/canvasRevisionSync\.js/,
  );
});
