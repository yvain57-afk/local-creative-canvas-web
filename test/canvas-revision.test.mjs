import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  readCowartCanvasState,
  readCowartContentRevision,
  withCowartCanvasTransaction,
  writeCowartPageAsset,
  writeCowartFocusRequest,
  writeCowartSelectionState,
  writeCowartViewState,
} from "../mcp/lib/canvas-storage.mjs";
import {
  normalizeCanvasRevision,
  readStableCanvasRevision,
  shouldLoadCanvasRevision,
} from "../src/runtime/canvasRevision.js";

function canvasSnapshot() {
  return {
    schema: { schemaVersion: 2, sequences: {} },
    store: {
      "page:page": {
        id: "page:page",
        typeName: "page",
        name: "Page 1",
        index: "a1",
        meta: {},
      },
    },
  };
}

test("canvas revision state loads only a changed clean revision", () => {
  const current = normalizeCanvasRevision({
    version: 1,
    revision: 4,
    state: "clean",
    updatedAt: null,
  });

  assert.deepEqual(current, {
    version: 1,
    revision: 4,
    state: "clean",
    updatedAt: null,
  });
  assert.equal(shouldLoadCanvasRevision(current, { ...current }), false);
  assert.equal(
    shouldLoadCanvasRevision(current, {
      version: 1,
      revision: 5,
      state: "updating",
      updatedAt: "2026-08-30T00:00:00.000Z",
    }),
    false,
  );
  assert.equal(
    shouldLoadCanvasRevision(current, {
      version: 1,
      revision: 5,
      state: "clean",
      updatedAt: "2026-08-30T00:00:00.000Z",
    }),
    true,
  );
  assert.throws(
    () => normalizeCanvasRevision({ ...current, revision: -1 }),
    /non-negative safe integer/,
  );
  assert.throws(
    () => normalizeCanvasRevision({ ...current, revision: Number.MAX_SAFE_INTEGER + 1 }),
    /non-negative safe integer/,
  );
  assert.throws(
    () => normalizeCanvasRevision({ ...current, state: "unknown" }),
    /clean or updating/,
  );
});

test("stable revision reads discard a sample torn by a completed writer", async () => {
  const revisionZero = { version: 1, revision: 0, updatedAt: null };
  const revisionOne = {
    version: 1,
    revision: 1,
    updatedAt: "2026-08-30T02:00:00.000Z",
  };
  let storedRevision = revisionZero;
  let revisionReadCount = 0;
  let dirtyReadCount = 0;
  let retryCount = 0;

  const revision = await readStableCanvasRevision({
    attempts: 2,
    readStoredRevision: async () => {
      revisionReadCount += 1;
      return storedRevision;
    },
    hasDirtyMarker: async () => {
      dirtyReadCount += 1;
      if (dirtyReadCount === 2) storedRevision = revisionOne;
      return false;
    },
    yieldRetry: async () => {
      retryCount += 1;
    },
  });

  assert.deepEqual(revision, { ...revisionOne, state: "clean" });
  assert.equal(revisionReadCount, 4);
  assert.equal(dirtyReadCount, 4);
  assert.equal(retryCount, 1);
});

test("an empty canvas reads revision zero without creating storage", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-empty-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  const revision = await readCowartContentRevision({ projectDir });

  assert.deepEqual(revision, {
    version: 1,
    revision: 0,
    state: "clean",
    updatedAt: null,
  });
  await assert.rejects(stat(join(projectDir, "canvas")), { code: "ENOENT" });
});

test("independent canvas snapshots advance the content revision once each", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-snapshot-"));
  const revisionFile = join(projectDir, "canvas", "cowart-content-revision.json");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        const { readCowartContentRevision, saveCowartCanvasSnapshot } = await import("./mcp/lib/canvas-storage.mjs");
        const projectDir = process.env.COWART_TEST_PROJECT_DIR;
        const snapshot = ${JSON.stringify(canvasSnapshot())};
        const initialRevision = await readCowartContentRevision({ projectDir });
        const firstSave = await saveCowartCanvasSnapshot({ projectDir }, snapshot);
        const firstRevision = await readCowartContentRevision({ projectDir });
        const secondSave = await saveCowartCanvasSnapshot({ projectDir }, snapshot);
        const secondRevision = await readCowartContentRevision({ projectDir });
        console.log(JSON.stringify({ initialRevision, firstSave, firstRevision, secondSave, secondRevision }));
        process.exit(0);
      `,
    ],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, COWART_TEST_PROJECT_DIR: projectDir },
      encoding: "utf8",
      timeout: 5_000,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const {
    initialRevision,
    firstSave,
    firstRevision,
    secondSave,
    secondRevision,
  } = JSON.parse(child.stdout);

  assert.equal(initialRevision.revision, 0);
  assert.equal(firstSave.ok, true);
  assert.equal(firstSave.revision, 1);
  assert.equal(firstRevision.revision, 1);
  assert.equal(secondSave.ok, true);
  assert.equal(secondSave.revision, 2);
  assert.equal(secondRevision.revision, 2);
  assert.equal(secondRevision.state, "clean");
  assert.deepEqual(
    Object.keys(JSON.parse(await readFile(revisionFile, "utf8"))).sort(),
    ["revision", "updatedAt", "version"],
  );
});

test("one outer transaction commits snapshot page and focus content once", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-outer-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        const { readCowartContentRevision, withCowartCanvasTransaction } = await import("./mcp/lib/canvas-storage.mjs");
        const projectDir = process.env.COWART_TEST_PROJECT_DIR;
        const snapshot = ${JSON.stringify(canvasSnapshot())};
        const results = await withCowartCanvasTransaction({ projectDir }, async (transaction) => ({
          snapshot: await transaction.saveCanvasSnapshot(snapshot),
          page: await transaction.saveCanvasPageSnapshot(snapshot, "page:page"),
          focus: await transaction.writeFocusRequest({
            requestId: "focus-outer",
            pageId: "page:page",
            shapeIds: ["shape:generated"],
            bounds: { x: 0, y: 0, width: 100, height: 100 },
          }),
        }));
        const revision = await readCowartContentRevision({ projectDir });
        console.log(JSON.stringify({ results, revision }));
        process.exit(0);
      `,
    ],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, COWART_TEST_PROJECT_DIR: projectDir },
      encoding: "utf8",
      timeout: 5_000,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const { results, revision } = JSON.parse(child.stdout);

  assert.equal(revision.revision, 1);
  assert.equal(results.snapshot.revision, 1);
  assert.equal(results.page.revision, 1);
  assert.equal(results.focus.revision, 1);
});

test("a dirty marker exposes the current revision as updating", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-dirty-read-"));
  const canvasDir = join(projectDir, "canvas");
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await mkdir(canvasDir, { recursive: true });
  await writeFile(
    join(canvasDir, "cowart-content-revision.json"),
    `${JSON.stringify({ version: 1, revision: 3, updatedAt: "2026-08-30T00:00:00.000Z" })}\n`,
  );
  await writeFile(join(canvasDir, ".cowart-content-dirty"), "dirty\n");

  const revision = await readCowartContentRevision({ projectDir });

  assert.deepEqual(revision, {
    version: 1,
    revision: 3,
    state: "updating",
    updatedAt: "2026-08-30T00:00:00.000Z",
  });
});

test("view selection and standalone page assets do not change content revision", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-non-content-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  await writeCowartViewState({ projectDir }, {
    version: 1,
    currentPageId: "page:page",
    camera: { x: 10, y: 20, z: 1.5 },
  });
  await writeCowartSelectionState(
    { projectDir },
    { selectedShapes: ["shape:test"] },
  );
  await writeCowartPageAsset(
    { projectDir },
    {
      pageId: "page:page",
      fileName: "pixel.png",
      dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=",
      mimeType: "image/png",
    },
  );

  assert.deepEqual(await readCowartContentRevision({ projectDir }), {
    version: 1,
    revision: 0,
    state: "clean",
    updatedAt: null,
  });
  await assert.rejects(
    stat(join(projectDir, "canvas", "cowart-content-revision.json")),
    { code: "ENOENT" },
  );
});

test("an ok false content result clears dirty without bumping revision", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-no-change-"));
  const dirtyFile = join(projectDir, "canvas", ".cowart-content-dirty");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        const { readCowartContentRevision, withCowartCanvasTransaction } = await import("./mcp/lib/canvas-storage.mjs");
        const projectDir = process.env.COWART_TEST_PROJECT_DIR;
        const snapshot = ${JSON.stringify(canvasSnapshot())};
        const result = await withCowartCanvasTransaction(
          { projectDir },
          (transaction) => transaction.saveCanvasPageSnapshot(snapshot, "page:page"),
        );
        const revision = await readCowartContentRevision({ projectDir });
        console.log(JSON.stringify({ result, revision }));
        process.exit(0);
      `,
    ],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, COWART_TEST_PROJECT_DIR: projectDir },
      encoding: "utf8",
      timeout: 5_000,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const { result, revision } = JSON.parse(child.stdout);

  assert.equal(result.ok, false);
  assert.equal(result.revision, undefined);
  assert.equal(revision.revision, 0);
  assert.equal(revision.state, "clean");
  await assert.rejects(stat(dirtyFile), { code: "ENOENT" });
});

test("a failed content write stays dirty until the next writer recovers it", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-recovery-"));
  const dirtyFile = join(projectDir, "canvas", ".cowart-content-dirty");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  await assert.rejects(
    writeCowartFocusRequest({ projectDir }, { requestId: "invalid" }),
    /Invalid local creative focus request/,
  );
  assert.deepEqual(await readCowartContentRevision({ projectDir }), {
    version: 1,
    revision: 0,
    state: "updating",
    updatedAt: null,
  });

  await writeCowartViewState({ projectDir }, {
    version: 1,
    currentPageId: "page:page",
    camera: { x: 1, y: 2, z: 1 },
  });

  const recovered = await readCowartContentRevision({ projectDir });
  assert.equal(recovered.revision, 1);
  assert.equal(recovered.state, "clean");
  assert.equal(typeof recovered.updatedAt, "string");
  await assert.rejects(stat(dirtyFile), { code: "ENOENT" });
});

test("a corrupt content revision fails closed with a typed storage error", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-corrupt-"));
  const canvasDir = join(projectDir, "canvas");
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await mkdir(canvasDir, { recursive: true });
  await writeFile(join(canvasDir, "cowart-content-revision.json"), "{not-json\n");

  await assert.rejects(
    readCowartContentRevision({ projectDir }),
    (error) => (
      error?.name === "CowartStorageError" &&
      error?.code === "COWART_CONTENT_REVISION_CORRUPT" &&
      error?.retryable === false
    ),
  );
});

test("full canvas state returns a stable clean revision and refuses dirty content", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-full-state-"));
  const canvasDir = join(projectDir, "canvas");
  const dirtyFile = join(canvasDir, ".cowart-content-dirty");
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await mkdir(canvasDir, { recursive: true });
  await writeFile(
    join(canvasDir, "cowart-canvas.json"),
    `${JSON.stringify(canvasSnapshot())}\n`,
  );
  await writeFile(
    join(canvasDir, "cowart-content-revision.json"),
    `${JSON.stringify({ version: 1, revision: 5, updatedAt: "2026-08-30T01:00:00.000Z" })}\n`,
  );

  const state = await readCowartCanvasState({ projectDir });
  assert.equal(state.snapshot.store["page:page"].name, "Page 1");
  assert.deepEqual(state.contentRevision, {
    version: 1,
    revision: 5,
    state: "clean",
    updatedAt: "2026-08-30T01:00:00.000Z",
  });

  await writeFile(dirtyFile, "dirty\n");
  await assert.rejects(
    readCowartCanvasState({ projectDir }),
    (error) => (
      error?.code === "COWART_WRITE_BUSY" &&
      error?.retryable === true &&
      error?.httpStatus === 423
    ),
  );
});

test("symlink aliases share one canonical content revision", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cowart-revision-alias-"));
  const canonicalProject = join(root, "canonical-project");
  const aliasProject = join(root, "alias-project");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(canonicalProject, { recursive: true });
  await symlink(canonicalProject, aliasProject, "dir");

  const first = await writeCowartFocusRequest({ projectDir: aliasProject }, {
    requestId: "focus-alias",
    pageId: "page:page",
    shapeIds: ["shape:first"],
    bounds: { x: 0, y: 0, width: 10, height: 10 },
  });
  const canonicalRevision = await readCowartContentRevision({
    projectDir: canonicalProject,
  });
  const aliasRevision = await readCowartContentRevision({ projectDir: aliasProject });

  assert.equal(first.revision, 1);
  assert.deepEqual(aliasRevision, canonicalRevision);
  assert.equal(canonicalRevision.revision, 1);
  assert.equal(canonicalRevision.state, "clean");
});

test("detached content capabilities drain before one shared revision commit", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-detached-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  let detachedResults;

  const operationResult = await withCowartCanvasTransaction(
    { projectDir },
    (transaction) => {
      detachedResults = Promise.all([
        transaction.writeFocusRequest({
          requestId: "focus-detached-one",
          pageId: "page:page",
          shapeIds: ["shape:one"],
          bounds: { x: 0, y: 0, width: 10, height: 10 },
        }),
        transaction.writeFocusRequest({
          requestId: "focus-detached-two",
          pageId: "page:page",
          shapeIds: ["shape:two"],
          bounds: { x: 20, y: 20, width: 10, height: 10 },
        }),
      ]);
      return "callback-returned";
    },
  );
  const results = await detachedResults;

  assert.equal(operationResult, "callback-returned");
  assert.deepEqual(results.map((result) => result.revision), [1, 1]);
  assert.equal((await readCowartContentRevision({ projectDir })).revision, 1);
});

test("the repository check script validates the canvas revision state machine", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.match(
    packageJson.scripts.check,
    /node --check \.\/src\/runtime\/canvasRevision\.js/,
  );
});

test("lock release failure cannot replace the original transaction error", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-error-priority-"));
  const lockPath = join(projectDir, "canvas", ".cowart-canvas.lock");
  const operationError = new Error("primary transaction failure");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  await assert.rejects(
    withCowartCanvasTransaction({ projectDir }, async () => {
      await rm(lockPath, { recursive: true, force: true });
      await mkdir(lockPath, { recursive: true });
      await writeFile(join(lockPath, "block-release"), "blocked\n");
      throw operationError;
    }),
    (error) => (
      error === operationError &&
      error.suppressed?.some((suppressed) => suppressed?.code === "ENOTEMPTY")
    ),
  );
});

const nonExtensiblePrimaryErrorCases = [
  {
    name: "a frozen primary error",
    create: () => Object.freeze(new Error("frozen primary failure")),
  },
  {
    name: "a non-extensible primary error",
    create: () => Object.preventExtensions(new Error("non-extensible primary failure")),
  },
  {
    name: "a primary error with a read-only suppressed property",
    create: () => {
      const error = new Error("read-only suppressed primary failure");
      Object.defineProperty(error, "suppressed", {
        configurable: false,
        enumerable: false,
        value: [],
        writable: false,
      });
      return error;
    },
  },
];

for (const errorCase of nonExtensiblePrimaryErrorCases) {
  test(`lock release failure preserves ${errorCase.name}`, async (t) => {
    const projectDir = await mkdtemp(join(tmpdir(), "cowart-revision-rigid-error-"));
    const lockPath = join(projectDir, "canvas", ".cowart-canvas.lock");
    const primaryError = errorCase.create();
    t.after(() => rm(projectDir, { recursive: true, force: true }));

    await assert.rejects(
      withCowartCanvasTransaction({ projectDir }, async () => {
        await rm(lockPath, { recursive: true, force: true });
        await mkdir(lockPath, { recursive: true });
        await writeFile(join(lockPath, "block-release"), "blocked\n");
        throw primaryError;
      }),
      (error) => error === primaryError,
    );
  });
}
