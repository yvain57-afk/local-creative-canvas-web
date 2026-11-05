import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=",
  "base64",
);

function emptySnapshot() {
  return {
    schema: { schemaVersion: 2, sequences: {} },
    store: {
      "page:page": {
        id: "page:page",
        typeName: "page",
        name: "Page 1",
        index: "a1",
        meta: {},
      },
    },
  };
}

test("one batch copies every image and saves one snapshot with stable batch metadata", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const firstPath = join(projectDir, "first.png");
  const secondPath = join(projectDir, "second.png");
  await writeFile(firstPath, tinyPng);
  await writeFile(secondPath, tinyPng);
  let savedSnapshot = null;
  let saveCount = 0;
  let focusRequest = null;

  const { insertLocalCreativeImageBatch } = await import("../mcp/lib/image-batch.mjs");
  assert.equal(typeof insertLocalCreativeImageBatch, "function");
  const result = await insertLocalCreativeImageBatch(
    {
      projectDir,
      batchTitle: "S70 Natural Science Series",
      productMasterId: "garmin-s70",
      variantId: "gray",
      prompt: "Golf course contour archive poster",
      visualRecipe: {
        id: "cookbook:golf-contour-archive",
        name: "Golf Contour Archive",
        family: "product-commercial",
        primaryMechanism: "force-lines",
        secondaryMechanism: "core-focus",
        strength: "campaign",
        sourceUrl: "https://example.com/styles/golf-contour-archive",
        license: "CC BY 4.0",
        attribution: "@ExampleDesigner",
      },
      generation: {
        targetTool: "GPT-Image",
        model: "GPT-Image-2",
      },
      columns: 2,
      itemWidth: 360,
      itemHeight: 640,
      gapX: 40,
      gapY: 50,
      origin: { x: 100, y: 200 },
      images: [
        { imagePath: firstPath, altText: "Concept one" },
        { imagePath: secondPath, altText: "Concept two" },
      ],
    },
    {
      readCanvasState: async () => ({
        snapshot: emptySnapshot(),
        viewState: { currentPageId: "page:page" },
      }),
      saveCanvasSnapshot: async (_args, snapshot) => {
        saveCount += 1;
        savedSnapshot = snapshot;
        return { ok: true, storage: "per-page", paths: [] };
      },
      writeFocusRequest: async (_args, request) => {
        focusRequest = request;
        return { ok: true, focusRequest: request };
      },
    },
  );

  assert.equal(saveCount, 1);
  assert.equal(result.shapeIds.length, 2);
  assert.deepEqual(result.bounds, { x: 100, y: 200, width: 760, height: 640 });
  const shapes = result.shapeIds.map((id) => savedSnapshot.store[id]);
  assert.deepEqual(shapes.map((shape) => [shape.x, shape.y]), [[100, 340], [500, 340]]);
  assert.ok(shapes.every(shape => shape.props.w === shape.props.h), 'square fixtures fit inside portrait cells without stretching');
  assert.deepEqual(shapes.map((shape) => shape.meta.localCreative.batchIndex), [0, 1]);
  assert.equal(shapes[0].meta.localCreative.batchId, shapes[1].meta.localCreative.batchId);
  assert.equal(shapes[0].meta.localCreative.productMasterId, "garmin-s70");
  assert.deepEqual(shapes[0].meta.localCreative.visualRecipe, {
    id: "cookbook:golf-contour-archive",
    name: "Golf Contour Archive",
    family: "product-commercial",
    primaryMechanism: "force-lines",
    secondaryMechanism: "core-focus",
    strength: "campaign",
    sourceUrl: "https://example.com/styles/golf-contour-archive",
    license: "CC BY 4.0",
    attribution: "@ExampleDesigner",
  });
  assert.deepEqual(shapes[0].meta.localCreative.generation, {
    targetTool: "GPT-Image",
    model: "GPT-Image-2",
  });
  assert.equal(shapes[0].props.altText, "Concept one");
  assert.equal(Object.hasOwn(shapes[0].meta.localCreative, "sourceImagePath"), false);
  assert.equal(focusRequest.requestId, result.focusRequest.requestId);
  assert.equal(focusRequest.pageId, "page:page");
  assert.deepEqual(focusRequest.shapeIds, result.shapeIds);
  assert.deepEqual(focusRequest.bounds, result.pageBounds);

  const assetFiles = await readdir(join(projectDir, "canvas", "pages", "page", "assets"));
  assert.equal(assetFiles.length, 2);
  assert.deepEqual(await Promise.all(assetFiles.map((name) =>
    readFile(join(projectDir, "canvas", "pages", "page", "assets", name)))), [tinyPng, tinyPng]);
});

test("concurrent batches serialize their read and save cycle", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const imagePath = join(projectDir, "source.png");
  await writeFile(imagePath, tinyPng);
  let currentSnapshot = emptySnapshot();
  const dependencies = {
    readCanvasState: async () => ({
      snapshot: JSON.parse(JSON.stringify(currentSnapshot)),
      viewState: { currentPageId: "page:page" },
    }),
    saveCanvasSnapshot: async (_args, snapshot) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      currentSnapshot = snapshot;
      return { ok: true, storage: "per-page", paths: [] };
    },
  };
  const { insertLocalCreativeImageBatch } = await import("../mcp/lib/image-batch.mjs");

  await Promise.all([
    insertLocalCreativeImageBatch({ projectDir, batchId: "batch-one", images: [{ imagePath }] }, dependencies),
    insertLocalCreativeImageBatch({ projectDir, batchId: "batch-two", images: [{ imagePath }] }, dependencies),
  ]);

  const batchShapes = Object.values(currentSnapshot.store).filter(
    (record) => record?.typeName === "shape" && record.meta?.localCreative?.batchId,
  );
  assert.deepEqual(batchShapes.map((shape) => shape.meta.localCreative.batchId).sort(), ["batch-one", "batch-two"]);
});

test("canvas transactions expose a single-page atomic save for batch mutations", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { withCowartCanvasTransaction } = await import("../mcp/lib/canvas-storage.mjs");

  const hasSinglePageSave = await withCowartCanvasTransaction(
    { projectDir },
    async (transaction) => typeof transaction.saveCanvasPageSnapshot === "function",
  );

  assert.equal(hasSinglePageSave, true);
});

test("invalid visual recipe strength is rejected before the canvas is read", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const imagePath = join(projectDir, "source.png");
  await writeFile(imagePath, tinyPng);
  let readCount = 0;
  const { insertLocalCreativeImageBatch } = await import("../mcp/lib/image-batch.mjs");

  await assert.rejects(
    insertLocalCreativeImageBatch(
      {
        projectDir,
        images: [{ imagePath }],
        visualRecipe: {
          id: "custom:test-style",
          primaryMechanism: "core-focus",
          strength: "maximum",
        },
      },
      {
        readCanvasState: async () => {
          readCount += 1;
          return { snapshot: emptySnapshot(), viewState: { currentPageId: "page:page" } };
        },
        saveCanvasSnapshot: async () => ({ ok: true }),
      },
    ),
    /visualRecipe\.strength must be draft, production, or campaign/,
  );
  assert.equal(readCount, 0);
});

test("a corrupt focus request never prevents the canvas state from loading", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const canvasDir = join(projectDir, "canvas");
  await mkdir(canvasDir, { recursive: true });
  await writeFile(join(canvasDir, "local-creative-focus.json"), JSON.stringify({ bad: true }));
  const { readCowartCanvasState } = await import("../mcp/lib/canvas-storage.mjs");

  const state = await readCowartCanvasState({ projectDir });

  assert.equal(state.storage, "empty");
  assert.equal(state.focusRequest, null);
  assert.match(state.focusRequestError, /Invalid focus request/);
});

test("batch origin and anchor cannot be combined", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const imagePath = join(projectDir, "source.png");
  await writeFile(imagePath, tinyPng);
  const snapshot = emptySnapshot();
  snapshot.store["shape:anchor"] = {
    id: "shape:anchor",
    typeName: "shape",
    type: "image",
    parentId: "page:page",
    x: 0,
    y: 0,
    props: { w: 100, h: 100 },
  };
  const { insertLocalCreativeImageBatch } = await import("../mcp/lib/image-batch.mjs");

  await assert.rejects(
    insertLocalCreativeImageBatch(
      {
        projectDir,
        images: [{ imagePath }],
        anchorShapeId: "shape:anchor",
        origin: { x: 100, y: 100 },
      },
      {
        readCanvasState: async () => ({ snapshot, viewState: { currentPageId: "page:page" } }),
        saveCanvasSnapshot: async () => ({ ok: true }),
      },
    ),
    /origin and anchorShapeId cannot both be provided/,
  );
});

test("a rejected canvas save removes every copied file and never queues focus", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-batch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const imagePath = join(projectDir, "source.png");
  await writeFile(imagePath, tinyPng);
  let focusWrites = 0;
  const { insertLocalCreativeImageBatch } = await import("../mcp/lib/image-batch.mjs");

  await assert.rejects(
    insertLocalCreativeImageBatch(
      { projectDir, images: [{ imagePath }, { imagePath }] },
      {
        readCanvasState: async () => ({
          snapshot: emptySnapshot(),
          viewState: { currentPageId: "page:page" },
        }),
        saveCanvasSnapshot: async () => ({ ok: false, message: "simulated disk failure" }),
        writeFocusRequest: async () => {
          focusWrites += 1;
        },
      },
    ),
    /simulated disk failure/,
  );

  const assetsDir = join(projectDir, "canvas", "pages", "page", "assets");
  assert.deepEqual(await readdir(assetsDir), []);
  assert.equal(focusWrites, 0);
});
