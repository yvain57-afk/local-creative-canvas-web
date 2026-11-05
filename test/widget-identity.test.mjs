import assert from "node:assert/strict";
import test from "node:test";

test("Local Creative Canvas owns unique MCP widget identifiers", async () => {
  const identity = await import("../mcp/lib/widget-identity.mjs").catch(() => null);

  assert.ok(identity, "widget identity module must exist");
  assert.equal(
    identity.LOCAL_CREATIVE_CANVAS_RENDER_TOOL,
    "render_local_creative_canvas_widget",
  );
  assert.equal(
    identity.LOCAL_CREATIVE_CANVAS_WIDGET_URI,
    "ui://widget/local-creative-canvas/canvas.html",
  );
  assert.equal(
    identity.LOCAL_CREATIVE_CANVAS_WIDGET_NAME,
    "local-creative-canvas-widget",
  );

  assert.notEqual(identity.LOCAL_CREATIVE_CANVAS_RENDER_TOOL, "render_cowart_canvas_widget");
  assert.notEqual(identity.LOCAL_CREATIVE_CANVAS_WIDGET_URI, "ui://widget/cowart/canvas.html");
});
