import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("the MCP server exposes path-safe product reads only to the widget app", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-tools-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["./scripts/start-mcp.mjs"],
    env: {
      ...process.env,
      COWART_PROJECT_DIR: projectDir,
      COWART_CANVAS_DIR: join(projectDir, "canvas"),
    },
  });
  const client = new Client({ name: "product-widget-tools-test", version: "1.0.0" });
  t.after(async () => {
    await client.close().catch(() => {});
    await rm(projectDir, { recursive: true, force: true });
  });
  await client.connect(transport);

  const result = await client.listTools();
  const toolNames = result.tools.map((tool) => tool.name);
  assert.ok(!toolNames.includes("search_local_creative_visual_styles"));
  assert.ok(!toolNames.includes("read_local_creative_visual_style_preview"));
  assert.doesNotMatch(client.getInstructions(), /visual.prompt.library|search_local_creative_visual_styles/iu);
  for (const name of [
    "render_local_creative_canvas_widget",
    "get_cowart_canvas_state",
    "save_cowart_canvas_state",
    "insert_cowart_image",
    "insert_local_creative_image_batch",
  ]) {
    assert.ok(toolNames.includes(name), `missing core canvas tool: ${name}`);
  }
  const expectedNames = [
    "list_local_creative_product_catalog",
    "get_local_creative_product_master_for_widget",
    "read_local_creative_product_reference_preview",
  ];
  for (const name of expectedNames) {
    const tool = result.tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `missing app-safe product tool: ${name}`);
    assert.deepEqual(tool._meta?.ui?.visibility, ["app"]);
    assert.equal(tool._meta?.["openai/widgetAccessible"], true);
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.annotations?.idempotentHint, true);
    assert.equal(tool.annotations?.openWorldHint, false);
  }
});
