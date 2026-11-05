import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { pluginPath } from "./plugin-root.mjs";
import { assertClassicWidgetHtml } from "./native-widget-artifact.mjs";

// Keep the exported name for callers that display the widget's local location.
export const COWART_STATIC_BUILD_DIR = pluginPath("assets", "widget");
export const WIDGET_HTML_FILE = "canvas.html";
export const WIDGET_MANIFEST_FILE = "manifest.json";

const cachedArtifacts = new Map();

export async function cowartStaticHtml({
  artifactDir = COWART_STATIC_BUILD_DIR,
  expectedVersion,
} = {}) {
  const version = expectedVersion ?? JSON.parse(
    await readFile(pluginPath(".codex-plugin", "plugin.json"), "utf8"),
  ).version;
  const htmlPath = path.join(artifactDir, WIDGET_HTML_FILE);
  let manifest;
  let fileStat;
  try {
    [manifest, fileStat] = await Promise.all([
      readFile(path.join(artifactDir, WIDGET_MANIFEST_FILE), "utf8").then(JSON.parse),
      stat(htmlPath),
    ]);
  } catch (cause) {
    throw artifactError("COWART_WIDGET_ARTIFACT_MISSING", artifactDir, cause);
  }

  if (
    manifest?.formatVersion !== 1
    || manifest.pluginVersion !== version
    || !/^[a-f0-9]{64}$/.test(manifest.htmlSha256 || "")
  ) {
    throw artifactError("COWART_WIDGET_ARTIFACT_INVALID", artifactDir);
  }

  const cacheKey = `${artifactDir}:${manifest.htmlSha256}:${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}`;
  if (cachedArtifacts.has(cacheKey)) return cachedArtifacts.get(cacheKey);

  let html;
  try {
    html = await readFile(htmlPath, "utf8");
    const digest = createHash("sha256").update(html).digest("hex");
    if (digest !== manifest.htmlSha256) throw new Error("Widget HTML checksum does not match its manifest.");
    assertClassicWidgetHtml(html);
  } catch (cause) {
    throw artifactError("COWART_WIDGET_ARTIFACT_INVALID", artifactDir, cause);
  }

  // A rebuild in the same developer checkout must replace the prior HTML.
  cachedArtifacts.clear();
  cachedArtifacts.set(cacheKey, html);
  return html;
}

function artifactError(code, artifactDir, cause) {
  return Object.assign(new Error(
    `画布安装包的预构建界面缺失、过期或损坏：${artifactDir}。请重新安装完整插件；开发者请先运行 npm run build:widget。打开画布不会自动安装依赖或编译。`,
    cause ? { cause } : undefined,
  ), { code });
}
