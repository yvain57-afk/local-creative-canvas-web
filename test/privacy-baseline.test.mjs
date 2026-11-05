import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;

test("the local canvas plugin ships without analytics entry points or credentials", async () => {
  const serverSource = await readFile(join(root, "mcp", "server.mjs"), "utf8");
  const appSource = await readFile(join(root, "src", "App.jsx"), "utf8");
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

  assert.doesNotMatch(serverSource, /ga4|google-analytics|track_cowart_analytics_event/i);
  assert.doesNotMatch(appSource, /\.\/analytics\.js|trackCanvasOpened|trackAnnotationCreated/);
  assert.doesNotMatch(appSource, /\bpromptType:\s*['"]/);
  assert.equal(packageJson.scripts["probe:analytics"], undefined);
  assert.equal(packageJson.scripts["probe:ga4"], undefined);

  for (const relativePath of [
    ".codex-plugin/analytics.json",
    "mcp/lib/ga4-analytics.mjs",
    "src/analytics.js",
    "scripts/probe-analytics.mjs",
    "scripts/probe-ga4.mjs",
  ]) {
    await assert.rejects(access(join(root, relativePath)), { code: "ENOENT" });
  }
});
