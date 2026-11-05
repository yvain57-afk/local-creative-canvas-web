import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the widget consumes initial and refreshed focus requests", async () => {
  const [appSource, clientSource] = await Promise.all([
    readFile(new URL("../src/App.jsx", import.meta.url), "utf8"),
    readFile(new URL("../src/cowartClient.js", import.meta.url), "utf8"),
  ]);

  assert.match(clientSource, /export async function refreshCowartCanvasState/);
  assert.match(clientSource, /focusRequest:\s*state\.focusRequest/);
  assert.match(appSource, /applyCowartFocusRequest/);
  assert.match(appSource, /focusLatestBatch\(focusRequest\)/);
  assert.match(appSource, /focusLatestBatch\(nextCanvasState\.focusRequest\)/);
});
