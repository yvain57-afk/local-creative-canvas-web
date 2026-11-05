import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  readVisualStylePreview,
  searchVisualStyles,
} from "../mcp/lib/visual-library.mjs";

async function writeLibrary(records) {
  const libraryDir = await mkdtemp(join(tmpdir(), "local-creative-visual-library-"));
  const referencesDir = join(libraryDir, "references");
  await mkdir(referencesDir, { recursive: true });
  await writeFile(
    join(referencesDir, "source-index.json"),
    JSON.stringify({
      name: "visual-prompt-library-source-index",
      generated_at: "2026-08-22T00:00:00.000Z",
      records,
    }),
  );
  return libraryDir;
}

function licensedStyle(overrides = {}) {
  return {
    id: "cookbook:product-focus",
    source: "ai-visual-prompt-cookbook",
    source_license: "CC BY 4.0",
    attribution: "@ExampleAuthor",
    url: "https://github.com/example/styles/product-focus/style.json",
    style_name: "Product Focus",
    style_slug: "product-focus",
    summary: "A controlled commercial product composition.",
    primary_family: "product-commercial",
    mechanisms: ["core-focus", "type-as-space"],
    style_clusters: ["product-ad"],
    aspect_ratios: ["9:16", "16:9"],
    preview_urls: {
      landscape: "https://raw.githubusercontent.com/example/styles/abc/product-focus/preview-16x9.jpg",
      portrait: "https://raw.githubusercontent.com/example/styles/abc/product-focus/preview-9x16.jpg",
    },
    variables: ["SUBJECT", "PROMPT_TEXT_MUST_NOT_REACH_THE_WIDGET"],
    variable_schema: { SUBJECT: "long prompt material" },
    local_style_path: "references/cookbook/styles/product-focus/style.json",
    ...overrides,
  };
}

test("visual styles expose searchable metadata without prompt material", async () => {
  const libraryDir = await writeLibrary([
    licensedStyle(),
    licensedStyle({
      id: "cookbook:no-preview",
      style_name: "No Preview",
      style_slug: "no-preview",
      preview_urls: undefined,
    }),
  ]);

  const result = await searchVisualStyles({
    libraryDir,
    query: "商品商业 聚焦",
    family: "product-commercial",
    mechanism: "core-focus",
    limit: 20,
  });

  assert.equal(result.total, 1);
  assert.equal(result.matched, 1);
  assert.equal(result.styles[0].id, "cookbook:product-focus");
  assert.equal(result.styles[0].family.label, "商品与商业");
  assert.equal(result.styles[0].mechanisms[0].label, "视觉聚核");
  assert.deepEqual(result.styles[0].previewViews, ["landscape", "portrait"]);
  assert.equal(result.facets.families[0].id, "product-commercial");

  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /PROMPT_TEXT_MUST_NOT_REACH_THE_WIDGET/);
  assert.doesNotMatch(serialized, /variable_schema|local_style_path|preview_urls/);
  assert.doesNotMatch(serialized, /raw\.githubusercontent\.com/);
});

test("a selected preview is fetched from the indexed trusted source and returned as a data URL", async () => {
  const libraryDir = await writeLibrary([licensedStyle()]);
  const requestedUrls = [];

  const preview = await readVisualStylePreview({
    libraryDir,
    styleId: "cookbook:product-focus",
    view: "portrait",
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return new Response(Buffer.from("preview-image"), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    },
  });

  assert.deepEqual(requestedUrls, [
    "https://raw.githubusercontent.com/example/styles/abc/product-focus/preview-9x16.jpg",
  ]);
  assert.equal(preview.styleId, "cookbook:product-focus");
  assert.equal(preview.view, "portrait");
  assert.match(preview.dataUrl, /^data:image\/jpeg;base64,/);
  assert.equal(preview.attribution, "@ExampleAuthor");
});

test("preview loading rejects hosts that are not trusted by the local library bridge", async () => {
  const libraryDir = await writeLibrary([
    licensedStyle({
      preview_urls: {
        portrait: "https://images.example.invalid/private-preview.jpg",
      },
    }),
  ]);

  await assert.rejects(
    readVisualStylePreview({
      libraryDir,
      styleId: "cookbook:product-focus",
      view: "portrait",
      fetchImpl: async () => new Response("should not run"),
    }),
    /trusted preview host/u,
  );
});
