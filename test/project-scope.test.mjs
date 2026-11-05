import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  readCowartCanvasState,
  saveCowartCanvasSnapshot,
  withCowartCanvasTransaction,
  writeCowartFocusRequest,
  writeCowartPageAsset,
  writeCowartSelectionState,
  writeCowartViewState,
} from "../mcp/lib/canvas-storage.mjs";
import { resolveCowartScope } from "../mcp/lib/plugin-root.mjs";
import {
  readProjectLibrary,
  saveProductMaster,
} from "../mcp/lib/project-library.mjs";

function preserveEnv(names) {
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

function waitForWorkerMessage(child, expectedType, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for worker message ${expectedType}.`));
    }, timeoutMs);
    const onMessage = (message) => {
      if (message?.type !== expectedType) return;
      cleanup();
      resolve(message);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`Writer worker exited before ${expectedType}: code=${code}, signal=${signal}.`));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.off("message", onMessage);
      child.off("exit", onExit);
    };
    child.on("message", onMessage);
    child.on("exit", onExit);
  });
}

function childExitResult(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return null;
}

function waitForChildExitWithin(child, timeoutMs) {
  const exited = childExitResult(child);
  if (exited) return Promise.resolve(exited);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting ${timeoutMs}ms for child process to exit.`));
    }, timeoutMs);
    const onExit = (code, signal) => {
      cleanup();
      resolve({ code, signal });
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.off("exit", onExit);
    };
    child.on("exit", onExit);
    const exitedAfterSubscription = childExitResult(child);
    if (exitedAfterSubscription) {
      cleanup();
      resolve(exitedAfterSubscription);
    }
  });
}

async function waitForChildExit(child, {
  timeoutMs = 2_000,
  termTimeoutMs = 500,
  killTimeoutMs = 500,
} = {}) {
  try {
    return await waitForChildExitWithin(child, timeoutMs);
  } catch {
    if (!childExitResult(child)) child.kill("SIGTERM");
  }
  try {
    return await waitForChildExitWithin(child, termTimeoutMs);
  } catch {
    if (!childExitResult(child)) child.kill("SIGKILL");
  }
  try {
    return await waitForChildExitWithin(child, killTimeoutMs);
  } catch (error) {
    throw new Error(
      `Child process did not exit after SIGKILL within ${killTimeoutMs}ms.`,
      { cause: error },
    );
  }
}

async function stopWorker(child) {
  await waitForChildExit(child, {
    timeoutMs: 0,
    termTimeoutMs: 500,
    killTimeoutMs: 500,
  });
}

function testProductMaster(id = "test-product") {
  return {
    id,
    name: "Test Product",
    defaultVariantId: "default",
    variants: [{
      id: "default",
      name: "Default",
      references: [{
        id: "front",
        path: `product-masters/${id}/assets/front.png`,
        role: "subject",
        strength: "strict",
      }],
    }],
  };
}

test("waitForChildExit observes a child that already exited", async (t) => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], {
    stdio: "ignore",
  });
  t.after(() => stopWorker(child));

  await once(child, "exit");
  const result = await waitForChildExit(child, { timeoutMs: 25 });

  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
});

test("waitForChildExit escalates an unresponsive child to SIGKILL", async (t) => {
  const child = spawn(process.execPath, [
    "-e",
    'process.on("SIGTERM", () => {}); process.send({ type: "READY" }); setInterval(() => {}, 1_000);',
  ], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  t.after(() => stopWorker(child));
  await waitForWorkerMessage(child, "READY");

  const result = await waitForChildExit(child, {
    timeoutMs: 10,
    termTimeoutMs: 25,
    killTimeoutMs: 500,
  });

  assert.equal(result.code, null);
  assert.equal(result.signal, "SIGKILL");
});

test("project reads and writes fail closed without explicit scope and leave cwd untouched", async (t) => {
  const cwd = process.cwd();
  const restoreEnv = preserveEnv([
    "COWART_PROJECT_DIR",
    "COWART_CANVAS_DIR",
    "COWART_ACCESS_MODE",
  ]);
  const temporaryCwd = await mkdtemp(join(tmpdir(), "cowart-no-scope-"));
  t.after(async () => {
    process.chdir(cwd);
    restoreEnv();
    await rm(temporaryCwd, { recursive: true, force: true });
  });

  delete process.env.COWART_PROJECT_DIR;
  delete process.env.COWART_CANVAS_DIR;
  delete process.env.COWART_ACCESS_MODE;
  process.chdir(temporaryCwd);

  await assert.rejects(
    readCowartCanvasState({}),
    (error) => error?.code === "COWART_PROJECT_SCOPE_REQUIRED" && error?.httpStatus === 428,
  );
  await assert.rejects(
    writeCowartViewState({}, {
      version: 1,
      currentPageId: null,
      camera: { x: 0, y: 0, z: 1 },
    }),
    (error) => error?.code === "COWART_PROJECT_SCOPE_REQUIRED" && error?.httpStatus === 428,
  );
  await assert.rejects(
    readProjectLibrary({}),
    (error) => error?.code === "COWART_PROJECT_SCOPE_REQUIRED" && error?.httpStatus === 428,
  );
  await assert.rejects(
    saveProductMaster({}, {
      ...testProductMaster(),
    }),
    (error) => error?.code === "COWART_PROJECT_SCOPE_REQUIRED" && error?.httpStatus === 428,
  );
  assert.deepEqual(await readdir(temporaryCwd), []);
});

test("scope resolver preserves a symlink alias while canonicalizing its lock key", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cowart-scope-alias-"));
  const canonicalProject = join(root, "canonical-project");
  const requestedProject = resolve(root, "project-alias");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(canonicalProject, { recursive: true });
  await symlink(canonicalProject, requestedProject, "dir");

  const scope = resolveCowartScope(
    { projectDir: requestedProject },
    { COWART_PLUGIN_ROOT: join(root, "plugin-root") },
  );

  assert.equal(scope.projectDir, requestedProject);
  assert.equal(scope.canvasDir, join(requestedProject, "canvas"));
  assert.equal(scope.scopeKey, join(realpathSync.native(canonicalProject), "canvas"));
});

test("scope resolver derives one source group and rejects mismatched paths", () => {
  const displayTmp = resolve("/tmp");
  const canonicalTmp = realpathSync.native("/tmp");
  const launchProject = join(canonicalTmp, "cowart-launch-project");
  const launchCanvas = join(launchProject, "canvas");

  assert.deepEqual(
    resolveCowartScope({ projectDir: "/tmp/cowart-project" }, {}),
    {
      projectDir: join(displayTmp, "cowart-project"),
      canvasDir: join(displayTmp, "cowart-project", "canvas"),
      accessMode: "readwrite",
      scopeKey: join(canonicalTmp, "cowart-project", "canvas"),
      source: "args",
    },
  );
  assert.equal(
    resolveCowartScope({ canvasDir: "/tmp/cowart-project/custom-canvas" }, {}).projectDir,
    join(displayTmp, "cowart-project"),
  );
  assert.deepEqual(
    resolveCowartScope({}, {
      COWART_PROJECT_DIR: launchProject,
      COWART_CANVAS_DIR: launchCanvas,
    }),
    {
      projectDir: launchProject,
      canvasDir: launchCanvas,
      accessMode: "readwrite",
      scopeKey: launchCanvas,
      source: "env",
    },
  );

  const argsWin = resolveCowartScope(
    { projectDir: "/tmp/args-project" },
    {
      COWART_PROJECT_DIR: "/tmp/env-project",
      COWART_CANVAS_DIR: "/tmp/env-project/custom-canvas",
    },
  );
  assert.equal(argsWin.projectDir, join(displayTmp, "args-project"));
  assert.equal(argsWin.canvasDir, join(displayTmp, "args-project", "canvas"));
  assert.equal(argsWin.scopeKey, join(canonicalTmp, "args-project", "canvas"));

  assert.throws(
    () => resolveCowartScope({
      projectDir: "/tmp/project-a",
      canvasDir: "/tmp/project-b/canvas",
    }, {}),
    (error) => error?.code === "COWART_SCOPE_MISMATCH" && error?.httpStatus === 400,
  );

  assert.equal(
    resolveCowartScope({
      projectDir: join(canonicalTmp, "dot-project"),
      canvasDir: join(canonicalTmp, "dot-project", "..archive"),
    }, {}).canvasDir,
    join(canonicalTmp, "dot-project", "..archive"),
  );
});

test("scope resolver rejects invalid access mode and plugin-root overlap", () => {
  const canonicalTmp = realpathSync.native("/tmp");
  assert.throws(
    () => resolveCowartScope({}, {
      COWART_PROJECT_DIR: join(canonicalTmp, "access-mode-project"),
      COWART_ACCESS_MODE: "read-only",
    }),
    (error) => error?.code === "COWART_INVALID_ACCESS_MODE" && error?.httpStatus === 400,
  );

  const pluginRoot = join(canonicalTmp, "simulated-plugin-root");
  assert.throws(
    () => resolveCowartScope({
      projectDir: canonicalTmp,
      canvasDir: join(pluginRoot, "canvas"),
    }, { COWART_PLUGIN_ROOT: pluginRoot }),
    (error) => error?.code === "COWART_SCOPE_MISMATCH",
  );
  assert.throws(
    () => resolveCowartScope({
      projectDir: join(canonicalTmp, "project-with-plugin"),
      canvasDir: join(canonicalTmp, "project-with-plugin", "canvas"),
    }, {
      COWART_PLUGIN_ROOT: join(canonicalTmp, "project-with-plugin", "canvas", "plugin-cache"),
    }),
    (error) => error?.code === "COWART_SCOPE_MISMATCH",
  );
});

test("readonly scope permits empty reads but rejects writes before creating storage", async (t) => {
  const restoreEnv = preserveEnv(["COWART_ACCESS_MODE"]);
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-readonly-"));
  t.after(async () => {
    restoreEnv();
    await rm(projectDir, { recursive: true, force: true });
  });
  process.env.COWART_ACCESS_MODE = "readonly";

  const state = await readCowartCanvasState({ projectDir });
  assert.equal(state.storage, "empty");
  assert.equal(state.snapshot, null);

  await assert.rejects(
    writeCowartViewState({ projectDir }, {
      version: 1,
      currentPageId: null,
      camera: { x: 0, y: 0, z: 1 },
    }),
    (error) => error?.code === "COWART_READ_ONLY" && error?.httpStatus === 403,
  );
  await assert.rejects(
    withCowartCanvasTransaction({ projectDir }, async () => "unexpected"),
    (error) => error?.code === "COWART_READ_ONLY" && error?.httpStatus === 403,
  );
  assert.deepEqual(await readdir(projectDir), []);
});

test("every public canvas writer honors readonly before any storage side effect", async (t) => {
  const restoreEnv = preserveEnv(["COWART_ACCESS_MODE"]);
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-readonly-writers-"));
  t.after(async () => {
    restoreEnv();
    await rm(projectDir, { recursive: true, force: true });
  });
  process.env.COWART_ACCESS_MODE = "readonly";

  const writes = [
    () => writeCowartPageAsset(
      { projectDir },
      {
        pageId: "page:test",
        fileName: "pixel.svg",
        dataUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E",
      },
    ),
    () => writeCowartFocusRequest({ projectDir }, {
      requestId: "focus-test",
      pageId: "page:test",
      shapeIds: ["shape:test"],
      bounds: { x: 0, y: 0, width: 1, height: 1 },
    }),
    () => saveCowartCanvasSnapshot({ projectDir }, { schema: {}, store: {} }),
    () => writeCowartSelectionState({ projectDir }, { selectedShapes: [] }),
    () => writeCowartViewState({ projectDir }, {
      version: 1,
      currentPageId: null,
      camera: { x: 0, y: 0, z: 1 },
    }),
  ];

  for (const write of writes) {
    await assert.rejects(
      write(),
      (error) => error?.code === "COWART_READ_ONLY" && error?.httpStatus === 403,
    );
  }
  assert.deepEqual(await readdir(projectDir), []);
});

test("a nested transaction cannot switch canvas scope", async (t) => {
  const projectA = await mkdtemp(join(tmpdir(), "cowart-scope-a-"));
  const projectB = await mkdtemp(join(tmpdir(), "cowart-scope-b-"));
  t.after(async () => {
    await Promise.all([
      rm(projectA, { recursive: true, force: true }),
      rm(projectB, { recursive: true, force: true }),
    ]);
  });

  await withCowartCanvasTransaction({ projectDir: projectA }, async () => {
    await assert.rejects(
      withCowartCanvasTransaction({ projectDir: projectB }, async () => "unexpected"),
      (error) => error?.code === "COWART_CROSS_SCOPE_TRANSACTION" && error?.httpStatus === 400,
    );
  });
  await assert.rejects(stat(join(projectB, "canvas")), { code: "ENOENT" });
});

test("same-scope nested transactions reuse one lock", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-nested-"));
  const lockPath = join(projectDir, "canvas", ".cowart-canvas.lock");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  await withCowartCanvasTransaction({ projectDir }, async (outerTransaction) => {
    assert.equal((await stat(lockPath)).isDirectory(), true);
    await withCowartCanvasTransaction(
      { canvasDir: join(projectDir, "canvas") },
      async (innerTransaction) => {
        assert.equal(innerTransaction, outerTransaction);
        assert.equal((await stat(lockPath)).isDirectory(), true);
      },
    );
  });
  await assert.rejects(stat(lockPath), { code: "ENOENT" });
});

test("async work that outlives a transaction must acquire a fresh lock", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-late-transaction-"));
  const lockPath = join(projectDir, "canvas", ".cowart-canvas.lock");
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  let releaseLateWork;
  const lateGate = new Promise((resolve) => {
    releaseLateWork = resolve;
  });
  let lateWrite;
  await withCowartCanvasTransaction({ projectDir }, async () => {
    lateWrite = (async () => {
      await lateGate;
      return withCowartCanvasTransaction({ projectDir }, async () => (
        (await stat(lockPath)).isDirectory()
      ));
    })();
  });

  releaseLateWork();
  assert.equal(await lateWrite, true);
  await assert.rejects(stat(lockPath), { code: "ENOENT" });
});

test("transaction write capabilities cannot be retained past lock release", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-retained-transaction-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  let retainedTransaction;

  await withCowartCanvasTransaction({ projectDir }, async (transaction) => {
    retainedTransaction = transaction;
  });

  await assert.rejects(
    async () => retainedTransaction.writeViewState({
        version: 1,
        currentPageId: null,
        camera: { x: 0, y: 0, z: 1 },
      }),
    (error) => error?.code === "COWART_TRANSACTION_CLOSED",
  );
  await assert.rejects(
    stat(join(projectDir, "canvas", "cowart-view-state.json")),
    { code: "ENOENT" },
  );
});

test("transaction drains detached capabilities before releasing its lock", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-detached-capability-"));
  const canvasDir = join(projectDir, "canvas");
  const fifoPath = join(canvasDir, "cowart-canvas.json");
  const viewStatePath = join(canvasDir, "cowart-view-state.json");
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await mkdir(canvasDir, { recursive: true });
  const fifoResult = spawnSync("mkfifo", [fifoPath], { encoding: "utf8" });
  assert.equal(fifoResult.status, 0, fifoResult.stderr);

  let markCapabilitiesStarted;
  const capabilitiesStarted = new Promise((resolve) => {
    markCapabilitiesStarted = resolve;
  });
  let detachedRead;
  let detachedWrite;
  const transactionPromise = withCowartCanvasTransaction({ projectDir }, (transaction) => {
    detachedRead = transaction.readCanvasState({ hydrateAssets: false });
    detachedWrite = transaction.writeViewState({
      version: 1,
      currentPageId: null,
      camera: { x: 12, y: 34, z: 1.5 },
    });
    markCapabilitiesStarted();
    return "callback-returned";
  });
  await capabilitiesStarted;

  try {
    await assert.rejects(
      withCowartCanvasTransaction({ projectDir }, async () => "unexpected"),
      (error) => error?.code === "COWART_WRITE_BUSY",
    );
  } finally {
    await writeFile(fifoPath, '{"schema":{},"store":{}}\n');
  }

  assert.equal(await transactionPromise, "callback-returned");
  await Promise.all([detachedRead, detachedWrite]);
  assert.deepEqual(
    JSON.parse(await readFile(viewStatePath, "utf8")).camera,
    { x: 12, y: 34, z: 1.5 },
  );
  await assert.rejects(
    stat(join(canvasDir, ".cowart-canvas.lock")),
    { code: "ENOENT" },
  );
});

test("separate writers get a bounded busy error and can retry after release", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-writers-"));
  const workerPath = fileURLToPath(
    new URL("./fixtures/canvas-writer-worker.mjs", import.meta.url),
  );
  const worker = spawn(process.execPath, [workerPath, projectDir], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  worker.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    await stopWorker(worker);
    await rm(projectDir, { recursive: true, force: true });
  });

  await waitForWorkerMessage(worker, "READY").catch((error) => {
    throw new Error(`${error.message}${stderr ? `\n${stderr}` : ""}`);
  });

  const startedAt = Date.now();
  await assert.rejects(
    withCowartCanvasTransaction({ projectDir }, async () => "unexpected"),
    (error) => (
      error?.code === "COWART_WRITE_BUSY" &&
      error?.httpStatus === 423 &&
      error?.retryable === true
    ),
  );
  assert.ok(Date.now() - startedAt <= 1_500, "write contention must fail within 1.5 seconds");

  const exitPromise = waitForChildExit(worker);
  worker.send({ type: "RELEASE" });
  await waitForWorkerMessage(worker, "RELEASED");
  const exitResult = await exitPromise;
  assert.equal(exitResult.code, 0, stderr);

  assert.equal(
    await withCowartCanvasTransaction({ projectDir }, async () => "saved"),
    "saved",
  );
  await assert.rejects(
    stat(join(projectDir, "canvas", ".cowart-canvas.lock")),
    { code: "ENOENT" },
  );
});

test("product master saves participate in the shared canvas writer lock", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-writer-"));
  const workerPath = fileURLToPath(
    new URL("./fixtures/canvas-writer-worker.mjs", import.meta.url),
  );
  const worker = spawn(process.execPath, [workerPath, projectDir], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  worker.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    await stopWorker(worker);
    await rm(projectDir, { recursive: true, force: true });
  });
  await waitForWorkerMessage(worker, "READY").catch((error) => {
    throw new Error(`${error.message}${stderr ? `\n${stderr}` : ""}`);
  });

  await assert.rejects(
    saveProductMaster({ projectDir }, testProductMaster()),
    (error) => error?.code === "COWART_WRITE_BUSY" && error?.retryable === true,
  );

  const exitPromise = waitForChildExit(worker);
  worker.send({ type: "RELEASE" });
  await waitForWorkerMessage(worker, "RELEASED");
  const exitResult = await exitPromise;
  assert.equal(exitResult.code, 0, stderr);
  const saved = await saveProductMaster({ projectDir }, testProductMaster());
  assert.equal(saved.productMaster.id, "test-product");
});

test("start-canvas refuses an implicit caller directory and never installs dependencies", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "cowart-start-no-scope-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const scriptPath = fileURLToPath(new URL("../scripts/start-canvas.sh", import.meta.url));
  const env = { ...process.env, PATH: "/usr/bin:/bin" };
  delete env.COWART_PROJECT_DIR;
  delete env.COWART_CANVAS_DIR;

  const result = spawnSync("/bin/bash", [scriptPath], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 3_000,
  });

  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stderr, /COWART_PROJECT_DIR|project directory|Usage:/i);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /npm install/i);
  assert.deepEqual(await readdir(cwd), []);
});
