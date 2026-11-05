import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the default canvas entry does not load the archived visual library panel", async () => {
  const appSource = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");

  assert.doesNotMatch(appSource, /import\s+VisualStyleLibraryPanel\b/u);
  assert.doesNotMatch(appSource, /<VisualStyleLibraryPanel\b/u);
});
