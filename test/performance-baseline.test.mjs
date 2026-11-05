import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repositoryDir = new URL("..", import.meta.url);
const scriptPath = new URL("../scripts/measure-widget-performance.mjs", import.meta.url);

function comparablePerformanceReport() {
  return {
    kind: "local-creative-canvas-performance-baseline",
    environment: {
      platform: "darwin",
      architecture: "arm64",
      cpuModel: "Synthetic CPU",
      logicalCpuCount: 8,
      chrome: "Google Chrome 151.0.7922.174",
    },
    config: { scenario: "all", iterations: 3, idleSeconds: 5 },
    fixture: { pageCount: 1, imageShapeCount: 50, imageAssetCount: 50 },
    bundle: { widgetBytes: 100 },
    scenarios: {
      startup: {
        method: "navigationStart until window.__cowartEditor is usable",
        editorReady: { p95Ms: 20 },
      },
      panel: {
        method: "click to external prompt input visible",
        openToVisible: { p95Ms: 12 },
      },
      canvas50Images: {
        method: "72 requestAnimationFrame camera updates",
        frame: { p95Ms: 17 },
      },
      idle: {
        method: "warm bridge counters then observe without input",
        fullSnapshotReads: 3,
        totalWrites: 10,
      },
    },
  };
}

test("the synthetic fixture materializes exactly fifty image shapes and assets", async () => {
  const { loadFixtureConfig, materializeCanvasFixture, summarizeCanvasSnapshot } = await import(
    "../scripts/measure-widget-performance.mjs"
  );

  const fixture = await loadFixtureConfig();
  const snapshot = await materializeCanvasFixture(fixture);
  const summary = summarizeCanvasSnapshot(snapshot);

  assert.equal(fixture.imageCount, 50);
  assert.equal(fixture.snapshotSchema.sequences["com.tldraw.shape.image"], 5);
  assert.equal(fixture.snapshotSchema.sequences["com.tldraw.asset.image"], 6);
  assert.deepEqual(snapshot.schema, fixture.snapshotSchema);
  assert.deepEqual(summary, {
    pageCount: 1,
    imageShapeCount: 50,
    imageAssetCount: 50,
  });
});

test("dry-run writes a structured synthetic baseline report", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "cowart-perf-test-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const outputPath = join(tempDir, "baseline.json");

  await execFileAsync(
    process.execPath,
    [scriptPath.pathname, "--dry-run", "--output", outputPath],
    { cwd: repositoryDir.pathname },
  );
  const report = JSON.parse(await readFile(outputPath, "utf8"));

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.kind, "local-creative-canvas-performance-baseline");
  assert.equal(report.config.dryRun, true);
  assert.equal(report.release.versions.consistent, true);
  assert.deepEqual(report.fixture, {
    pageCount: 1,
    imageShapeCount: 50,
    imageAssetCount: 50,
  });
});

test("the CLI rejects non-positive iteration counts with an actionable error", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "cowart-perf-test-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const outputPath = join(tempDir, "baseline.json");

  await assert.rejects(
    execFileAsync(
      process.execPath,
      [scriptPath.pathname, "--dry-run", "--iterations", "0", "--output", outputPath],
      { cwd: repositoryDir.pathname },
    ),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /--iterations must be a positive integer/);
      return true;
    },
  );
});

test("idle-120s forces the report duration while preserving other CLI options", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "cowart-perf-test-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const outputPath = join(tempDir, "baseline.json");

  await execFileAsync(
    process.execPath,
    [
      scriptPath.pathname,
      "--dry-run",
      "--scenario",
      "idle-120s",
      "--idle-seconds",
      "1",
      "--iterations",
      "2",
      "--output",
      outputPath,
    ],
    { cwd: repositoryDir.pathname },
  );
  const report = JSON.parse(await readFile(outputPath, "utf8"));

  assert.equal(report.config.scenario, "idle-120s");
  assert.equal(report.config.idleSeconds, 120);
  assert.equal(report.config.iterations, 2);
});

test("measurement workspaces stay under OS temp and are removed after use", async () => {
  const { withTemporaryMeasurementWorkspace } = await import(
    "../scripts/measure-widget-performance.mjs"
  );
  const osTempDir = await realpath(tmpdir());
  let workspaceRoot;

  await withTemporaryMeasurementWorkspace(async (workspace) => {
    workspaceRoot = await realpath(workspace.rootDir);
    assert.ok(workspaceRoot.startsWith(`${osTempDir}/`));
    assert.ok(workspace.projectDir.startsWith(`${workspaceRoot}/`));
    assert.ok(workspace.canvasDir.startsWith(`${workspaceRoot}/`));
    assert.ok(workspace.profileDir.startsWith(`${workspaceRoot}/`));
  });

  await assert.rejects(access(workspaceRoot), { code: "ENOENT" });
});

test("the synthetic bridge ignores client paths and rejects tools outside its whitelist", async () => {
  const {
    createSyntheticToolDispatcher,
    loadFixtureConfig,
    materializeCanvasFixture,
    withTemporaryMeasurementWorkspace,
  } = await import("../scripts/measure-widget-performance.mjs");

  await withTemporaryMeasurementWorkspace(async (workspace) => {
    const snapshot = await materializeCanvasFixture(await loadFixtureConfig());
    await writeFile(join(workspace.canvasDir, "cowart-canvas.json"), JSON.stringify(snapshot));
    const dispatcher = await createSyntheticToolDispatcher(workspace);

    const result = await dispatcher.dispatch({
      name: "get_cowart_canvas_state",
      arguments: { projectDir: "/forbidden/project", canvasDir: "/forbidden/canvas" },
    });

    assert.equal(result.structuredContent.canvasDir, workspace.canvasDir);
    assert.equal(result.structuredContent.projectDir, workspace.projectDir);
    assert.deepEqual(result.structuredContent.contentRevision, {
      version: 1,
      revision: 0,
      state: "clean",
      updatedAt: null,
    });
    await assert.rejects(
      dispatcher.dispatch({ name: "download_cowart_file", arguments: {} }),
      /not allowed by the synthetic performance bridge/,
    );
  });
});

test("the synthetic bridge counts lightweight revision reads separately from full snapshots", async () => {
  const {
    createSyntheticToolDispatcher,
    loadFixtureConfig,
    materializeCanvasFixture,
    withTemporaryMeasurementWorkspace,
  } = await import("../scripts/measure-widget-performance.mjs");

  await withTemporaryMeasurementWorkspace(async (workspace) => {
    const snapshot = await materializeCanvasFixture(await loadFixtureConfig());
    await writeFile(join(workspace.canvasDir, "cowart-canvas.json"), JSON.stringify(snapshot));
    const dispatcher = await createSyntheticToolDispatcher(workspace);

    const result = await dispatcher.dispatch({
      name: "get_cowart_content_revision",
      arguments: { projectDir: "/forbidden/project", canvasDir: "/forbidden/canvas" },
    });
    const counters = dispatcher.snapshotCounters();

    assert.deepEqual(result.structuredContent, {
      version: 1,
      revision: 0,
      state: "clean",
      updatedAt: null,
    });
    assert.equal(counters.revisionReads, 1);
    assert.equal(counters.fullSnapshotReads, 0);
    assert.equal(counters.toolCalls.get_cowart_content_revision, 1);
  });
});

test("idle scenario reports aggregate and per-iteration revision reads", async () => {
  const { buildScenarioMetrics } = await import("../scripts/measure-widget-performance.mjs");
  const idleSamples = [
    {
      actualDurationMs: 5_001,
      revisionReads: 2,
      fullSnapshotReads: 0,
      viewWrites: 0,
      selectionWrites: 0,
      canvasWrites: 0,
      toolCalls: { get_cowart_content_revision: 2 },
    },
    {
      actualDurationMs: 5_002,
      revisionReads: 1,
      fullSnapshotReads: 0,
      viewWrites: 0,
      selectionWrites: 0,
      canvasWrites: 0,
      toolCalls: { get_cowart_content_revision: 1 },
    },
  ];

  const scenarios = buildScenarioMetrics({
    options: { scenario: "idle", idleSeconds: 5 },
    startupSamples: [],
    fcpSamples: [],
    panelSamples: [],
    panelInputCounts: [],
    frameSamples: [],
    canvasCounts: [],
    idleSamples,
  });

  assert.equal(scenarios.idle.revisionReads, 3);
  assert.equal(scenarios.idle.fullSnapshotReads, 0);
  assert.equal(scenarios.idle.totalWrites, 0);
  assert.deepEqual(scenarios.idle.perIteration, idleSamples);
});

test("package.json exposes the repeatable widget performance command", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

  assert.equal(packageJson.scripts["perf:widget"], "node ./scripts/measure-widget-performance.mjs");
});

test("release cache integrity covers the product shell and product workflow", async () => {
  const { CRITICAL_CACHE_FILES } = await import("../scripts/measure-widget-performance.mjs");

  assert.deepEqual(CRITICAL_CACHE_FILES, [
    "src/App.jsx",
    "src/main.jsx",
    "src/cowartClient.js",
    "src/prompts/ExternalPromptComposer.jsx",
    "src/prompts/externalPrompt.js",
    "src/prompts/promptDraft.js",
    "src/prompts/promptSubmission.js",
    "src/prompts/promptComposer.css",
    "src/runtime/CanvasErrorBoundary.jsx",
    "src/runtime/canvasRuntime.js",
    "src/runtime/canvasSaveController.js",
    "src/runtime/canvasStatus.css",
    "src/shell/CanvasShell.jsx",
    "src/shell/shellState.js",
    "src/shell/shell.css",
    "src/design/tokens.css",
    "src/products/ProductShelf.jsx",
    "src/products/productShelfState.js",
    "src/products/productShelf.css",
    "src/products/productWorkspace.js",
    "mcp/server.mjs",
    "mcp/lib/project-library.mjs",
    "mcp/lib/cowart-static-widget.mjs",
    "mcp/lib/native-widget-artifact.mjs",
    "assets/widget/canvas.html",
    "assets/widget/manifest.json",
    "scripts/start-mcp.mjs",
    "scripts/setup-plugin.mjs",
    "vite.config.js",
  ]);
});

test("one mismatched critical cache file makes the aggregate integrity check fail", async (t) => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const {
    CRITICAL_CACHE_FILES,
    compareCriticalCacheDirectories,
  } = await import("../scripts/measure-widget-performance.mjs");
  const root = await mkdtemp(join(tmpdir(), "cowart-critical-cache-"));
  const sourceDir = join(root, "source");
  const installedDir = join(root, "installed");
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const relativePath of CRITICAL_CACHE_FILES) {
    await mkdir(dirname(join(sourceDir, relativePath)), { recursive: true });
    await mkdir(dirname(join(installedDir, relativePath)), { recursive: true });
    await writeFile(join(sourceDir, relativePath), `same:${relativePath}`);
    await writeFile(join(installedDir, relativePath), `same:${relativePath}`);
  }
  for (const relativePath of [
    "src/main.jsx",
    "src/prompts/ExternalPromptComposer.jsx",
    "mcp/lib/project-library.mjs",
  ]) {
    await writeFile(join(installedDir, relativePath), `stale:${relativePath}`);
    const result = await compareCriticalCacheDirectories(sourceDir, installedDir);
    assert.equal(result.allCriticalCodeMatches, false, relativePath);
    assert.equal(result.criticalCode[relativePath].match, false, relativePath);
    assert.equal(result.criticalCode["src/design/tokens.css"].match, true, relativePath);
    await writeFile(join(installedDir, relativePath), `same:${relativePath}`);
  }
});

test("panel timing targets the visible shell trigger and rejects hidden controls", async () => {
  const source = await readFile(scriptPath, "utf8");

  assert.match(
    source,
    /button\[aria-label=["']套用外部提示词["']\]/u,
  );
  assert.match(source, /trigger\.hidden/u);
  assert.match(source, /trigger\.disabled/u);
  assert.match(source, /getComputedStyle\(trigger\)/u);
  assert.match(source, /style\.display\s*===\s*["']none["']/u);
  assert.match(source, /style\.visibility\s*===\s*["']hidden["']/u);
  assert.match(source, /Number\(style\.opacity\)\s*===\s*0/u);
  assert.match(source, /getBoundingClientRect\(\)/u);
  assert.match(source, /rect\.width\s*<=\s*0\s*\|\|\s*rect\.height\s*<=\s*0/u);
  assert.match(
    source,
    /click visible button aria-label=套用外部提示词 to external prompt input visible and usable/u,
  );
  assert.doesNotMatch(
    source,
    /querySelector\(['"]\[aria-label=["']打开视觉风格库["']\]['"]\)/u,
  );
});

test("a missing installed artifact preserves its known source checksum in release diagnostics", async (t) => {
  const { compareCriticalCacheDirectories } = await import("../scripts/measure-widget-performance.mjs");
  const root = await mkdtemp(join(tmpdir(), "cowart-missing-artifact-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "canvas.html"), "prebuilt widget");
  const result = await compareCriticalCacheDirectories(root, join(root, "missing-install"), ["canvas.html"]);
  assert.match(result.criticalCode["canvas.html"].sourceSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.criticalCode["canvas.html"].installedSha256, null);
  assert.equal(result.allCriticalCodeMatches, false);
});

test("the performance harness rejects invalid classic scripts without rewriting them", async () => {
  const { prepareDirectBrowserWidgetHtml } = await import(
    "../scripts/measure-widget-performance.mjs"
  );
  const html = "<html><body><script>(() => import.meta.url)();</script></body></html>";

  assert.throws(() => prepareDirectBrowserWidgetHtml(html), /classic script.*does not parse/);
  const validHtml = "<html><body><script>globalThis.ready=true</script></body></html>";
  assert.equal(prepareDirectBrowserWidgetHtml(validHtml), validHtml);
});

test("count distributions are not mislabeled as milliseconds", async () => {
  const { metricDistribution } = await import("../scripts/measure-widget-performance.mjs");

  assert.deepEqual(metricDistribution([50], { unit: "count" }), {
    unit: "count",
    samples: [50],
    count: 1,
    p50: 50,
    p95: 50,
  });
});

test("child termination escalates to SIGKILL and waits for process exit", async (t) => {
  const { terminateChildProcess } = await import("../scripts/measure-widget-performance.mjs");
  const child = spawn(
    process.execPath,
    [
      "-e",
      'process.on("SIGTERM", () => {}); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);',
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Test child did not become ready.")), 1_000);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      reject(new Error(`Test child exited before readiness: code=${code} signal=${signal}`));
    });
    child.stdout.setEncoding("utf8");
    child.stdout.once("data", (chunk) => {
      clearTimeout(timer);
      assert.match(chunk, /ready/);
      resolve();
    });
  });
  const childPid = child.pid;

  await terminateChildProcess(child, { termTimeoutMs: 25, killTimeoutMs: 500 });

  assert.equal(child.signalCode, "SIGKILL");
  assert.throws(
    () => process.kill(childPid, 0),
    (error) => error.code === "ESRCH",
  );
});

test("Chrome close waits, escalates, and returns only after process exit", async (t) => {
  const { closeChrome } = await import("../scripts/measure-widget-performance.mjs");
  const child = spawn(
    process.execPath,
    [
      "-e",
      'process.on("SIGTERM", () => {}); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);',
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Test Chrome child did not become ready.")), 1_000);
    child.once("error", reject);
    child.stdout.setEncoding("utf8");
    child.stdout.once("data", (chunk) => {
      clearTimeout(timer);
      assert.match(chunk, /ready/);
      resolve();
    });
  });
  const calls = [];
  const fakeCdp = {
    async send(method) {
      calls.push(method);
    },
    close() {
      calls.push("socket.close");
    },
  };
  const childPid = child.pid;

  await closeChrome(
    { child },
    fakeCdp,
    { gracefulTimeoutMs: 10, termTimeoutMs: 25, killTimeoutMs: 500 },
  );

  assert.deepEqual(calls, ["Browser.close", "socket.close"]);
  assert.equal(child.signalCode, "SIGKILL");
  assert.throws(
    () => process.kill(childPid, 0),
    (error) => error.code === "ESRCH",
  );
});

test("navigation rejection cancels its registered load waiter and preserves the original error", async () => {
  const { CdpClient, navigateToSyntheticWidget } = await import(
    "../scripts/measure-widget-performance.mjs"
  );
  const socket = {
    addEventListener() {},
    send() {},
    close() {},
  };
  const cdp = new CdpClient(socket);
  const navigationError = new Error("Page.navigate transport failed");
  cdp.send = async (method) => {
    assert.equal(method, "Page.navigate");
    throw navigationError;
  };

  await assert.rejects(
    navigateToSyntheticWidget(cdp, "http://127.0.0.1/widget", { loadTimeoutMs: 100 }),
    (error) => error === navigationError,
  );

  assert.equal(cdp.waiters.get("Page.loadEventFired")?.length ?? 0, 0);
});

test("navigation errorText cancels its load waiter without replacing the navigation error", async () => {
  const { CdpClient, navigateToSyntheticWidget } = await import(
    "../scripts/measure-widget-performance.mjs"
  );
  const socket = {
    addEventListener() {},
    send() {},
    close() {},
  };
  const cdp = new CdpClient(socket);
  cdp.send = async () => ({ errorText: "net::ERR_FAILED" });

  try {
    await assert.rejects(
      navigateToSyntheticWidget(cdp, "http://127.0.0.1/widget", { loadTimeoutMs: 1_000 }),
      (error) => error.message === "Synthetic Widget navigation failed: net::ERR_FAILED",
    );
    assert.equal(cdp.waiters.get("Page.loadEventFired")?.length ?? 0, 0);
  } finally {
    cdp.handleMessage(JSON.stringify({ method: "Page.loadEventFired", params: {} }));
  }
});

test("same-environment performance reports remain comparable and produce deltas", async () => {
  const { comparePerformanceReports } = await import("../scripts/measure-widget-performance.mjs");
  const baseline = comparablePerformanceReport();
  const current = structuredClone(baseline);
  current.bundle.widgetBytes = 120;
  current.scenarios.startup.editorReady.p95Ms = 25;

  const comparison = comparePerformanceReports(current, baseline);

  assert.equal(comparison.comparable, true);
  assert.deepEqual(comparison.reasons, []);
  assert.deepEqual(comparison.metrics.widgetBytes, {
    available: true,
    current: 120,
    baseline: 100,
    delta: 20,
    deltaPercent: 20,
  });
  assert.equal(comparison.metrics.startupP95Ms.delta, 5);
});

test("machine and run-configuration mismatches disable every delta with actionable reasons", async () => {
  const { comparePerformanceReports } = await import("../scripts/measure-widget-performance.mjs");
  const baseline = comparablePerformanceReport();
  const current = structuredClone(baseline);
  current.environment.architecture = "x64";
  current.environment.chrome = "Google Chrome 152.0.0.0";
  current.config.scenario = "startup";
  current.config.iterations = 4;
  current.config.idleSeconds = 10;
  current.fixture.imageShapeCount = 49;
  current.scenarios.panel.method = "different panel timing method";

  const comparison = comparePerformanceReports(current, baseline);

  assert.equal(comparison.comparable, false);
  assert.ok(comparison.reasons.some((reason) => reason.includes("environment.architecture")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("environment.chrome")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("config.scenario")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("config.iterations")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("config.idleSeconds")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("fixture")));
  assert.ok(comparison.reasons.some((reason) => reason.includes("scenarios.panel.method")));
  for (const metric of Object.values(comparison.metrics)) {
    assert.equal(metric.available, false);
    assert.match(metric.reason, /not comparable/i);
  }
});

test("workspace initialization failure still removes its partially initialized temp root", async () => {
  const { withTemporaryMeasurementWorkspace } = await import(
    "../scripts/measure-widget-performance.mjs"
  );
  const initializationError = new Error("synthetic workspace initialization failure");
  let workspaceRoot;
  let operationCalled = false;

  await assert.rejects(
    withTemporaryMeasurementWorkspace(
      async () => {
        operationCalled = true;
      },
      {
        async initializeWorkspace(workspace) {
          workspaceRoot = workspace.rootDir;
          await writeFile(join(workspace.rootDir, "partial-initialization"), "partial");
          throw initializationError;
        },
      },
    ),
    (error) => error === initializationError,
  );

  assert.equal(operationCalled, false);
  await assert.rejects(access(workspaceRoot), { code: "ENOENT" });
});

test("DevTools readiness fails immediately when Chrome has exited by signal", async () => {
  const { waitForDevToolsPort } = await import("../scripts/measure-widget-performance.mjs");
  const chrome = { exitCode: null, signalCode: "SIGTERM" };

  await assert.rejects(
    waitForDevToolsPort(chrome, "/synthetic-missing-profile", [], {
      timeoutMs: 25,
      pollIntervalMs: 1,
    }),
    /Chrome exited before CDP became ready.*signal SIGTERM/,
  );
});
