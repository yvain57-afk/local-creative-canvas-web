import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { buildWidgetArtifact, inlineViteBuild, widgetSourceHash } from "../scripts/build-widget-artifact.mjs";

async function sourceFixture(t) {
  const rootDir = await mkdtemp(join(tmpdir(), "canvas-widget-source-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const files = {
    ".codex-plugin/plugin.json": '{"version":"test-version"}',
    "index.html": '<div id="root"></div>',
    "package.json": "{}",
    "package-lock.json": "{}",
    "vite.config.js": "export default {}",
    "scripts/build-widget-artifact.mjs": "",
    "scripts/vite-build-once.mjs": "",
    "mcp/lib/native-widget-artifact.mjs": "",
    "mcp/lib/cowart-static-widget.mjs": "",
    "mcp/lib/widget-resource.mjs": "",
    "src/main.jsx": "console.log(1)",
    "public/icon.svg": "<svg/>",
  };
  for (const [file, contents] of Object.entries(files)) {
    await mkdir(dirname(join(rootDir, file)), { recursive: true });
    await writeFile(join(rootDir, file), contents);
  }
  return rootDir;
}

test("widget build cache changes when source, dependency lock or compiler changes", async (t) => {
  const rootDir = await sourceFixture(t);
  const baseline = await widgetSourceHash(rootDir);
  for (const file of ["src/main.jsx", "public/icon.svg", "package-lock.json", "vite.config.js", "scripts/build-widget-artifact.mjs"]) {
    const original = await readFile(join(rootDir, file), "utf8");
    await writeFile(join(rootDir, file), `${original}\nchanged`);
    assert.notEqual(await widgetSourceHash(rootDir), baseline, file);
    await writeFile(join(rootDir, file), original);
    assert.equal(await widgetSourceHash(rootDir), baseline, file);
  }
});

test("explicit widget builds never install missing development dependencies", async (t) => {
  const rootDir = await sourceFixture(t);
  await assert.rejects(buildWidgetArtifact({ rootDir }), /local Vite dependency is missing.*npm ci.*no dependencies will be installed/);
  assert.equal((await readdir(rootDir)).includes("node_modules"), false);
  assert.equal((await readdir(rootDir)).includes("assets"), false);
});

test("check-only fails for missing artifacts without running the compiler", async (t) => {
  const rootDir = await sourceFixture(t);
  await assert.rejects(buildWidgetArtifact({ rootDir, checkOnly: true }), /Prebuilt widget failed validation.*build:widget/);
  assert.equal((await readdir(rootDir)).includes("assets"), false);
});

test("Vite inlining fails the real classic parse gate instead of hiding import.meta", async (t) => {
  const rootDir = await sourceFixture(t);
  await mkdir(join(rootDir, "assets"));
  await writeFile(join(rootDir, "index.html"), '<html><body><script type="module" src="/assets/main.js"></script></body></html>');
  await writeFile(join(rootDir, "assets/main.js"), "console.log(import.meta.url)");
  await assert.rejects(inlineViteBuild(rootDir), /classic script.*does not parse/);
  await writeFile(join(rootDir, "assets/main.js"), "globalThis.ready = true;");
  const html = await inlineViteBuild(rootDir);
  assert.doesNotMatch(html, /type="module"/);
  assert.match(html, /globalThis.ready = true;/);
});
