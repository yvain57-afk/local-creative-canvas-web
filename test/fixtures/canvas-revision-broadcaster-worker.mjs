import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import {
  loadFixtureConfig,
  materializeCanvasFixture,
} from "../../scripts/measure-widget-performance.mjs";
import { createCanvasRevisionBroadcaster } from "../../mcp/lib/canvas-revision-broadcaster.mjs";
import {
  readCowartContentRevision,
  saveCowartCanvasSnapshot,
} from "../../mcp/lib/canvas-storage.mjs";

async function externalOnce() {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-broadcast-"));
  const canvasDir = join(projectDir, "canvas");
  const events = [];
  const broadcaster = createCanvasRevisionBroadcaster({
    readRevision: () => readCowartContentRevision({ projectDir, canvasDir }),
    timer: {
      setInterval() {
        return Symbol("inert-interval");
      },
      clearInterval() {},
    },
  });
  try {
    broadcaster.subscribe({
      knownRevision: 0,
      onRevision(payload) {
        events.push(payload);
      },
    });
    await broadcaster.check();
    const snapshot = await materializeCanvasFixture(await loadFixtureConfig());
    await saveCowartCanvasSnapshot({ projectDir, canvasDir }, snapshot);
    await broadcaster.check();
    await broadcaster.check();
    return { events };
  } finally {
    broadcaster.dispose();
    await rm(projectDir, { recursive: true, force: true });
  }
}

const scenarios = {
  "external-once": externalOnce,
};

try {
  const scenario = scenarios[workerData?.scenario];
  if (!scenario) throw new Error(`Unknown revision broadcaster scenario: ${workerData?.scenario}`);
  parentPort.postMessage({ ok: true, value: await scenario() });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
  });
}
