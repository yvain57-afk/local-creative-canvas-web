import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const pluginName = "local-creative-canvas-plugin";

async function readJson(relativePath) {
  return JSON.parse(await readFile(join(root, relativePath), "utf8"));
}

test("the fork has an identity and cache namespace independent from Cowart", async () => {
  const [codexManifest, agentManifest, packageManifest, marketplace, codexMcp, agentMcp] = await Promise.all([
    readJson(".codex-plugin/plugin.json"),
    readJson("plugin.json"),
    readJson("package.json"),
    readJson(".agents/plugins/marketplace.json"),
    readJson(".mcp.json"),
    readJson("mcp.json"),
  ]);
  const { COWART_STATIC_BUILD_DIR } = await import("../mcp/lib/cowart-static-widget.mjs");
  const namespaceSources = await Promise.all([
    readFile(join(root, "src/App.jsx"), "utf8"),
    readFile(join(root, "skills/cowart-open-canvas/agents/openai.yaml"), "utf8"),
    readFile(join(root, "skills/cowart-image-gen/agents/openai.yaml"), "utf8"),
    readFile(join(root, "skills/cowart-image-edit/agents/openai.yaml"), "utf8"),
  ]);
  const readmes = await Promise.all([
    readFile(join(root, "README.md"), "utf8"),
    readFile(join(root, "README.en.md"), "utf8"),
  ]);

  assert.equal(codexManifest.name, pluginName);
  assert.equal(agentManifest.name, pluginName);
  assert.equal(packageManifest.name, pluginName);
  assert.equal(codexManifest.interface.displayName, "Local Creative Canvas");
  assert.equal(marketplace.name, "local-creative-canvas-dev");
  assert.deepEqual(Object.keys(codexMcp.mcpServers), ["local_creative_canvas_mcp"]);
  assert.deepEqual(Object.keys(agentMcp.mcpServers), ["local_creative_canvas_mcp"]);
  assert.equal(COWART_STATIC_BUILD_DIR, join(root, "assets", "widget"));
  assert.doesNotMatch(namespaceSources.join("\n"), /plugin:\/\/cowart|\$cowart:/);
  assert.match(namespaceSources.join("\n"), /local-creative-canvas-plugin/);
  assert.doesNotMatch(readmes.join("\n"), /cowart@cowart-github|zhongerxin\/Cowart --ref main/);
  assert.match(readmes.join("\n"), /local-creative-canvas-plugin@local-creative-canvas-dev/);
});

test("the open-canvas workflow never treats dispatch as visible success", async () => {
  const source = await readFile(join(root, "skills/cowart-open-canvas/SKILL.md"), "utf8");

  assert.match(source, /successful MCP tool result only proves/u);
  assert.match(source, /Never say that the canvas is open, fullscreen, or ready until the user confirms/u);
  assert.match(source, /widget_running/u);
  assert.match(source, /fully quit and reopen Codex/u);
});
