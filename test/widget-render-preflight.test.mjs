import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("render reports missing or damaged artifacts before returning a widget and recovers after repair", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "canvas-render-preflight-"));
  const pluginRoot = join(root, "plugin");
  const projectDir = join(root, "project");
  const artifactDir = join(pluginRoot, "assets", "widget");
  const manifest = JSON.parse(await readFile(new URL("../.codex-plugin/plugin.json", import.meta.url), "utf8"));
  await mkdir(join(pluginRoot, ".codex-plugin"), { recursive: true });
  await mkdir(projectDir);
  await writeFile(join(pluginRoot, ".codex-plugin", "plugin.json"), JSON.stringify(manifest));
  const client = new Client({ name: "widget-render-preflight-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../mcp/server.mjs", import.meta.url).pathname],
    env: { ...process.env, COWART_PLUGIN_ROOT: pluginRoot, COWART_PROJECT_DIR: projectDir, COWART_CANVAS_DIR: join(projectDir, "canvas") },
  });
  t.after(async () => {
    await client.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await client.connect(transport);
  const render = () => client.callTool({ name: "render_local_creative_canvas_widget", arguments: { projectDir } });

  const missing = await render();
  assert.equal(missing.isError, true, "a missing install artifact must not return successful widget metadata");
  assert.match(missing.content[0].text, /npm run build:widget/);
  assert.equal(missing.structuredContent, undefined);

  const html = "<html><body><script>globalThis.ready=true</script></body></html>";
  await mkdir(artifactDir, { recursive: true });
  await writeFile(join(artifactDir, "canvas.html"), html);
  await writeFile(join(artifactDir, "manifest.json"), JSON.stringify({
    formatVersion: 1,
    pluginVersion: manifest.version,
    htmlSha256: createHash("sha256").update(html).digest("hex"),
  }));
  const repaired = await render();
  assert.notEqual(repaired.isError, true);
  assert.equal(repaired.structuredContent.staticDir, artifactDir);
  assert.equal(repaired.structuredContent.projectDir, projectDir);

  await writeFile(join(artifactDir, "canvas.html"), "<script>broken(</script>");
  const damaged = await render();
  assert.equal(damaged.isError, true);
  assert.equal(damaged.structuredContent, undefined);
  await assert.rejects(access(join(projectDir, "canvas")), { code: "ENOENT" });
});
