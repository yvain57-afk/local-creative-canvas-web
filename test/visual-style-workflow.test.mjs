import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVisualStyleFollowUpMessage,
  filterVisualStyles,
} from "../src/visualStyleWorkflow.js";

const styles = [
  {
    id: "cookbook:product-focus",
    name: "Product Focus",
    summary: "Commercial product composition with a single focal point.",
    family: { id: "product-commercial", label: "商品与商业" },
    mechanisms: [
      { id: "core-focus", label: "视觉聚核" },
      { id: "type-as-space", label: "文字即空间" },
    ],
    clusters: [{ id: "product-ad", label: "product-ad" }],
    aspectRatios: ["9:16", "16:9"],
    previewViews: ["landscape", "portrait"],
    source: "ai-visual-prompt-cookbook",
    sourceUrl: "https://github.com/example/product-focus/style.json",
    license: "CC BY 4.0",
    attribution: "@ExampleAuthor",
  },
  {
    id: "cookbook:editorial-grid",
    name: "Editorial Grid",
    summary: "A quiet cultural poster.",
    family: { id: "editorial-poster", label: "编辑海报" },
    mechanisms: [{ id: "modular-grid", label: "模块网格" }],
    clusters: [{ id: "editorial-minimal", label: "editorial-minimal" }],
    aspectRatios: ["9:16"],
    previewViews: ["portrait"],
    source: "ai-visual-prompt-cookbook",
    license: "CC BY 4.0",
    attribution: "@ExampleAuthor",
  },
];

test("visual style filtering supports plain-language search and favorites", () => {
  assert.deepEqual(
    filterVisualStyles(styles, { query: "商品 聚核" }).map((style) => style.id),
    ["cookbook:product-focus"],
  );
  assert.deepEqual(
    filterVisualStyles(styles, {
      favoritesOnly: true,
      favoriteIds: new Set(["cookbook:editorial-grid"]),
    }).map((style) => style.id),
    ["cookbook:editorial-grid"],
  );
});

test("applying a style compiles a complete Codex follow-up request", () => {
  const message = buildVisualStyleFollowUpMessage({
    style: styles[0],
    view: "portrait",
    strength: "campaign",
    batchSize: 4,
  });

  assert.match(message, /\$visual-prompt-library/u);
  assert.match(message, /cookbook:product-focus/u);
  assert.match(message, /product-commercial/u);
  assert.match(message, /core-focus/u);
  assert.match(message, /campaign/u);
  assert.match(message, /9:16/u);
  assert.match(message, /4 张/u);
  assert.match(message, /当前对话.*产品主档.*参考素材/u);
  assert.match(message, /insert_local_creative_image_batch/u);
  assert.doesNotMatch(message, /undefined|null/u);
});
