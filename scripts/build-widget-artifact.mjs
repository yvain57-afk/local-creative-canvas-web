import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cowartStaticHtml, WIDGET_HTML_FILE, WIDGET_MANIFEST_FILE } from "../mcp/lib/cowart-static-widget.mjs";
import { assertClassicWidgetHtml } from "../mcp/lib/native-widget-artifact.mjs";
import { inlineWidget } from "../mcp/lib/widget-resource.mjs";

const REPOSITORY_DIR = fileURLToPath(new URL("..", import.meta.url));

export async function widgetSourceHash(rootDir = REPOSITORY_DIR) {
  const files = [
    ".codex-plugin/plugin.json", "index.html", "package.json", "package-lock.json", "vite.config.js",
    "scripts/build-widget-artifact.mjs", "scripts/vite-build-once.mjs",
    "mcp/lib/native-widget-artifact.mjs", "mcp/lib/cowart-static-widget.mjs", "mcp/lib/widget-resource.mjs",
    ...await listFiles(rootDir, "src"), ...await listFiles(rootDir, "public"),
  ].sort();
  const hash = createHash("sha256");
  for (const relativePath of files) {
    hash.update(relativePath).update("\0").update(await readFile(path.join(rootDir, relativePath))).update("\0");
  }
  return hash.digest("hex");
}

export async function buildWidgetArtifact({ rootDir = REPOSITORY_DIR, artifactDir = path.join(rootDir, "assets", "widget"), force = false, checkOnly = false } = {}) {
  const pluginVersion = JSON.parse(await readFile(path.join(rootDir, ".codex-plugin", "plugin.json"), "utf8")).version;
  const sourceHash = await widgetSourceHash(rootDir);
  if (!force) {
    try {
      const manifest = JSON.parse(await readFile(path.join(artifactDir, WIDGET_MANIFEST_FILE), "utf8"));
      if (manifest.sourceHash === sourceHash) {
        const html = await cowartStaticHtml({ artifactDir, expectedVersion: pluginVersion });
        assertClassicWidgetHtml(inlineWidget({ html, appVersion: pluginVersion, initialDisplayMode: "fullscreen" }));
        return { ...manifest, artifactDir, reused: true };
      }
    } catch (error) {
      if (checkOnly) throw new Error(`Prebuilt widget failed validation. Run npm run build:widget. ${error.message}`, { cause: error });
    }
  }
  if (checkOnly) throw new Error("Prebuilt widget is missing or stale for this source. Run npm run build:widget.");

  const buildDir = await mkdtemp(path.join(tmpdir(), "local-creative-canvas-widget-build-"));
  try {
    await runViteBuild(rootDir, buildDir);
    const html = await inlineViteBuild(buildDir);
    const validation = assertClassicWidgetHtml(inlineWidget({ html, appVersion: pluginVersion, initialDisplayMode: "fullscreen" }));
    const sourceHashAfterBuild = await widgetSourceHash(rootDir);
    if (sourceHashAfterBuild !== sourceHash) {
      throw new Error("Widget source changed during compilation. Run npm run build:widget again after editing completes.");
    }
    const manifest = {
      formatVersion: 1,
      pluginVersion,
      sourceHash,
      htmlSha256: createHash("sha256").update(html).digest("hex"),
      htmlBytes: Buffer.byteLength(html),
      nativeScriptCount: validation.scriptCount,
    };
    await mkdir(artifactDir, { recursive: true });
    await atomicWrite(path.join(artifactDir, WIDGET_HTML_FILE), html);
    await atomicWrite(path.join(artifactDir, WIDGET_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    return { ...manifest, artifactDir, reused: false };
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

async function listFiles(rootDir, relativeDir) {
  const files = [];
  for (const entry of await readdir(path.join(rootDir, relativeDir), { withFileTypes: true })) {
    const relativePath = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(rootDir, relativePath));
    else if (entry.isFile()) files.push(relativePath);
  }
  return files;
}

async function runViteBuild(rootDir, buildDir) {
  try {
    await access(path.join(rootDir, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite"));
  } catch (cause) {
    throw new Error("The local Vite dependency is missing. Run npm ci in the source checkout before build:widget; no dependencies will be installed automatically.", { cause });
  }
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(rootDir, "scripts", "vite-build-once.mjs"), rootDir, "--outDir", buildDir, "--emptyOutDir"], {
      cwd: rootDir,
      env: { ...process.env, COWART_WIDGET_BUILD: "1", BROWSER: "none", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const logs = [];
    const capture = (chunk) => { logs.push(String(chunk)); if (logs.length > 120) logs.shift(); };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0
      ? resolve()
      : reject(new Error(`Native widget build failed (${signal || code}).\n${logs.join("")}`)));
  });
}

export async function inlineViteBuild(outDir) {
  let html = await readFile(path.join(outDir, "index.html"), "utf8");
  const inlineScripts = [];
  const consumedAssets = new Set();
  html = html.replace(/<link\s+rel="modulepreload"[^>]+href="([^"]+)"[^>]*>\s*/g, "");
  html = await replaceAsync(html, /<link\s+rel="stylesheet"[^>]+href="([^"]+)"[^>]*>/g, async (_match, href) => {
    const css = await readBuildAsset(outDir, href, consumedAssets);
    return `<style>\n${css.replace(/<\/style/gi, "<\\/style")}\n</style>`;
  });
  html = await replaceAsync(html, /<script\s+type="module"[^>]+src="([^"]+)"[^>]*><\/script>/g, async (_match, src) => {
    const js = await readBuildAsset(outDir, src, consumedAssets);
    inlineScripts.push(`<script>\n(() => {\n${js.replace(/<\/script/gi, "<\\/script")}\n})();\n</script>`);
    return "";
  });
  let assetNames;
  try { assetNames = await readdir(path.join(outDir, "assets")); }
  catch (error) { if (error.code !== "ENOENT") throw error; assetNames = []; }
  const leftovers = assetNames.filter((name) => !consumedAssets.has(`assets/${name}`));
  if (leftovers.length) throw new Error(`The widget build emitted non-inlined assets: ${leftovers.join(", ")}`);
  const scripts = inlineScripts.join("\n");
  html = html.includes("</body>") ? html.replace("</body>", () => `${scripts}\n</body>`) : `${html}\n${scripts}`;
  assertClassicWidgetHtml(html);
  return html;
}

async function readBuildAsset(outDir, assetPath, consumedAssets) {
  const normalized = assetPath.replace(/^\//, "");
  const resolved = path.resolve(outDir, normalized);
  if (!resolved.startsWith(`${path.resolve(outDir)}${path.sep}`)) throw new Error("Build asset path escapes its output directory.");
  consumedAssets.add(normalized);
  return readFile(resolved, "utf8");
}

async function replaceAsync(source, pattern, replacer) {
  let result = "";
  let lastIndex = 0;
  for (const match of source.matchAll(pattern)) {
    result += source.slice(lastIndex, match.index) + await replacer(...match);
    lastIndex = match.index + match[0].length;
  }
  return result + source.slice(lastIndex);
}

async function atomicWrite(filePath, contents) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, contents);
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const unknown = process.argv.slice(2).find((arg) => !["--check", "--force"].includes(arg));
  try {
    if (unknown) throw new Error(`Unknown argument: ${unknown}. Use --check or --force.`);
    const result = await buildWidgetArtifact({ checkOnly: process.argv.includes("--check"), force: process.argv.includes("--force") });
    console.log(`Native widget ${result.reused ? "verified" : "built"}: ${result.htmlBytes} bytes, ${result.nativeScriptCount} classic scripts, ${result.artifactDir}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
