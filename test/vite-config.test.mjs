import assert from "node:assert/strict";
import test from "node:test";

test("Vite skips prebundling tldraw URL assets in development", async () => {
  const config = (await import("../vite.config.js")).default;

  assert.ok(
    config.optimizeDeps?.exclude?.includes("@tldraw/assets"),
    "@tldraw/assets must use Vite's normal module pipeline for JSON ?url imports",
  );
});

test("the local canvas server keeps product reads without visual library routes", async () => {
  const config = (await import("../vite.config.js")).default;
  const storagePlugin = config.plugins.find((plugin) => plugin.name === "cowart-canvas-storage");
  const routes = [];

  storagePlugin.configureServer({
    middlewares: {
      use(route) {
        if (typeof route === "string") routes.push(route);
      },
    },
  });

  assert.ok(!routes.includes("/api/visual-styles"));
  assert.ok(!routes.includes("/api/visual-style-preview"));
  assert.ok(routes.includes("/api/product-catalog"));
  assert.ok(routes.includes("/api/product-master"));
  assert.ok(routes.includes("/api/product-reference-preview"));
});
