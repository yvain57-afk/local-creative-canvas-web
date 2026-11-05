import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Worker } from "node:worker_threads";

const workerUrl = new URL("./fixtures/remote-canvas-state-worker.mjs", import.meta.url);

async function runWorkerScenario(t, scenario) {
  const worker = new Worker(workerUrl, { workerData: { scenario } });
  let terminated = false;
  t.after(async () => {
    if (!terminated) await worker.terminate();
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Remote canvas worker timed out: ${scenario}`)),
        5_000,
      );
      worker.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      worker.once("exit", (code) => {
        if (code === 0) return;
        clearTimeout(timer);
        reject(new Error(`Remote canvas worker exited early with code ${code}: ${scenario}`));
      });
      worker.once("message", (message) => {
        clearTimeout(timer);
        if (!message?.ok) {
          reject(new Error(message?.error || `Remote canvas worker failed: ${scenario}`));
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

test("the remote canvas adapter applies records and focus synchronously", async (t) => {
  const result = await runWorkerScenario(t, "apply-sync");

  assert.equal(result.accepted, true);
  assert.equal(result.hasThen, false);
  assert.equal(result.mergeCalls, 1);
  assert.equal(result.stalePresent, false);
  assert.deepEqual(result.recordIds, result.remoteRecordIds);
  assert.equal(result.changedRecords, 4);
  assert.deepEqual(result.skippedRecords, []);
  assert.equal(result.focusedRequest.requestId, "focus:external-write");
});

test("the remote canvas adapter rejects an asynchronous focus boundary", async (t) => {
  const result = await runWorkerScenario(t, "async-focus");

  assert.match(result.error, /focusLatestBatch must be synchronous/);
});

test("preserving local changes skips remote records but still handles focus", async (t) => {
  const result = await runWorkerScenario(t, "preserve");

  assert.equal(result.changedRecords, 0);
  assert.equal(result.mergeCalls, 0);
  assert.deepEqual(result.records, { [result.localShape.id]: result.localShape });
  assert.equal(result.focusCalls, 1);
});

test("App wires native revision polling while retaining legacy and EventSource fallbacks", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");

  assert.match(source, /readCowartContentRevision/);
  assert.match(source, /createCanvasRevisionSynchronizer/);
  assert.match(source, /applyCowartRemoteCanvasState/);
  assert.match(
    source,
    /setSkippedRecords\(result\.skippedRecords\)\s+return result\.accepted/,
  );
  assert.match(source, /setContentRevision\(canvasState\.contentRevision \?\? null\)/);
  assert.match(source, /revisionSynchronizer\.markLoaded\(contentRevision\)/);
  assert.match(source, /revisionSynchronizer\.poll\(\)/);
  assert.match(source, /revisionSynchronizer\?\.markLocalSave\(saveResult\.revision\)/);
  assert.match(source, /revisionSynchronizer\?\.retryPending\(\)/);
  assert.match(source, /revisionSynchronizer\?\.dispose\(\)/);
  assert.match(source, /window\.setInterval\(loadRemoteCanvasSnapshot, 1600\)/);
  assert.match(
    source,
    /new window\.EventSource\(buildCanvasEventsUrl\(contentRevision\)\)/,
  );
});

test("an external storage commit is detected and synchronously applied with focus", async (t) => {
  const result = await runWorkerScenario(t, "external-flow");

  assert.equal(result.pollResult, true);
  assert.equal(result.lightReads, 1);
  assert.equal(result.fullReads, 1);
  assert.equal(result.applies, 1);
  assert.equal(result.shapeX, result.expectedShapeX);
  assert.equal(result.focusedRequestId, "focus:external-storage-write");
  assert.equal(result.knownRevision, result.expectedRevision);
});

test("an invalid full snapshot stays pending until a valid retry is synchronously applied", async (t) => {
  const result = await runWorkerScenario(t, "invalid-then-valid-retry");

  assert.equal(result.firstResult, false);
  assert.equal(result.afterInvalid.knownRevision, 3);
  assert.equal(result.afterInvalid.pendingRevision, 4);
  assert.equal(result.mergeCallsAfterInvalid, 0);
  assert.equal(result.focusCallsAfterInvalid, 0);
  assert.equal(result.secondResult, true);
  assert.equal(result.finalState.knownRevision, 4);
  assert.equal(result.finalState.pendingRevision, null);
  assert.equal(result.mergeCallsFinal, 1);
  assert.deepEqual(result.focusRequestIds, ["focus:valid-retry"]);
  assert.equal(result.fullReads, 2);
  assert.equal(result.applies, 2);
});

test("a valid snapshot with no record changes is accepted and can apply focus", async (t) => {
  const result = await runWorkerScenario(t, "valid-no-change");

  assert.equal(result.accepted, true);
  assert.equal(result.changedRecords, 0);
  assert.equal(result.mergeCalls, 0);
  assert.equal(result.focusCalls, 1);
});

test("the repository check script validates the remote canvas adapter", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.match(
    packageJson.scripts.check,
    /node --check \.\/src\/runtime\/remoteCanvasState\.js/,
  );
});
