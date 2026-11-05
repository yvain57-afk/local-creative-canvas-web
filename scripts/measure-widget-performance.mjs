import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { cpus, homedir, totalmem, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { gzipSync } from "node:zlib";

import { generateKeyBetween } from "fractional-indexing";
import { assertClassicWidgetHtml } from "../mcp/lib/native-widget-artifact.mjs";

const DEFAULT_FIXTURE_URL = new URL("../test/fixtures/canvas-50-images.json", import.meta.url);
const REPOSITORY_URL = new URL("..", import.meta.url);
const REPOSITORY_DIR = fileURLToPath(REPOSITORY_URL);
const REPORT_KIND = "local-creative-canvas-performance-baseline";
const SCENARIOS = new Set(["all", "startup", "panel", "canvas-50-images", "idle", "idle-120s"]);
const SYNTHETIC_BRIDGE_TOOLS = new Set([
  "get_cowart_content_revision",
  "get_cowart_canvas_state",
  "save_cowart_canvas_state",
  "save_cowart_selection_state",
  "save_cowart_view_state",
  "read_cowart_page_asset",
]);
const HELP_TEXT = `Usage: node ./scripts/measure-widget-performance.mjs [options]

Options:
  --output <path>              Write the JSON report to this path.
  --idle-seconds <number>      Positive idle duration for all/idle scenarios.
  --iterations <integer>       Positive number of measurement samples.
  --scenario <name>            all, startup, panel, canvas-50-images, idle, idle-120s.
  --compare <report.json>      Add available metric deltas against an earlier report.
  --dry-run                    Validate fixture and release metadata only.
  --help                       Show this help.
`;
const execFileAsync = promisify(execFile);
const DEFAULT_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_TIMEOUT_MS = 20_000;
const EDITOR_READY_TIMEOUT_MS = 30_000;
const PANEL_READY_TIMEOUT_MS = 15_000;
export const CRITICAL_CACHE_FILES = Object.freeze([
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

export async function loadFixtureConfig(fixtureUrl = DEFAULT_FIXTURE_URL) {
  const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
  validateFixtureConfig(fixture);
  return fixture;
}

export async function materializeCanvasFixture(fixture) {
  validateFixtureConfig(fixture);
  const pageIndex = generateKeyBetween(null, null);
  const page = {
    id: fixture.page.id,
    typeName: "page",
    name: fixture.page.name,
    index: pageIndex,
    meta: {},
  };
  const snapshot = {
    schema: JSON.parse(JSON.stringify(fixture.snapshotSchema)),
    store: { [page.id]: page },
  };
  let previousShapeIndex = null;

  for (let index = 0; index < fixture.imageCount; index += 1) {
    const sequence = String(index + 1).padStart(2, "0");
    const svg = syntheticSvg(sequence, fixture.layout.imageWidth, fixture.layout.imageHeight);
    const assetId = `asset:performance-${sequence}`;
    const shapeIndex = generateKeyBetween(previousShapeIndex, null);
    previousShapeIndex = shapeIndex;
    const asset = {
      id: assetId,
      typeName: "asset",
      type: "image",
      props: {
        name: `synthetic-${sequence}.svg`,
        src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
        w: fixture.layout.imageWidth,
        h: fixture.layout.imageHeight,
        mimeType: fixture.asset.mimeType,
        isAnimated: false,
        fileSize: Buffer.byteLength(svg),
      },
      meta: { syntheticPerformanceFixture: true },
    };
    const shape = {
      id: `shape:performance-${sequence}`,
      typeName: "shape",
      type: "image",
      parentId: page.id,
      index: shapeIndex,
      x: (index % fixture.layout.columns) * (fixture.layout.imageWidth + fixture.layout.gap),
      y: Math.floor(index / fixture.layout.columns) * (fixture.layout.imageHeight + fixture.layout.gap),
      rotation: 0,
      opacity: 1,
      isLocked: false,
      props: {
        w: fixture.layout.imageWidth,
        h: fixture.layout.imageHeight,
        assetId,
        playing: true,
        url: "",
        crop: null,
        flipX: false,
        flipY: false,
        altText: `Synthetic performance image ${sequence}`,
      },
      meta: { syntheticPerformanceFixture: true },
    };
    snapshot.store[asset.id] = asset;
    snapshot.store[shape.id] = shape;
  }

  return snapshot;
}

export function summarizeCanvasSnapshot(snapshot) {
  const records = Object.values(snapshot?.store || {});
  return {
    pageCount: records.filter((record) => record?.typeName === "page").length,
    imageShapeCount: records.filter(
      (record) => record?.typeName === "shape" && record.type === "image",
    ).length,
    imageAssetCount: records.filter(
      (record) => record?.typeName === "asset" && record.type === "image",
    ).length,
  };
}

export async function withTemporaryMeasurementWorkspace(
  operation,
  { initializeWorkspace = initializeMeasurementWorkspace } = {},
) {
  if (typeof operation !== "function") {
    throw new Error("Temporary measurement workspace requires an operation callback.");
  }
  const createdRootDir = await mkdtemp(join(tmpdir(), "local-creative-canvas-perf-"));
  try {
    const rootDir = await realpath(createdRootDir);
    const projectDir = join(rootDir, "project");
    const workspace = {
      rootDir,
      projectDir,
      canvasDir: join(projectDir, "canvas"),
      profileDir: join(rootDir, "chrome-profile"),
    };
    await initializeWorkspace(workspace);
    return await operation(workspace);
  } finally {
    await rm(createdRootDir, { recursive: true, force: true });
  }
}

async function initializeMeasurementWorkspace(workspace) {
  await Promise.all([
    mkdir(workspace.canvasDir, { recursive: true }),
    mkdir(workspace.profileDir, { recursive: true }),
  ]);
}

export async function createSyntheticToolDispatcher(workspace) {
  const storage = await import("../mcp/lib/canvas-storage.mjs");
  const counters = freshBridgeCounters();
  const fixedProjectArgs = {
    projectDir: workspace.projectDir,
    canvasDir: workspace.canvasDir,
  };

  async function dispatch(request) {
    const name = typeof request?.name === "string" ? request.name : "";
    if (!SYNTHETIC_BRIDGE_TOOLS.has(name)) {
      throw new Error(`Tool ${name || "(missing)"} is not allowed by the synthetic performance bridge.`);
    }
    const args = request?.arguments && typeof request.arguments === "object" ? request.arguments : {};
    counters.toolCalls[name] = (counters.toolCalls[name] || 0) + 1;

    let structuredContent;
    if (name === "get_cowart_content_revision") {
      counters.revisionReads += 1;
      structuredContent = await storage.readCowartContentRevision(fixedProjectArgs);
    } else if (name === "get_cowart_canvas_state") {
      counters.fullSnapshotReads += 1;
      structuredContent = await storage.readCowartCanvasState(fixedProjectArgs, {
        hydrateAssets: args.hydrateAssets === true,
      });
    } else if (name === "save_cowart_canvas_state") {
      counters.canvasWrites += 1;
      structuredContent = await storage.saveCowartCanvasSnapshot(
        {
          ...fixedProjectArgs,
          protectImageRecords: args.protectImageRecords === true,
          acknowledgedImageShapeDeletes: Array.isArray(args.acknowledgedImageShapeDeletes)
            ? args.acknowledgedImageShapeDeletes
            : [],
        },
        args.snapshot,
      );
    } else if (name === "save_cowart_selection_state") {
      counters.selectionWrites += 1;
      structuredContent = await storage.writeCowartSelectionState(fixedProjectArgs, args.selection);
    } else if (name === "save_cowart_view_state") {
      counters.viewWrites += 1;
      structuredContent = await storage.writeCowartViewState(fixedProjectArgs, args.viewState);
    } else if (name === "read_cowart_page_asset") {
      counters.pageAssetReads += 1;
      structuredContent = await storage.readCowartPageAsset(fixedProjectArgs, {
        assetUrl: args.assetUrl,
      });
    }

    return {
      content: [{ type: "text", text: `Synthetic performance bridge completed ${name}.` }],
      structuredContent,
    };
  }

  return {
    dispatch,
    resetCounters() {
      Object.assign(counters, freshBridgeCounters());
    },
    snapshotCounters() {
      return JSON.parse(JSON.stringify(counters));
    },
  };
}

function freshBridgeCounters() {
  return {
    revisionReads: 0,
    fullSnapshotReads: 0,
    viewWrites: 0,
    selectionWrites: 0,
    canvasWrites: 0,
    pageAssetReads: 0,
    toolCalls: {},
  };
}

async function materializeWorkspaceFixture(workspace, snapshot) {
  await writeFile(
    join(workspace.canvasDir, "cowart-canvas.json"),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
}

async function buildSyntheticWidgetHtml() {
  const { buildWidgetArtifact } = await import("./build-widget-artifact.mjs");
  await buildWidgetArtifact({ checkOnly: true });
  const { cowartStaticHtml } = await import("../mcp/lib/cowart-static-widget.mjs");
  return prepareDirectBrowserWidgetHtml(await cowartStaticHtml());
}

export function prepareDirectBrowserWidgetHtml(html) {
  assertClassicWidgetHtml(html);
  return html;
}

async function startSyntheticWidgetServer(html, dispatcher) {
  const server = createServer((request, response) => {
    handleSyntheticWidgetRequest(request, response, html, dispatcher).catch((error) => {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      response.statusCode = 500;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ error: error.message }));
    });
  });
  server.keepAliveTimeout = 1_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await closeHttpServer(server);
    throw new Error("Synthetic Widget server did not expose a loopback TCP port.");
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    async close() {
      server.closeAllConnections?.();
      await closeHttpServer(server);
    },
  };
}

async function handleSyntheticWidgetRequest(request, response, html, dispatcher) {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    const bytes = Buffer.byteLength(html);
    response.statusCode = 200;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("content-length", String(bytes));
    response.setHeader("cache-control", "no-store");
    response.end(html);
    return;
  }
  if (request.method === "GET" && url.pathname === "/favicon.ico") {
    response.statusCode = 204;
    response.end();
    return;
  }
  if (request.method === "POST" && url.pathname === "/__cowart_performance__/tool") {
    try {
      const requestBody = JSON.parse(await readHttpRequestBody(request));
      const result = await dispatcher.dispatch(requestBody);
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(JSON.stringify(result));
    } catch (error) {
      response.statusCode = 400;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({
        isError: true,
        content: [{ type: "text", text: error.message }],
      }));
    }
    return;
  }
  response.statusCode = 404;
  response.end("Not found");
}

function readHttpRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    request.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > 64 * 1024 * 1024) {
        reject(new Error("Synthetic bridge request exceeded 64 MiB."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.once("error", reject);
  });
}

function closeHttpServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

function syntheticBridgeInjection() {
  return `(() => {
    const toolOutput = Object.freeze({ projectDir: "/synthetic-client-path", canvasDir: "/synthetic-client-path/canvas" });
    window.openai = { ...(window.openai || {}), toolOutput };
    window.cowartMcp = {
      callServerTool: async (request) => {
        const response = await fetch("/__cowart_performance__/tool", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        });
        const result = await response.json();
        if (!response.ok && !result.isError) {
          return { isError: true, content: [{ type: "text", text: result.error || "Synthetic bridge failed." }] };
        }
        return result;
      },
      sendFollowUpMessage: async () => ({ isError: true }),
      getHostCapabilities: () => ({ syntheticPerformanceHarness: true }),
      requestDisplayMode: async () => ({ mode: "fullscreen" }),
      updateModelContext: async () => ({}),
    };
    let editorValue;
    Object.defineProperty(window, "__cowartEditor", {
      configurable: true,
      get: () => editorValue,
      set: (value) => {
        editorValue = value;
        if (value && !window.__cowartPerformanceEditorReadyMs) {
          window.__cowartPerformanceEditorReadyMs = performance.now();
        }
      },
    });
  })();`;
}

async function resolveChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    DEFAULT_CHROME_PATH,
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next known installation path.
    }
  }
  throw new Error(
    "Google Chrome was not found. Set CHROME_PATH to the Chrome executable and rerun perf:widget.",
  );
}

async function readChromeVersion(chromePath) {
  try {
    const { stdout } = await execFileAsync(chromePath, ["--version"]);
    return stdout.trim();
  } catch (error) {
    throw new Error(`Could not read Chrome version from CHROME_PATH: ${error.message}`);
  }
}

async function launchChrome(chromePath, profileDir) {
  const stderrLines = [];
  const child = spawn(chromePath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-breakpad",
    "--disable-client-side-phishing-detection",
    "--disable-component-extensions-with-background-pages",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-extensions",
    "--disable-features=AutofillServerCommunication,OptimizationHints,MediaRouter",
    "--disable-renderer-backgrounding",
    "--disable-sync",
    "--metrics-recording-only",
    "--no-pings",
    "--proxy-server=direct://",
    "--proxy-bypass-list=*",
    "--host-resolver-rules=MAP * 0.0.0.0, EXCLUDE 127.0.0.1, EXCLUDE localhost",
    "about:blank",
  ], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => {
    stderrLines.push(...String(chunk).split("\n").filter(Boolean));
    if (stderrLines.length > 80) stderrLines.splice(0, stderrLines.length - 80);
  });

  try {
    const port = await waitForDevToolsPort(child, profileDir, stderrLines);
    return { child, port, stderrLines };
  } catch (error) {
    await terminateChildProcess(child);
    throw error;
  }
}

export async function waitForDevToolsPort(
  child,
  profileDir,
  stderrLines,
  { timeoutMs = CDP_TIMEOUT_MS, pollIntervalMs = 50 } = {},
) {
  const portFile = join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Chrome exited before CDP became ready (code ${child.exitCode ?? "none"}, signal ${child.signalCode ?? "none"}). ${stderrLines.slice(-8).join(" ")}`,
      );
    }
    try {
      const [portLine] = (await readFile(portFile, "utf8")).trim().split("\n");
      const port = Number(portLine);
      if (Number.isInteger(port) && port > 0) return port;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await delay(pollIntervalMs);
  }
  throw new Error(
    `Chrome CDP did not become ready within ${timeoutMs}ms. ${stderrLines.slice(-8).join(" ")}`,
  );
}

async function connectPageCdp(port) {
  const targets = await fetchJsonWithRetry(`http://127.0.0.1:${port}/json/list`);
  const pageTarget = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
  if (!pageTarget) throw new Error("Chrome CDP did not expose a page target.");
  return CdpClient.connect(pageTarget.webSocketDebuggerUrl);
}

async function fetchJsonWithRetry(url) {
  const deadline = Date.now() + CDP_TIMEOUT_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      await delay(50);
    }
  }
  throw new Error(`Could not connect to Chrome CDP: ${lastError?.message || "timed out"}`);
}

export class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Map();
    this.diagnostics = [];
    socket.addEventListener("message", (event) => this.handleMessage(event.data));
    socket.addEventListener("close", () => this.rejectPending(new Error("Chrome CDP socket closed.")));
  }

  static async connect(url) {
    if (typeof WebSocket !== "function") {
      throw new Error("Node 22 global WebSocket is required for the performance harness.");
    }
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out opening Chrome CDP WebSocket.")), CDP_TIMEOUT_MS);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Could not open Chrome CDP WebSocket."));
      }, { once: true });
    });
    return new CdpClient(socket);
  }

  send(method, params = {}, timeoutMs = CDP_TIMEOUT_MS) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = CDP_TIMEOUT_MS) {
    const waiters = this.waiters.get(method) || [];
    let settled = false;
    let resolvePromise;
    let rejectPromise;
    const cleanup = () => {
      clearTimeout(waiter.timer);
      const current = this.waiters.get(method) || [];
      const remaining = current.filter((item) => item !== waiter);
      if (remaining.length > 0) this.waiters.set(method, remaining);
      else this.waiters.delete(method);
    };
    const waiter = {
      timer: null,
      resolve: (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise(value);
      },
      reject: (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectPromise(error);
      },
    };
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    waiter.timer = setTimeout(() => {
      waiter.reject(new Error(`Chrome CDP event timed out: ${method}`));
    }, timeoutMs);
    waiters.push(waiter);
    this.waiters.set(method, waiters);
    return {
      promise,
      cancel() {
        waiter.reject(new Error(`Chrome CDP event canceled: ${method}`));
      },
    };
  }

  async evaluate(expression, { awaitPromise = false, timeoutMs = CDP_TIMEOUT_MS } = {}) {
    const response = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    }, timeoutMs);
    if (response.exceptionDetails) {
      const description = response.exceptionDetails.exception?.description
        || response.exceptionDetails.text
        || "Unknown browser exception";
      throw new Error(`Browser evaluation failed: ${description}`);
    }
    return response.result?.value;
  }

  handleMessage(rawMessage) {
    let message;
    try {
      message = JSON.parse(String(rawMessage));
    } catch {
      return;
    }
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`Chrome CDP ${pending.method} failed: ${message.error.message}`));
      } else {
        pending.resolve(message.result || {});
      }
      return;
    }
    if (!message.method) return;
    if (["Runtime.exceptionThrown", "Runtime.consoleAPICalled", "Log.entryAdded"].includes(message.method)) {
      this.diagnostics.push({ method: message.method, params: message.params || {} });
      if (this.diagnostics.length > 20) this.diagnostics.shift();
    }
    const waiters = this.waiters.get(message.method) || [];
    this.waiters.delete(message.method);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(message.params || {});
    }
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    }
    this.waiters.clear();
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Chrome may already have closed the socket.
    }
  }

  diagnosticTail() {
    return this.diagnostics.slice(-8);
  }
}

export async function closeChrome(
  chrome,
  cdp,
  { gracefulTimeoutMs = 2_000, termTimeoutMs = 2_000, killTimeoutMs = 1_000 } = {},
) {
  try {
    await cdp?.send("Browser.close", {}, 2_000);
  } catch {
    // The process cleanup below handles a failed Browser.close command.
  } finally {
    cdp?.close();
  }
  if (await waitForChildExit(chrome.child, gracefulTimeoutMs)) return;
  await terminateChildProcess(chrome.child, { termTimeoutMs, killTimeoutMs });
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", handleExit);
      resolve(false);
    }, timeoutMs);
    const handleExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", handleExit);
  });
}

export async function terminateChildProcess(
  child,
  { termTimeoutMs = 2_000, killTimeoutMs = 1_000 } = {},
) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  if (await waitForChildExit(child, termTimeoutMs)) return;
  child.kill("SIGKILL");
  if (!(await waitForChildExit(child, killTimeoutMs))) {
    throw new Error(`Child process did not exit within ${killTimeoutMs}ms after SIGKILL.`);
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function measureSyntheticWidget({ url, options, dispatcher, chromePath, profileDir }) {
  const chrome = await launchChrome(chromePath, profileDir);
  let cdp;
  const startupSamples = [];
  const fcpSamples = [];
  const panelSamples = [];
  const panelInputCounts = [];
  const frameSamples = [];
  const canvasCounts = [];
  const idleSamples = [];

  try {
    cdp = await connectPageCdp(chrome.port);
    await Promise.all([
      cdp.send("Page.enable"),
      cdp.send("Runtime.enable"),
      cdp.send("Performance.enable"),
      cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      }),
    ]);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: syntheticBridgeInjection(),
    });

    for (let iteration = 0; iteration < options.iterations; iteration += 1) {
      await navigateToSyntheticWidget(cdp, `${url}?iteration=${iteration + 1}`);
      const startup = await readStartupMetrics(cdp);
      if (shouldMeasure(options.scenario, "startup")) {
        startupSamples.push(startup.editorReadyMs);
        if (Number.isFinite(startup.firstContentfulPaintMs)) {
          fcpSamples.push(startup.firstContentfulPaintMs);
        }
      }

      if (shouldMeasure(options.scenario, "panel")) {
        const panel = await measurePanelOpen(cdp);
        panelSamples.push(panel.elapsedMs);
        panelInputCounts.push(panel.inputCount);
        await cdp.evaluate(
          `document.querySelector('[aria-label="关闭外部提示词"]')?.click(); true`,
        );
      }

      if (shouldMeasure(options.scenario, "canvas-50-images")) {
        const canvas = await measureCanvasFrames(cdp);
        frameSamples.push(...canvas.frameDurationsMs);
        canvasCounts.push({
          imageShapeCount: canvas.imageShapeCount,
          imageAssetCount: canvas.imageAssetCount,
        });
      }

      if (shouldMeasure(options.scenario, "idle")) {
        await delay(2_000);
        dispatcher.resetCounters();
        const startedAt = performance.now();
        await delay(options.idleSeconds * 1_000);
        idleSamples.push({
          actualDurationMs: roundMetric(performance.now() - startedAt),
          ...dispatcher.snapshotCounters(),
        });
      }
    }

    return {
      scenarios: buildScenarioMetrics({
        options,
        startupSamples,
        fcpSamples,
        panelSamples,
        panelInputCounts,
        frameSamples,
        canvasCounts,
        idleSamples,
      }),
      chromeStderrTail: chrome.stderrLines.slice(-5),
    };
  } finally {
    await closeChrome(chrome, cdp);
  }
}

function shouldMeasure(configuredScenario, metricScenario) {
  if (configuredScenario === "all") return true;
  if (metricScenario === "idle") {
    return configuredScenario === "idle" || configuredScenario === "idle-120s";
  }
  return configuredScenario === metricScenario;
}

export async function navigateToSyntheticWidget(
  cdp,
  url,
  { loadTimeoutMs = EDITOR_READY_TIMEOUT_MS } = {},
) {
  const loadEvent = cdp.waitForEvent("Page.loadEventFired", loadTimeoutMs);
  try {
    const navigation = await cdp.send("Page.navigate", { url }, loadTimeoutMs);
    if (navigation.errorText) {
      throw new Error(`Synthetic Widget navigation failed: ${navigation.errorText}`);
    }
    await loadEvent.promise;
    const deadline = Date.now() + EDITOR_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await cdp.evaluate("Boolean(window.__cowartEditor)")) return;
      await delay(25);
    }
    const diagnostics = await cdp.evaluate(`({
      title: document.title,
      bodyText: document.body?.innerText?.slice(0, 500) || "",
      readyState: document.readyState
    })`);
    throw new Error(
      `Cowart editor did not become ready. Page=${JSON.stringify(diagnostics)} Runtime=${JSON.stringify(cdp.diagnosticTail())}`,
    );
  } catch (error) {
    loadEvent.cancel();
    await loadEvent.promise.catch(() => {});
    throw error;
  }
}

async function readStartupMetrics(cdp) {
  const metrics = await cdp.evaluate(`(() => {
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return {
      editorReadyMs: window.__cowartPerformanceEditorReadyMs ?? null,
      firstContentfulPaintMs: fcp?.startTime ?? null
    };
  })()`);
  if (!Number.isFinite(metrics?.editorReadyMs)) {
    throw new Error("Synthetic Widget did not expose a finite editor-ready timestamp.");
  }
  return {
    editorReadyMs: roundMetric(metrics.editorReadyMs),
    firstContentfulPaintMs: Number.isFinite(metrics.firstContentfulPaintMs)
      ? roundMetric(metrics.firstContentfulPaintMs)
      : null,
  };
}

async function measurePanelOpen(cdp) {
  return cdp.evaluate(`(async () => {
    const trigger = document.querySelector('button[aria-label="套用外部提示词"]');
    if (!trigger) throw new Error("Visible external prompt trigger was not found.");
    const style = getComputedStyle(trigger);
    const rect = trigger.getBoundingClientRect();
    const isConcealed = style.visibility === "hidden" || style.visibility === "collapse";
    if (
      trigger.hidden
      || trigger.disabled
      || style.display === "none"
      || isConcealed
      || Number(style.opacity) === 0
      || rect.width <= 0 || rect.height <= 0
    ) {
      throw new Error("External prompt trigger is not visible and interactive.");
    }
    const startedAt = performance.now();
    trigger.click();
    const deadline = performance.now() + ${PANEL_READY_TIMEOUT_MS};
    while (performance.now() < deadline) {
      const input = document.querySelector('textarea[aria-label="外部提示词"]');
      if (input && input.getBoundingClientRect().height > 0 && !input.disabled) {
        return { elapsedMs: performance.now() - startedAt, inputCount: 1 };
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("External prompt input did not become visible and usable.");
  })()`, { awaitPromise: true, timeoutMs: PANEL_READY_TIMEOUT_MS + 2_000 });
}

async function measureCanvasFrames(cdp) {
  return cdp.evaluate(`(async () => {
    const editor = window.__cowartEditor;
    if (!editor) throw new Error("Cowart editor is unavailable.");
    const records = Object.values(editor.store.getStoreSnapshot().store);
    const imageShapeCount = records.filter((record) => record?.typeName === "shape" && record.type === "image").length;
    const imageAssetCount = records.filter((record) => record?.typeName === "asset" && record.type === "image").length;
    const initialCamera = editor.getCamera();
    const frameDurationsMs = [];
    let previousTimestamp = null;
    let frame = 0;
    await new Promise((resolve) => {
      const step = (timestamp) => {
        if (previousTimestamp !== null) frameDurationsMs.push(timestamp - previousTimestamp);
        previousTimestamp = timestamp;
        const phase = frame / 72;
        editor.setCamera({
          x: initialCamera.x + Math.sin(phase * Math.PI * 2) * 180,
          y: initialCamera.y + Math.cos(phase * Math.PI * 2) * 120,
          z: Math.max(0.5, initialCamera.z * (0.9 + Math.sin(phase * Math.PI) * 0.2))
        }, { immediate: true, force: true });
        frame += 1;
        if (frame >= 72) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    editor.setCamera(initialCamera, { immediate: true, force: true });
    return { imageShapeCount, imageAssetCount, frameDurationsMs };
  })()`, { awaitPromise: true, timeoutMs: 10_000 });
}

export function buildScenarioMetrics({
  options,
  startupSamples,
  fcpSamples,
  panelSamples,
  panelInputCounts,
  frameSamples,
  canvasCounts,
  idleSamples,
}) {
  const scenarios = {};
  if (shouldMeasure(options.scenario, "startup")) {
    scenarios.startup = {
      method: "navigationStart until window.__cowartEditor is usable",
      editorReady: metricDistribution(startupSamples),
      firstContentfulPaint: metricDistribution(fcpSamples),
    };
  }
  if (shouldMeasure(options.scenario, "panel")) {
    scenarios.panel = {
      method: "click visible button aria-label=套用外部提示词 to external prompt input visible and usable",
      openToVisible: metricDistribution(panelSamples),
      inputCount: metricDistribution(panelInputCounts, { unit: "count" }),
    };
  }
  if (shouldMeasure(options.scenario, "canvas-50-images")) {
    const imageShapeCounts = canvasCounts.map((item) => item.imageShapeCount);
    const imageAssetCounts = canvasCounts.map((item) => item.imageAssetCount);
    scenarios.canvas50Images = {
      method: "72 requestAnimationFrame camera updates in headless Chrome",
      imageShapeCount: metricDistribution(imageShapeCounts, { unit: "count" }),
      imageAssetCount: metricDistribution(imageAssetCounts, { unit: "count" }),
      frame: metricDistribution(frameSamples),
    };
  }
  if (shouldMeasure(options.scenario, "idle")) {
    const summed = idleSamples.reduce((total, sample) => ({
      revisionReads: total.revisionReads + sample.revisionReads,
      fullSnapshotReads: total.fullSnapshotReads + sample.fullSnapshotReads,
      viewWrites: total.viewWrites + sample.viewWrites,
      selectionWrites: total.selectionWrites + sample.selectionWrites,
      canvasWrites: total.canvasWrites + sample.canvasWrites,
    }), {
      revisionReads: 0,
      fullSnapshotReads: 0,
      viewWrites: 0,
      selectionWrites: 0,
      canvasWrites: 0,
    });
    scenarios.idle = {
      method: "bridge counters reset after a 2s warm-up, then observed without user input",
      configuredDurationSeconds: options.idleSeconds,
      actualDuration: metricDistribution(idleSamples.map((sample) => sample.actualDurationMs)),
      ...summed,
      totalWrites: summed.viewWrites + summed.selectionWrites + summed.canvasWrites,
      perIteration: idleSamples,
    };
  }
  return scenarios;
}

export function metricDistribution(values, { unit = "ms" } = {}) {
  const finiteValues = values.filter(Number.isFinite).map(Number);
  const distribution = {
    unit,
    samples: finiteValues.map(roundMetric),
    count: finiteValues.length,
  };
  const p50 = percentile(finiteValues, 0.5);
  const p95 = percentile(finiteValues, 0.95);
  return unit === "ms"
    ? { ...distribution, p50Ms: p50, p95Ms: p95 }
    : { ...distribution, p50, p95 };
}

function percentile(values, quantile) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(0, Math.ceil(quantile * sorted.length) - 1);
  return roundMetric(sorted[index]);
}

function roundMetric(value) {
  return Math.round(Number(value) * 1_000) / 1_000;
}

function validateFixtureConfig(fixture) {
  if (fixture?.schemaVersion !== 1 || fixture.kind !== "local-creative-canvas-synthetic-fixture") {
    throw new Error("Fixture must use local-creative-canvas-synthetic-fixture schemaVersion 1.");
  }
  if (!Number.isInteger(fixture.imageCount) || fixture.imageCount !== 50) {
    throw new Error("Fixture imageCount must be exactly 50.");
  }
  if (
    fixture.snapshotSchema?.schemaVersion !== 2
    || fixture.snapshotSchema?.sequences?.["com.tldraw.shape.image"] !== 5
    || fixture.snapshotSchema?.sequences?.["com.tldraw.asset.image"] !== 6
  ) {
    throw new Error("Fixture snapshotSchema must describe the current tldraw image record schema.");
  }
  if (!fixture.page?.id?.startsWith("page:") || !fixture.page?.name) {
    throw new Error("Fixture page requires a tldraw page id and name.");
  }
  for (const key of ["columns", "imageWidth", "imageHeight", "gap"]) {
    if (!Number.isInteger(fixture.layout?.[key]) || fixture.layout[key] < 1) {
      throw new Error(`Fixture layout.${key} must be a positive integer.`);
    }
  }
  if (fixture.asset?.mimeType !== "image/svg+xml" || fixture.asset?.source !== "inline-synthetic-svg") {
    throw new Error("Fixture assets must use inline synthetic SVG data.");
  }
}

function syntheticSvg(label, width, height) {
  const hue = (Number(label) * 37) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="18" fill="hsl(${hue} 54% 70%)"/><circle cx="${Math.round(width * 0.72)}" cy="${Math.round(height * 0.28)}" r="${Math.round(width * 0.15)}" fill="hsl(${(hue + 64) % 360} 70% 42%)"/><text x="16" y="${height - 18}" font-family="system-ui,sans-serif" font-size="22" font-weight="700" fill="#191917">${label}</text></svg>`;
}

async function createDryRunReport(options) {
  const fixture = await loadFixtureConfig();
  const snapshot = await materializeCanvasFixture(fixture);
  const release = await readReleaseMetadata();
  return {
    schemaVersion: 1,
    kind: REPORT_KIND,
    capturedAt: new Date().toISOString(),
    source: {
      application: "local-creative-canvas-plugin",
      mode: "synthetic-native-widget",
    },
    environment: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
    },
    config: {
      dryRun: true,
      scenario: options.scenario,
      iterations: options.iterations,
      idleSeconds: options.idleSeconds,
    },
    release,
    fixture: summarizeCanvasSnapshot(snapshot),
    bundle: { measured: false, widgetBytes: null, gzipBytes: null },
    scenarios: {},
    budgets: {
      provenance: "product plan targets; dry-run performs no timing measurement",
      idleFullSnapshotReads: 0,
      idleUnnecessaryWrites: 0,
    },
    comparability: {
      syntheticWidgetApp: true,
      codexHostDispatchIncluded: false,
      machineNumbersAreUniversalConstants: false,
    },
    notes: [
      "Dry-run validates fixture and release metadata only.",
      "This harness measures a synthetic Widget app, not Codex host or MCP resource dispatch.",
    ],
  };
}

async function createFullPerformanceReport(options) {
  const chromePath = await resolveChromeBinary();
  const [chromeVersion, fixture, release] = await Promise.all([
    readChromeVersion(chromePath),
    loadFixtureConfig(),
    readReleaseMetadata(),
  ]);
  const snapshot = await materializeCanvasFixture(fixture);
  const fixtureSummary = summarizeCanvasSnapshot(snapshot);

  return withTemporaryMeasurementWorkspace(async (workspace) => {
    await materializeWorkspaceFixture(workspace, snapshot);
    const html = await buildSyntheticWidgetHtml(workspace);
    const dispatcher = await createSyntheticToolDispatcher(workspace);
    const widgetServer = await startSyntheticWidgetServer(html, dispatcher);
    let measured;
    try {
      measured = await measureSyntheticWidget({
        url: widgetServer.url,
        options,
        dispatcher,
        chromePath,
        profileDir: workspace.profileDir,
      });
    } finally {
      await widgetServer.close();
    }

    return {
      schemaVersion: 1,
      kind: REPORT_KIND,
      capturedAt: new Date().toISOString(),
      source: {
        application: "local-creative-canvas-plugin",
        mode: "synthetic-native-widget",
        gitHead: release.git.head,
      },
      environment: {
        node: process.version,
        chrome: chromeVersion,
        platform: process.platform,
        architecture: process.arch,
        logicalCpuCount: cpus().length,
        cpuModel: cpus()[0]?.model || null,
        totalMemoryBytes: totalmem(),
      },
      config: {
        dryRun: false,
        scenario: options.scenario,
        iterations: options.iterations,
        idleSeconds: options.idleSeconds,
      },
      release,
      fixture: fixtureSummary,
      bundle: {
        measured: true,
        method: "UTF-8 bytes of the real inlined Native Widget HTML bundle",
        widgetBytes: Buffer.byteLength(html),
        gzipBytes: gzipSync(Buffer.from(html)).byteLength,
        sha256: sha256(html),
      },
      scenarios: measured.scenarios,
      budgets: performanceBudgets(),
      comparability: {
        syntheticWidgetApp: true,
        codexHostDispatchIncluded: false,
        realWidgetBundle: true,
        realCanvasStorage: true,
        classicScriptBytesUnchanged: true,
        machineNumbersAreUniversalConstants: false,
        percentileMethod: "nearest-rank over finite samples",
      },
      notes: [
        "This is a synthetic Native Widget app measurement; it excludes Codex host and MCP resource dispatch latency.",
        "Direct Chrome executes the prebuilt classic widget scripts unchanged; invalid native syntax fails before measurement.",
        "Chrome background networking is disabled and the test page is served only from a random loopback port.",
        "The release widget artifact is read-only; synthetic project, canvas and Chrome profile data lived in an OS temporary workspace removed after capture.",
      ],
    };
  });
}

async function readReleaseMetadata() {
  const [packageJson, packageLock, pluginJson, codexPluginJson] = await Promise.all([
    readRepositoryJson("package.json"),
    readRepositoryJson("package-lock.json"),
    readRepositoryJson("plugin.json"),
    readRepositoryJson(".codex-plugin/plugin.json"),
  ]);
  const versions = {
    package: packageJson.version,
    lock: packageLock.packages?.[""]?.version || packageLock.version,
    plugin: pluginJson.version,
    codexPlugin: codexPluginJson.version,
  };
  const version = versions.package;
  const [git, matchingInstallCache] = await Promise.all([
    readGitMetadata(),
    readInstalledCacheMetadata(packageJson.name, version),
  ]);
  return {
    packageName: packageJson.name,
    versions: {
      ...versions,
      consistent: new Set(Object.values(versions)).size === 1,
    },
    git,
    matchingInstallCache,
  };
}

async function readGitMetadata() {
  try {
    const [{ stdout: headOutput }, { stdout: statusOutput }] = await Promise.all([
      execFileAsync("git", ["rev-parse", "HEAD"], { cwd: REPOSITORY_DIR }),
      execFileAsync("git", ["status", "--porcelain"], { cwd: REPOSITORY_DIR }),
    ]);
    const statusLines = statusOutput.split("\n").filter(Boolean);
    return {
      head: headOutput.trim(),
      dirty: statusLines.length > 0,
      dirtyEntryCount: statusLines.length,
    };
  } catch (error) {
    return {
      head: null,
      dirty: null,
      dirtyEntryCount: null,
      error: `Git metadata unavailable: ${error.message}`,
    };
  }
}

async function readInstalledCacheMetadata(packageName, version) {
  const cacheRoot = join(homedir(), ".codex", "plugins", "cache");
  let installedDir = null;
  try {
    const providers = await readdir(cacheRoot, { withFileTypes: true });
    for (const provider of providers) {
      if (!provider.isDirectory()) continue;
      const candidate = join(cacheRoot, provider.name, packageName, version);
      try {
        await access(candidate);
        installedDir = candidate;
        break;
      } catch {
        // Continue looking across plugin cache providers.
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      return { exists: false, allCriticalCodeMatches: null, error: error.message };
    }
  }
  if (!installedDir) return { exists: false, allCriticalCodeMatches: null, criticalCode: {} };

  return {
    exists: true,
    ...await compareCriticalCacheDirectories(REPOSITORY_DIR, installedDir),
  };
}

export async function compareCriticalCacheDirectories(
  sourceDir,
  installedDir,
  criticalFiles = CRITICAL_CACHE_FILES,
) {
  const criticalCode = {};
  for (const relativePath of criticalFiles) {
    const [source, installed] = await Promise.allSettled([
      readFile(join(sourceDir, relativePath)),
      readFile(join(installedDir, relativePath)),
    ]);
    const sourceSha256 = source.status === "fulfilled" ? sha256(source.value) : null;
    const installedSha256 = installed.status === "fulfilled" ? sha256(installed.value) : null;
    criticalCode[relativePath] = {
      sourceSha256,
      installedSha256,
      match: sourceSha256 !== null && sourceSha256 === installedSha256,
    };
  }
  return {
    allCriticalCodeMatches: Object.values(criticalCode).every((item) => item.match),
    criticalCode,
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function performanceBudgets() {
  return {
    provenance: "product plan targets; compare measurements on the same machine and method",
    warmStartupP95Ms: 2_000,
    coldStartupP95Ms: 5_000,
    panelOpenP95Ms: 150,
    canvasFrameP95Ms: 20,
    idleFullSnapshotReads: 0,
    idleUnnecessaryWrites: 0,
  };
}

async function readRepositoryJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, REPOSITORY_URL), "utf8"));
}

async function runCli(argv) {
  const options = parseCliArguments(argv);
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }
  const report = options.dryRun
    ? await createDryRunReport(options)
    : await createFullPerformanceReport(options);
  if (options.comparePath) {
    const baseline = JSON.parse(await readFile(options.comparePath, "utf8"));
    report.comparison = comparePerformanceReports(report, baseline);
  }
  if (options.outputPath) {
    await mkdir(dirname(options.outputPath), { recursive: true });
    await writeFile(options.outputPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

export function comparePerformanceReports(current, baseline) {
  const metrics = {
    widgetBytes: ["bundle", "widgetBytes"],
    startupP95Ms: ["scenarios", "startup", "editorReady", "p95Ms"],
    panelP95Ms: ["scenarios", "panel", "openToVisible", "p95Ms"],
    frameP95Ms: ["scenarios", "canvas50Images", "frame", "p95Ms"],
    idleFullSnapshotReads: ["scenarios", "idle", "fullSnapshotReads"],
    idleTotalWrites: ["scenarios", "idle", "totalWrites"],
  };
  const comparableKind = baseline?.kind === current?.kind;
  const reasons = performanceComparisonReasons(current, baseline);
  const comparable = reasons.length === 0;
  const incompatibilityReason = comparable
    ? null
    : `Reports are not comparable: ${reasons.join(" ")}`;
  return {
    baselineKind: baseline?.kind || null,
    comparableKind,
    comparable,
    reasons,
    metrics: Object.fromEntries(
      Object.entries(metrics).map(([name, path]) => [
        name,
        compareMetric(
          readNestedNumber(current, path),
          readNestedNumber(baseline, path),
          incompatibilityReason,
        ),
      ]),
    ),
  };
}

function performanceComparisonReasons(current, baseline) {
  const reasons = [];
  const fields = [
    "schemaVersion",
    "kind",
    "environment.platform",
    "environment.architecture",
    "environment.cpuModel",
    "environment.logicalCpuCount",
    "environment.chrome",
    "config.scenario",
    "config.iterations",
    "config.idleSeconds",
    "fixture",
  ];
  for (const field of fields) {
    const path = field.split(".");
    const currentValue = readNestedValue(current, path);
    const baselineValue = readNestedValue(baseline, path);
    if (!isDeepStrictEqual(currentValue, baselineValue)) {
      reasons.push(
        `${field} differs: current=${formatComparisonValue(currentValue)}, baseline=${formatComparisonValue(baselineValue)}.`,
      );
    }
  }

  const scenarioNames = new Set([
    ...Object.keys(current?.scenarios || {}),
    ...Object.keys(baseline?.scenarios || {}),
  ]);
  for (const scenarioName of [...scenarioNames].sort()) {
    const field = `scenarios.${scenarioName}.method`;
    const path = ["scenarios", scenarioName, "method"];
    const currentValue = readNestedValue(current, path);
    const baselineValue = readNestedValue(baseline, path);
    if (!isDeepStrictEqual(currentValue, baselineValue)) {
      reasons.push(
        `${field} differs: current=${formatComparisonValue(currentValue)}, baseline=${formatComparisonValue(baselineValue)}.`,
      );
    }
  }
  return reasons;
}

function formatComparisonValue(value) {
  return value === undefined ? "undefined" : JSON.stringify(value);
}

function readNestedValue(value, path) {
  let current = value;
  for (const key of path) current = current?.[key];
  return current;
}

function readNestedNumber(value, path) {
  const current = readNestedValue(value, path);
  return Number.isFinite(current) ? Number(current) : null;
}

function compareMetric(current, baseline, incompatibilityReason = null) {
  if (incompatibilityReason) {
    return { available: false, current, baseline, reason: incompatibilityReason };
  }
  if (!Number.isFinite(current) || !Number.isFinite(baseline)) {
    return { available: false, current, baseline, reason: "metric unavailable in one or both reports" };
  }
  const delta = roundMetric(current - baseline);
  return {
    available: true,
    current,
    baseline,
    delta,
    deltaPercent: baseline === 0 ? null : roundMetric((delta / baseline) * 100),
  };
}

export function parseCliArguments(argv) {
  const options = {
    outputPath: null,
    idleSeconds: 10,
    iterations: 1,
    scenario: "all",
    comparePath: null,
    dryRun: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--help") {
      options.help = true;
      continue;
    }
    if (["--output", "--idle-seconds", "--iterations", "--scenario", "--compare"].includes(argument)) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
      index += 1;
      if (argument === "--output") options.outputPath = value;
      if (argument === "--compare") options.comparePath = value;
      if (argument === "--idle-seconds") options.idleSeconds = Number(value);
      if (argument === "--iterations") options.iterations = Number(value);
      if (argument === "--scenario") options.scenario = value;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}. Use --help for supported options.`);
  }

  if (!Number.isFinite(options.idleSeconds) || options.idleSeconds <= 0) {
    throw new Error("--idle-seconds must be a positive number.");
  }
  if (!Number.isInteger(options.iterations) || options.iterations <= 0) {
    throw new Error("--iterations must be a positive integer.");
  }
  if (!SCENARIOS.has(options.scenario)) {
    throw new Error(`--scenario must be one of: ${[...SCENARIOS].join(", ")}.`);
  }
  if (options.scenario === "idle-120s") options.idleSeconds = 120;
  return options;
}

function isMainModule() {
  return process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`Cowart performance baseline failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
