import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProductGenerationMessage,
  createLatestProductRequestCoordinator,
  normalizeProductSelection,
} from "../src/products/productWorkspace.js";

function s70Master() {
  return {
    schemaVersion: 1,
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    preserveFeatures: [" round bezel ", "three right-side buttons", "round bezel", ""],
    variants: [
      {
        id: "gray",
        name: "灰色",
        references: [
          {
            id: "gray-front",
            role: "subject",
            strength: "strict",
            path: "product-masters/garmin-s70/assets/gray-front.png",
          },
          {
            id: "gray-edit",
            role: "edit-source",
            strength: "guided",
            path: "product-masters/garmin-s70/assets/gray-edit.png",
          },
          {
            id: "gray-style",
            role: "style",
            strength: "inspiration",
            path: "product-masters/garmin-s70/assets/gray-style.png",
          },
        ],
      },
      {
        id: "bronze",
        name: "古铜色",
        references: [],
      },
    ],
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("product selection defaults to the master variant and keeps only identity references", () => {
  const selection = normalizeProductSelection(s70Master());

  assert.deepEqual(selection, {
    productMasterId: "garmin-s70",
    productName: "Garmin Approach S70",
    variantId: "gray",
    variantName: "灰色",
    preserveFeatures: ["round bezel", "three right-side buttons"],
    references: [
      {
        id: "gray-front",
        role: "subject",
        strength: "strict",
      },
      {
        id: "gray-edit",
        role: "edit-source",
        strength: "guided",
      },
    ],
  });
});

test("switching variants selects that variant and falls back to all of its references", () => {
  const master = s70Master();
  master.variants[1].references = [
    {
      id: "bronze-style",
      role: "style",
      strength: "guided",
      path: "product-masters/garmin-s70/assets/bronze-style.jpg",
    },
    {
      id: "bronze-angle",
      role: "composition",
      strength: "inspiration",
      path: "product-masters/garmin-s70/assets/bronze-angle.jpg",
    },
  ];

  const selection = normalizeProductSelection(master, "bronze");

  assert.equal(selection.variantId, "bronze");
  assert.equal(selection.variantName, "古铜色");
  assert.deepEqual(
    selection.references.map(({ id, role }) => ({ id, role })),
    [
      { id: "bronze-style", role: "style" },
      { id: "bronze-angle", role: "composition" },
    ],
  );
});

test("missing variant choices fall back safely and malformed masters return no selection", () => {
  const master = s70Master();
  master.defaultVariantId = "retired-color";

  assert.equal(normalizeProductSelection(master, "missing-color")?.variantId, "gray");
  assert.equal(normalizeProductSelection(null), null);
  assert.equal(normalizeProductSelection({ id: "empty-product", variants: [] }), null);
});

test("selection never exposes absolute or project-relative reference paths", () => {
  const master = s70Master();
  master.variants[0].references = [
    {
      id: "gray-front",
      role: "subject",
      strength: "strict",
      path: "/Users/example/Desktop/private.png",
      sourcePath: "/Users/example/Desktop/private.png",
      dataUrl: "data:image/png;base64,PRIVATE",
      futurePrivateField: "must-not-pass-through",
    },
    {
      id: "gray-edit",
      role: "edit-source",
      strength: "guided",
      path: "product-masters/garmin-s70/assets/gray-edit.png",
      futurePrivateField: "must-not-pass-through",
    },
  ];

  assert.deepEqual(normalizeProductSelection(master)?.references, [
    { id: "gray-front", role: "subject", strength: "strict" },
    { id: "gray-edit", role: "edit-source", strength: "guided" },
  ]);
});

test("latest product request wins when an earlier request resolves more slowly", async () => {
  const slowA = deferred();
  const fastB = deferred();
  const applied = [];
  const coordinator = createLatestProductRequestCoordinator({
    apply(value) {
      applied.push(value);
    },
  });

  const requestA = coordinator.run(() => slowA.promise);
  const requestB = coordinator.run(() => fastB.promise);
  fastB.resolve({ id: "product-b" });
  assert.equal((await requestB).status, "applied");
  slowA.resolve({ id: "product-a" });

  assert.equal((await requestA).status, "stale");
  assert.deepEqual(applied, [{ id: "product-b" }]);
});

test("disposing the product request coordinator prevents pending and future applies", async () => {
  const pending = deferred();
  const applied = [];
  let futureLoadCalled = false;
  const coordinator = createLatestProductRequestCoordinator({
    apply(value) {
      applied.push(value);
    },
  });

  const request = coordinator.run(() => pending.promise);
  coordinator.dispose();
  pending.resolve({ id: "late-product" });

  assert.equal((await request).status, "disposed");
  assert.equal((await coordinator.run(() => {
    futureLoadCalled = true;
    return { id: "future-product" };
  })).status, "disposed");
  assert.equal(futureLoadCalled, false);
  assert.deepEqual(applied, []);
});

test("product generation message carries the selected identity and existing Cowart tool contract", () => {
  const master = s70Master();
  const selection = normalizeProductSelection(master, "gray");

  const message = buildProductGenerationMessage({
    productMaster: master,
    selection,
    instruction: "生成一组安静、高级的高尔夫博物馆海报。",
    batchSize: 4,
    aspectRatio: "9:16",
  });

  assert.match(message, /生成一组安静、高级的高尔夫博物馆海报/u);
  assert.match(message, /garmin-s70/u);
  assert.match(message, /Garmin Approach S70/u);
  assert.match(message, /gray/u);
  assert.match(message, /灰色/u);
  assert.match(message, /gray-front.*subject.*strict/u);
  assert.match(message, /gray-edit.*edit-source.*guided/u);
  assert.match(message, /round bezel/u);
  assert.match(message, /three right-side buttons/u);
  assert.match(message, /4 张/u);
  assert.match(message, /9:16/u);
  assert.match(message, /get_local_creative_product_master/u);
  assert.match(message, /insert_local_creative_image_batch/u);
  assert.match(message, /productMasterId\s*[：:]\s*garmin-s70/u);
  assert.match(message, /variantId\s*[：:]\s*gray/u);
});

test("product generation message rejects an empty instruction before any agent request", () => {
  const master = s70Master();

  assert.throws(
    () => buildProductGenerationMessage({
      productMaster: master,
      selection: normalizeProductSelection(master),
      instruction: "   ",
    }),
    /请输入这次想生成什么/u,
  );
});

test("product generation message clamps quantity and never passes private product fields through", () => {
  const master = s70Master();
  master.privatePath = "/Users/example/Desktop/master-private.png";
  master.variants[0].references[0].sourcePath = "/Users/example/Desktop/source-private.png";
  master.variants[0].references[0].dataUrl = "data:image/png;base64,PRIVATE";
  master.variants[0].references[0].unknownMetadata = "UNKNOWN-PASSTHROUGH";
  const selection = {
    ...normalizeProductSelection(master),
    references: [{
      id: "forged-reference",
      role: "subject",
      strength: "strict",
      path: "/Users/example/Desktop/forged-private.png",
    }],
  };

  const message = buildProductGenerationMessage({
    productMaster: master,
    selection,
    instruction: "生成高尔夫产品系列。",
    batchSize: 99,
    aspectRatio: "9:16\n/Users/example/Desktop/ratio-injection.png",
  });

  assert.match(message, /12 张/u);
  assert.match(message, /画面比例 1:1/u);
  assert.doesNotMatch(message, /\/Users\/example/u);
  assert.doesNotMatch(message, /data:image/u);
  assert.doesNotMatch(message, /UNKNOWN-PASSTHROUGH/u);
  assert.doesNotMatch(message, /forged-reference/u);
  assert.doesNotMatch(message, /product-masters\//u);
  assert.doesNotMatch(message, /\b(?:path|sourcePath|dataUrl)\b/iu);
});
