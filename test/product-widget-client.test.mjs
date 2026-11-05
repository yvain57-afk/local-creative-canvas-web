import assert from "node:assert/strict";
import test from "node:test";

function installWindow(t, value) {
  const previousWindow = globalThis.window;
  globalThis.window = value;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
}

test("the native product client uses only the app-safe scoped tools and forwards AbortSignal", async (t) => {
  const calls = [];
  const projectDir = "/tmp/cowart-product-client";
  const canvasDir = `${projectDir}/canvas`;
  const catalog = { schemaVersion: 1, storage: "project", products: [] };
  const detail = { schemaVersion: 1, product: { id: "garmin-s70" } };
  const preview = { schemaVersion: 1, productMasterId: "garmin-s70", dataUrl: "data:image/png;base64,AA==" };
  installWindow(t, {
    openai: { toolOutput: { projectDir, canvasDir } },
    cowartMcp: {
      async callServerTool(request, options) {
        calls.push({ request, options });
        const structuredContent = {
          list_local_creative_product_catalog: catalog,
          get_local_creative_product_master_for_widget: detail,
          read_local_creative_product_reference_preview: preview,
        }[request.name];
        if (!structuredContent) throw new Error(`Unexpected tool: ${request.name}`);
        return { structuredContent };
      },
    },
  });
  const client = await import(`../src/cowartClient.js?product-native=${Date.now()}`);
  const controller = new AbortController();
  const options = { signal: controller.signal };

  assert.deepEqual(await client.loadCowartProductCatalog(options), catalog);
  assert.deepEqual(await client.loadCowartProductMaster("garmin-s70", options), detail);
  assert.deepEqual(await client.readCowartProductReferencePreview({
    productMasterId: "garmin-s70",
    variantId: "gray",
    referenceId: "front",
  }, options), preview);
  assert.deepEqual(calls.map(({ request }) => request), [
    {
      name: "list_local_creative_product_catalog",
      arguments: { projectDir, canvasDir },
    },
    {
      name: "get_local_creative_product_master_for_widget",
      arguments: { projectDir, canvasDir, productMasterId: "garmin-s70" },
    },
    {
      name: "read_local_creative_product_reference_preview",
      arguments: {
        projectDir,
        canvasDir,
        productMasterId: "garmin-s70",
        variantId: "gray",
        referenceId: "front",
      },
    },
  ]);
  assert.ok(calls.every(({ options: callOptions }) => callOptions?.signal === controller.signal));
});

test("the browser product client uses the three read-only localhost routes and forwards AbortSignal", async (t) => {
  const calls = [];
  installWindow(t, {
    async fetch(url, options) {
      calls.push({ url, options });
      return {
        ok: true,
        async json() {
          return { url };
        },
      };
    },
  });
  const client = await import(`../src/cowartClient.js?product-browser=${Date.now()}`);
  const controller = new AbortController();
  const options = { signal: controller.signal };

  await client.loadCowartProductCatalog(options);
  await client.loadCowartProductMaster("garmin-s70", options);
  await client.readCowartProductReferencePreview({
    productMasterId: "garmin-s70",
    variantId: "gray",
    referenceId: "front",
  }, options);

  assert.deepEqual(calls.map(({ url }) => url), [
    "/api/product-catalog",
    "/api/product-master?productMasterId=garmin-s70",
    "/api/product-reference-preview?productMasterId=garmin-s70&variantId=gray&referenceId=front",
  ]);
  assert.ok(calls.every(({ options: fetchOptions }) => fetchOptions?.signal === controller.signal));
  assert.ok(calls.every(({ options: fetchOptions }) => fetchOptions?.method === undefined));
});
