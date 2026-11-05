import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  catalogProducts,
  clearedProductPreviewState,
  createProductRequestChannel,
  pickProductPreviewReference,
  preserveExplicitProductSelection,
  productContextForCatalogStatus,
} from "../src/products/productShelfState.js";

const shelfPath = new URL("../src/products/ProductShelf.jsx", import.meta.url);
const shelfCssPath = new URL("../src/products/productShelf.css", import.meta.url);
const shellPath = new URL("../src/shell/CanvasShell.jsx", import.meta.url);

function product() {
  return {
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    variants: [{
      id: "gray",
      name: "灰色",
      references: [
        {
          id: "style-board",
          role: "style",
          strength: "guided",
          previewAvailable: true,
          path: "/private/style.png",
        },
        {
          id: "gray-front",
          role: "subject",
          strength: "strict",
          previewAvailable: true,
          dataUrl: "data:image/png;base64,PRIVATE",
        },
      ],
    }],
  };
}

test("catalog helpers accept only the safe response shape", () => {
  const products = [product()];

  assert.equal(catalogProducts({ schemaVersion: 1, products }), products);
  assert.deepEqual(catalogProducts({ products: "not-an-array" }), []);
  assert.deepEqual(catalogProducts(null), []);
});

test("preview selection prefers an identity reference and returns identifiers only", () => {
  assert.deepEqual(pickProductPreviewReference(product(), "gray"), {
    productMasterId: "garmin-s70",
    variantId: "gray",
    referenceId: "gray-front",
  });

  const noPreview = product();
  noPreview.variants[0].references.forEach((reference) => {
    reference.previewAvailable = false;
  });
  assert.equal(pickProductPreviewReference(noPreview, "gray"), null);
});

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

test("request channels abort the previous request and reject a slow stale result", async () => {
  const channel = createProductRequestChannel();
  const slow = deferred();
  const fast = deferred();
  const applied = [];
  const requestA = channel.start();
  const workA = slow.promise.then((value) => {
    if (requestA.isCurrent()) applied.push(value);
  });
  const requestB = channel.start();
  const workB = fast.promise.then((value) => {
    if (requestB.isCurrent()) applied.push(value);
  });

  assert.equal(requestA.signal.aborted, true);
  fast.resolve("fast-b");
  slow.resolve("slow-a");
  await Promise.all([workA, workB]);

  assert.deepEqual(applied, ["fast-b"]);
  assert.equal(requestA.isCurrent(), false);
  assert.equal(requestB.isCurrent(), true);
});

test("request channel invalidate and dispose abort work without allowing a restart", () => {
  const channel = createProductRequestChannel();
  const closingPreview = channel.start();
  channel.invalidate();

  assert.equal(closingPreview.signal.aborted, true);
  assert.equal(closingPreview.isCurrent(), false);

  const reopenedPreview = channel.start();
  assert.equal(reopenedPreview.signal.aborted, false);
  channel.dispose();
  assert.equal(reopenedPreview.signal.aborted, true);
  assert.equal(channel.start(), null);
});

test("catalog refresh never auto-selects and failure cannot retain a sendable context", () => {
  const products = [product()];
  const context = { selection: { productMasterId: "garmin-s70" } };

  assert.equal(preserveExplicitProductSelection(products, ""), "");
  assert.equal(preserveExplicitProductSelection(products, "garmin-s70"), "garmin-s70");
  assert.equal(preserveExplicitProductSelection([], "garmin-s70"), "");
  assert.equal(productContextForCatalogStatus("loading", context), null);
  assert.equal(productContextForCatalogStatus("error", context), null);
  assert.equal(productContextForCatalogStatus("ready", context), context);
});

test("closing a preview clears decoded data while its channel makes one reopen request current", () => {
  const channel = createProductRequestChannel();
  const openRequest = channel.start();
  const decodedPreview = { status: "ready", dataUrl: "data:image/png;base64,PRIVATE" };
  channel.invalidate();
  const closedState = clearedProductPreviewState(decodedPreview);

  assert.deepEqual(closedState, { status: "idle", error: "" });
  assert.equal(openRequest.signal.aborted, true);
  const reopenedRequest = channel.start();
  assert.equal(reopenedRequest.isCurrent(), true);
  assert.equal(channel.start().isCurrent(), true);
  assert.equal(reopenedRequest.isCurrent(), false);
});

test("the product shelf uses only app-safe clients and keeps stale requests from applying", async () => {
  const source = await readFile(shelfPath, "utf8");

  assert.match(source, /loadCowartProductCatalog/);
  assert.match(source, /loadCowartProductMaster/);
  assert.match(source, /readCowartProductReferencePreview/);
  assert.match(source, /createProductRequestChannel/);
  assert.match(source, /\.isCurrent\(\)/);
  assert.match(source, /active && catalogState\.status === ['"]idle['"]/);
  assert.match(source, /aria-label=['"]刷新产品目录['"]/);
  assert.match(source, /setCatalogRevision\(\(revision\) => revision \+ 1\)/);
  assert.match(source, /aria-live=['"]polite['"]/);
  assert.match(source, /aria-pressed=/);
  assert.match(source, /data-product-master-id=/);
  assert.match(source, /data-variant-id=/);
  assert.match(source, /data-reference-id=/);
  assert.match(source, /aria-label=['"]不使用产品['"]/);
  assert.doesNotMatch(source, /role=['"](?:listbox|option)['"]/);
  assert.doesNotMatch(source, /(?:sourcePath|\.path\b|\/api\/product|callServerTool)/);
});

test("the shell keeps the shelf mounted, shows selected identity, and builds product sends", async () => {
  const source = await readFile(shellPath, "utf8");

  assert.match(source, /import ProductShelf from ['"]\.\.\/products\/ProductShelf\.jsx['"]/);
  assert.match(source, /buildExternalPromptRequest/);
  assert.match(source, /\[productContext,setProductContext\] = useState\(null\)/);
  assert.match(source, /hidden=\{active!==['"]products['"]\}/);
  assert.match(source, /<ProductShelf[\s\S]*?active=\{active===['"]products['"]\}/);
  assert.doesNotMatch(source, /batchSize:\s*4|aspectRatio:\s*['"]9:16['"]/);
  assert.match(source, /referenceMode:['"]product['"],productContext/);
  assert.match(source, /productContext\.selection\.productName/);
  assert.match(source, /productContext\.selection\.variantName/);
});

test("the product shelf skin preserves quiet-editorial constraints and touch targets", async () => {
  const css = await readFile(shelfCssPath, "utf8");

  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /var\(--cowart-shell-image-outline\)/);
  assert.match(css, /\.cowart-product-variants button\s*\{[\s\S]*?max-width:\s*100%[\s\S]*?overflow-wrap:\s*anywhere[\s\S]*?white-space:\s*normal/u);
  assert.match(css, /\.cowart-product-preserve li\s*\{[\s\S]*?max-width:\s*100%[\s\S]*?overflow-wrap:\s*anywhere[\s\S]*?font-size:\s*12px[\s\S]*?white-space:\s*normal/u);
  assert.doesNotMatch(css, /(?:linear|radial|conic)-gradient|backdrop-filter|transition:\s*all/i);
});
