import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { setupPlugin } from "../scripts/setup-plugin.mjs";

async function fixture(t) {
  const rootDir = await mkdtemp(join(tmpdir(), "canvas startup "));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  await mkdir(join(rootDir, "scripts"));
  await copyFile(new URL("../scripts/start-mcp.mjs", import.meta.url), join(rootDir, "scripts/start-mcp.mjs"));
  return rootDir;
}

test("missing runtime dependencies fail promptly without starting npm or writing node_modules", async (t) => {
  const rootDir = await fixture(t);
  await mkdir(join(rootDir, "bin"));
  const marker = join(rootDir, "npm-was-started");
  await writeFile(join(rootDir, "bin/npm"), '#!/bin/sh\n: > "$CANVAS_START_TEST_MARKER"\nexit 1\n', { mode: 0o755 });

  const result = spawnSync(process.execPath, [join(rootDir, "scripts/start-mcp.mjs")], {
    env: { ...process.env, PATH: join(rootDir, "bin"), CANVAS_START_TEST_MARKER: marker, NODE_PATH: "" },
    encoding: "utf8",
    timeout: 3000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /缺少运行依赖/);
  assert.match(result.stderr, /proper-lockfile/);
  assert.match(result.stderr, /setup-plugin\.mjs/);
  assert.match(result.stderr, /没有联网安装或现场编译/);
  assert.doesNotMatch(result.stderr, /@vitejs\/plugin-react|@tldraw\/assets|\bvite\b/);
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  assert.ok(!(await readdir(rootDir)).includes("node_modules"));
});

test("MCP startup accepts runtime dependencies without compiler packages", async (t) => {
  const rootDir = await fixture(t);
  const entryPoints = [
    "@modelcontextprotocol/ext-apps/server.js",
    "@modelcontextprotocol/sdk/server/mcp.js",
    "fractional-indexing/index.js", "proper-lockfile/index.js",
    "react/index.js", "react-dom/index.js", "tldraw/index.js", "zod/index.js",
  ];
  for (const entry of entryPoints) {
    const file = join(rootDir, "node_modules", entry);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "module.exports = {};\n");
  }
  await mkdir(join(rootDir, "mcp"));
  await writeFile(join(rootDir, "mcp/server.mjs"), 'process.stdout.write("server reached");\n');
  const result = spawnSync(process.execPath, [join(rootDir, "scripts/start-mcp.mjs")], {
    encoding: "utf8", timeout: 3000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "server reached");
});

test("explicit setup installs the lock before prebuilding, and stops after installation failure", async (t) => {
  const rootDir = await fixture(t);
  await writeFile(join(rootDir, "package-lock.json"), "{}");
  const commands = [];
  setupPlugin({ rootDir, run: (args, cwd) => commands.push({ args, cwd }) });
  assert.deepEqual(commands, [
    { args: ["ci", "--no-audit", "--no-fund"], cwd: rootDir },
    { args: ["run", "build:widget"], cwd: rootDir },
  ]);

  const failedCommands = [];
  assert.throws(() => setupPlugin({
    rootDir,
    run(args) {
      failedCommands.push(args);
      throw new Error("offline installation failed");
    },
  }), /offline installation failed/);
  assert.equal(failedCommands.length, 1);
});
