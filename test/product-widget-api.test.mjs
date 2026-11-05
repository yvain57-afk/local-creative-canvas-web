import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=",
  "base64",
);

function crc32(bytes) {
  let checksum = 0xffffffff;
  for (const byte of bytes) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum >>> 1) ^ (0xedb88320 & -(checksum & 1));
    }
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function onePixelApng() {
  const animationControl = Buffer.alloc(8);
  animationControl.writeUInt32BE(1, 0);
  const frameControl = Buffer.alloc(26);
  frameControl.writeUInt32BE(1, 4);
  frameControl.writeUInt32BE(1, 8);
  frameControl.writeUInt16BE(1, 20);
  frameControl.writeUInt16BE(10, 22);
  return Buffer.concat([
    ONE_PIXEL_PNG.subarray(0, 33),
    pngChunk("acTL", animationControl),
    pngChunk("fcTL", frameControl),
    ONE_PIXEL_PNG.subarray(33),
  ]);
}

function pngWithText(value) {
  const textChunk = pngChunk("tEXt", Buffer.from(`comment\0${value}`, "latin1"));
  return Buffer.concat([
    ONE_PIXEL_PNG.subarray(0, ONE_PIXEL_PNG.length - 12),
    textChunk,
    ONE_PIXEL_PNG.subarray(ONE_PIXEL_PNG.length - 12),
  ]);
}

function minimalAvif() {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.write("ftyp", 4, "ascii");
  bytes.write("avif", 8, "ascii");
  bytes.writeUInt32BE(0, 12);
  bytes.write("avif", 16, "ascii");
  bytes.write("mif1", 20, "ascii");
  return bytes;
}

const PRODUCT_PREVIEW_FIXTURES = Object.freeze({
  png: ONE_PIXEL_PNG,
  apng: onePixelApng(),
  jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]),
  webp: Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
  avif: minimalAvif(),
  gif: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
});

test("the widget product catalog is a strict path-free projection", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    listProductMasterCatalog,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");

  assert.equal(typeof listProductMasterCatalog, "function");

  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      preserveFeatures: ["round bezel"],
      privateAbsolutePath: "/Users/example/private-product.json",
      variants: [{
        id: "gray",
        name: "Gray",
        privateVariantMetadata: { sourcePath: "/Users/example/private-variant.png" },
        references: [{
          id: "gray-front",
          label: "Front three-quarter",
          path: "product-masters/garmin-s70/assets/gray-front.png",
          sourcePath: "/Users/example/original.png",
          role: "subject",
          strength: "strict",
          originalFileName: "/Users/example/Desktop/S70 gray.png",
          privateReferenceMetadata: { path: "/Users/example/private-reference.png" },
        }],
      }],
    },
  );

  const result = await listProductMasterCatalog({ projectDir });

  assert.deepEqual(result, {
    schemaVersion: 1,
    storage: "project",
    products: [{
      schemaVersion: 1,
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      preserveFeatures: ["round bezel"],
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          label: "Front three-quarter",
          role: "subject",
          strength: "strict",
          originalFileName: "S70 gray.png",
          previewAvailable: true,
        }],
      }],
      createdAt: "2026-08-30T08:00:00.000Z",
      updatedAt: "2026-08-30T08:00:00.000Z",
    }],
  });
  assert.doesNotMatch(JSON.stringify(result), /(?:sourcePath|\/Users\/|[A-Za-z]:\\)/u);
  assert.doesNotMatch(JSON.stringify(result), /"path"/u);
});

test("the widget projection removes absolute paths disguised as display metadata", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-path-values-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    listProductMasterCatalog,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "/Users/private/product-name",
      defaultVariantId: "gray",
      preserveFeatures: ["round bezel", "C:\\private\\feature"],
      variants: [{
        id: "gray",
        name: "\\\\server\\private\\variant",
        references: [{
          id: "gray-front",
          label: "/Users/private/reference-label",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const result = await listProductMasterCatalog({ projectDir });

  assert.equal(result.products[0].name, "garmin-s70");
  assert.deepEqual(result.products[0].preserveFeatures, ["round bezel"]);
  assert.equal(result.products[0].variants[0].name, "gray");
  assert.equal(Object.hasOwn(result.products[0].variants[0].references[0], "label"), false);
  assert.doesNotMatch(JSON.stringify(result), /(?:\/Users\/|[A-Za-z]:\\|\\\\server\\)/u);
});

test("the widget projection rejects every relative path shape in display metadata", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-relative-path-values-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    listProductMasterCatalog,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await saveProductMaster(
    { projectDir, now: "../private/timestamps" },
    {
      id: "garmin-s70",
      name: "../private/product-name",
      defaultVariantId: "gray",
      preserveFeatures: [
        "round bezel",
        "./private-feature",
        "product-masters/private-feature",
        "nested/private-feature",
        "nested\\private-feature",
      ],
      variants: [{
        id: "gray",
        name: "product-masters/private-variant",
        references: [{
          id: "gray-front",
          label: "relative/private-label",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const result = await listProductMasterCatalog({ projectDir });
  const product = result.products[0];

  assert.equal(product.name, "garmin-s70");
  assert.deepEqual(product.preserveFeatures, ["round bezel"]);
  assert.equal(product.variants[0].name, "gray");
  assert.equal(Object.hasOwn(product.variants[0].references[0], "label"), false);
  assert.equal(product.createdAt, null);
  assert.equal(product.updatedAt, null);
  assert.doesNotMatch(
    JSON.stringify(result),
    /(?:\.\.\/|\.\/|product-masters\/|nested\/|nested\\|relative\/)/u,
  );
});

test("widget product reads preserve scope errors without disclosing either scope path", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-scope-"));
  const outsideCanvasDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-other-canvas-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(outsideCanvasDir, { recursive: true, force: true }));
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
  } = await import("../mcp/lib/project-library.mjs");

  for (const readProduct of [
    () => listProductMasterCatalog({ projectDir, canvasDir: outsideCanvasDir }),
    () => getProductMasterForWidget({ projectDir, canvasDir: outsideCanvasDir }, "garmin-s70"),
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => (
        error?.code === "COWART_SCOPE_MISMATCH" &&
        error?.httpStatus === 400 &&
        error?.message === "Product workspace scope is invalid." &&
        !error.message.includes(projectDir) &&
        !error.message.includes(outsideCanvasDir)
      ),
    );
  }
});

test("app-safe product reads preserve sanitized scope setup errors", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-scope-errors-"));
  const envKeys = ["COWART_PROJECT_DIR", "COWART_CANVAS_DIR", "COWART_ACCESS_MODE"];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    await rm(projectDir, { recursive: true, force: true });
  });
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
    readProductReferencePreview,
  } = await import("../mcp/lib/project-library.mjs");
  const selection = {
    productMasterId: "garmin-s70",
    variantId: "gray",
    referenceId: "gray-front",
  };

  for (const key of envKeys) delete process.env[key];
  for (const [readProduct, message] of [
    [() => listProductMasterCatalog(), "Product workspace scope is required."],
    [() => getProductMasterForWidget({}, "garmin-s70"), "Product workspace scope is required."],
    [() => readProductReferencePreview({}, selection), "Product reference preview scope is required."],
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => (
        error?.code === "COWART_PROJECT_SCOPE_REQUIRED" &&
        error?.httpStatus === 428 &&
        error?.retryable === false &&
        error?.message === message
      ),
    );
  }

  const privateAccessMode = "/Users/private-owner/access-mode";
  process.env.COWART_ACCESS_MODE = privateAccessMode;
  for (const [readProduct, message] of [
    [() => listProductMasterCatalog({ projectDir }), "Product workspace access mode is invalid."],
    [
      () => getProductMasterForWidget({ projectDir }, "garmin-s70"),
      "Product workspace access mode is invalid.",
    ],
    [
      () => readProductReferencePreview({ projectDir }, selection),
      "Product reference preview access mode is invalid.",
    ],
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => (
        error?.code === "COWART_INVALID_ACCESS_MODE" &&
        error?.httpStatus === 400 &&
        error?.retryable === false &&
        error?.message === message &&
        !error.message.includes(privateAccessMode)
      ),
    );
  }
});

test("app-safe product reads sanitize symlink-loop filesystem errors", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-eloop-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const canvasDir = join(projectDir, "canvas");
  const productMastersDir = join(canvasDir, "product-masters");
  const productPath = join(productMastersDir, "garmin-s70.json");
  await mkdir(productMastersDir, { recursive: true });
  await symlink("project.json", join(canvasDir, "project.json"));
  await symlink("garmin-s70.json", productPath);
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
    readProductReferencePreview,
  } = await import("../mcp/lib/project-library.mjs");

  for (const readProduct of [
    () => listProductMasterCatalog({ projectDir }),
    () => getProductMasterForWidget({ projectDir }, "garmin-s70"),
    () => readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => {
        const exposedError = `${error?.message || ""}\n${JSON.stringify(error)}`;
        return (
          error?.code === "COWART_PRODUCT_READ_FAILED" &&
          error?.httpStatus === 500 &&
          error?.retryable === false &&
          error?.message === "Product data is unavailable." &&
          !exposedError.includes(projectDir) &&
          !exposedError.includes(canvasDir) &&
          !exposedError.includes(productPath)
        );
      },
    );
  }
});

test("the app-safe catalog enumerates authoritative masters without reading project.json", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-authoritative-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    listProductMasterCatalog,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  const projectPath = join(projectDir, "canvas", "project.json");
  await rm(projectPath);
  await symlink("project.json", projectPath);

  const result = await listProductMasterCatalog({ projectDir });

  assert.equal(result.storage, "project");
  assert.deepEqual(result.products.map(({ id }) => id), ["garmin-s70"]);
});

test("app-safe product reads sanitize permission-denied filesystem errors", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-eacces-"));
  const projectPath = join(projectDir, "canvas", "project.json");
  const productPath = join(projectDir, "canvas", "product-masters", "garmin-s70.json");
  t.after(async () => {
    await chmod(projectPath, 0o600).catch(() => {});
    await chmod(productPath, 0o600).catch(() => {});
    await rm(projectDir, { recursive: true, force: true });
  });
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  await chmod(projectPath, 0o000);
  await chmod(productPath, 0o000);

  for (const readProduct of [
    () => listProductMasterCatalog({ projectDir }),
    () => getProductMasterForWidget({ projectDir }, "garmin-s70"),
    () => readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => {
        const exposedError = `${error?.message || ""}\n${JSON.stringify(error)}`;
        return (
          error?.code === "COWART_PRODUCT_READ_FAILED" &&
          error?.httpStatus === 500 &&
          error?.message === "Product data is unavailable." &&
          !exposedError.includes(projectDir) &&
          !exposedError.includes(projectPath) &&
          !exposedError.includes(productPath)
        );
      },
    );
  }
});

test("the product preview sanitizes a permission-denied asset read", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-asset-eacces-"));
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const assetPath = join(projectDir, "canvas", relativePath);
  t.after(async () => {
    await chmod(assetPath, 0o600).catch(() => {});
    await rm(projectDir, { recursive: true, force: true });
  });
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await mkdir(join(projectDir, "canvas", "product-masters", "garmin-s70", "assets"), {
    recursive: true,
  });
  await writeFile(assetPath, Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=",
    "base64",
  ));
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  await chmod(assetPath, 0o000);

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.httpStatus === 500 &&
      error?.message === "Product data is unavailable." &&
      !error.message.includes(projectDir) &&
      !error.message.includes(assetPath)
    ),
  );
});

test("app-safe product reads reject a symlinked product-masters trust root", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-masters-link-"));
  const outsideMastersDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-outside-masters-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(outsideMastersDir, { recursive: true, force: true }));
  const canvasDir = join(projectDir, "canvas");
  const productPath = join(outsideMastersDir, "garmin-s70.json");
  const assetPath = join(outsideMastersDir, "garmin-s70", "assets", "front.png");
  const timestamp = "2026-08-30T08:00:00.000Z";
  const product = {
    schemaVersion: 1,
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    preserveFeatures: [],
    variants: [{
      id: "gray",
      name: "Gray",
      references: [{
        id: "gray-front",
        path: "product-masters/garmin-s70/assets/front.png",
        role: "subject",
        strength: "strict",
      }],
    }],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await mkdir(join(outsideMastersDir, "garmin-s70", "assets"), { recursive: true });
  await mkdir(canvasDir, { recursive: true });
  await writeFile(assetPath, "image-bytes");
  await writeFile(productPath, `${JSON.stringify(product, null, 2)}\n`, "utf8");
  await writeFile(join(canvasDir, "project.json"), `${JSON.stringify({
    schemaVersion: 1,
    productMasters: [{
      id: product.id,
      name: product.name,
      defaultVariantId: product.defaultVariantId,
      variantCount: 1,
      updatedAt: timestamp,
    }],
  }, null, 2)}\n`, "utf8");
  await symlink(outsideMastersDir, join(canvasDir, "product-masters"));
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
    readProductReferencePreview,
  } = await import("../mcp/lib/project-library.mjs");

  for (const readProduct of [
    () => listProductMasterCatalog({ projectDir }),
    () => getProductMasterForWidget({ projectDir }, "garmin-s70"),
    () => readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => {
        const exposedError = `${error?.message || ""}\n${JSON.stringify(error)}`;
        return (
          error?.code === "COWART_PRODUCT_READ_FAILED" &&
          error?.message === "Product data is unavailable." &&
          !exposedError.includes(projectDir) &&
          !exposedError.includes(outsideMastersDir) &&
          !exposedError.includes(productPath) &&
          !exposedError.includes(assetPath)
        );
      },
    );
  }
});

test("app-safe product reads reject a product master JSON symlink that escapes the trust root", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-master-link-"));
  const outsideDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-master-outside-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(outsideDir, { recursive: true, force: true }));
  const {
    getProductMasterForWidget,
    listProductMasterCatalog,
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const masterPath = join(projectDir, "canvas", "product-masters", "garmin-s70.json");
  const outsidePath = join(outsideDir, "private-master.json");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  await rename(masterPath, outsidePath);
  await symlink(outsidePath, masterPath);

  for (const readProduct of [
    () => listProductMasterCatalog({ projectDir }),
    () => getProductMasterForWidget({ projectDir }, "garmin-s70"),
    () => readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
  ]) {
    await assert.rejects(
      readProduct(),
      (error) => (
        error?.code === "COWART_PRODUCT_READ_FAILED" &&
        error?.message === "Product data is unavailable." &&
        !error.message.includes(projectDir) &&
        !error.message.includes(outsideDir)
      ),
    );
  }
});

test("app-safe product detail rejects a product-masters parent swap after opening the master", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-parent-swap-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    createProductWidgetReader,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const productMastersDir = join(projectDir, "canvas", "product-masters");
  const displacedDir = join(projectDir, "canvas", "product-masters-displaced");
  const masterPath = join(productMastersDir, "garmin-s70.json");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  const originalMaster = await readFile(masterPath);
  let swapped = false;

  const reader = createProductWidgetReader({
    checkpoint: async (name) => {
      if (name !== "master:after-open" || swapped) return;
      swapped = true;
      await rename(productMastersDir, displacedDir);
      await mkdir(productMastersDir);
      await writeFile(masterPath, originalMaster);
    },
  });

  await assert.rejects(
    reader.getProductMasterForWidget({ projectDir }, "garmin-s70"),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable." &&
      !error.message.includes(projectDir)
    ),
  );
});

test("app-safe product catalog rejects replacement of product-masters after enumeration", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-widget-catalog-swap-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    createProductWidgetReader,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const productMastersDir = join(projectDir, "canvas", "product-masters");
  const displacedDir = join(projectDir, "canvas", "product-masters-displaced");
  let swapped = false;

  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const reader = createProductWidgetReader({
    checkpoint: async (name) => {
      if (name !== "catalog:after-enumerate" || swapped) return;
      swapped = true;
      await rename(productMastersDir, displacedDir);
      await mkdir(productMastersDir);
    },
  });

  await assert.rejects(
    reader.listProductMasterCatalog({ projectDir }),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable." &&
      !error.message.includes(projectDir)
    ),
  );
});

test("the product preview cache key never projects a path-like timestamp", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-timestamp-path-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const assetPath = join(projectDir, "canvas", relativePath);
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await mkdir(join(projectDir, "canvas", "product-masters", "garmin-s70", "assets"), {
    recursive: true,
  });
  const secondRelativePath = "product-masters/garmin-s70/assets/side.png";
  await writeFile(assetPath, PRODUCT_PREVIEW_FIXTURES.png);
  await writeFile(join(projectDir, "canvas", secondRelativePath), PRODUCT_PREVIEW_FIXTURES.png);
  await saveProductMaster(
    { projectDir, now: "../private/timestamps" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }, {
          id: "gray-side",
          path: secondRelativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const firstResult = await readProductReferencePreview(
    { projectDir },
    { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
  );
  const differentSelectionResult = await readProductReferencePreview(
    { projectDir },
    { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-side" },
  );
  await writeFile(assetPath, pngWithText("different bytes"));
  const differentBytesResult = await readProductReferencePreview(
    { projectDir },
    { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
  );

  for (const result of [firstResult, differentSelectionResult, differentBytesResult]) {
    assert.match(result.cacheKey, /^sha256:[a-f0-9]{64}$/u);
    assert.doesNotMatch(result.cacheKey, /(?:garmin|gray|front|side|timestamp)/iu);
    assert.doesNotMatch(JSON.stringify(result), /(?:\.\.\/|private\/timestamps)/u);
  }
  assert.notEqual(firstResult.cacheKey, differentSelectionResult.cacheKey);
  assert.notEqual(firstResult.cacheKey, differentBytesResult.cacheKey);
});

test("a product preview rejects replacement of its path after the descriptor is open", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-open-swap-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    createProductWidgetReader,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const assetPath = join(projectDir, "canvas", relativePath);
  const displacedPath = `${assetPath}.displaced`;
  await mkdir(dirname(assetPath), { recursive: true });
  await writeFile(assetPath, PRODUCT_PREVIEW_FIXTURES.png);
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  let swapped = false;
  const reader = createProductWidgetReader({
    checkpoint: async (name) => {
      if (name !== "preview:after-open" || swapped) return;
      swapped = true;
      await rename(assetPath, displacedPath);
      await writeFile(assetPath, PRODUCT_PREVIEW_FIXTURES.png);
    },
  });

  await assert.rejects(
    reader.readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable." &&
      !error.message.includes(projectDir)
    ),
  );
});

test("a product preview bounded descriptor read rejects growth beyond 25 MB", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-growth-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    createProductWidgetReader,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const assetPath = join(projectDir, "canvas", relativePath);
  await mkdir(dirname(assetPath), { recursive: true });
  await writeFile(assetPath, PRODUCT_PREVIEW_FIXTURES.png);
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );
  let grew = false;
  const reader = createProductWidgetReader({
    checkpoint: async (name) => {
      if (name !== "preview:after-stat" || grew) return;
      grew = true;
      await truncate(assetPath, 25 * 1024 * 1024 + 1);
    },
  });

  await assert.rejects(
    reader.readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => error?.message === "Product reference preview is too large.",
  );
});

test("a product preview is resolved from product, variant, and reference ids", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  assert.equal(typeof readProductReferencePreview, "function");

  const relativePath = "product-masters/garmin-s70/assets/gray-front.png";
  const absolutePath = join(projectDir, "canvas", relativePath);
  const imageBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWMAgv8AAQQBAP8H9UQAAAAASUVORK5CYII=",
    "base64",
  );
  await mkdir(join(projectDir, "canvas", "product-masters", "garmin-s70", "assets"), { recursive: true });
  await writeFile(absolutePath, imageBytes);
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const result = await readProductReferencePreview(
    { projectDir },
    {
      productMasterId: "garmin-s70",
      variantId: "gray",
      referenceId: "gray-front",
    },
  );

  assert.deepEqual({ ...result, cacheKey: "<opaque>" }, {
    schemaVersion: 1,
    productMasterId: "garmin-s70",
    variantId: "gray",
    referenceId: "gray-front",
    mimeType: "image/png",
    fileSize: imageBytes.length,
    dataUrl: `data:image/png;base64,${imageBytes.toString("base64")}`,
    cacheKey: "<opaque>",
  });
  assert.match(result.cacheKey, /^sha256:[a-f0-9]{64}$/u);
  assert.doesNotMatch(JSON.stringify(result), /(?:path|\/Users\/|[A-Za-z]:\\)/u);
});

test("product previews detect all six allowed raster formats from their bytes", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-formats-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const assetsDir = join(projectDir, "canvas", "product-masters", "format-product", "assets");
  const expectedMimeTypes = {
    png: "image/png",
    apng: "image/apng",
    jpg: "image/jpeg",
    webp: "image/webp",
    avif: "image/avif",
    gif: "image/gif",
  };
  await mkdir(assetsDir, { recursive: true });
  for (const [extension, bytes] of Object.entries(PRODUCT_PREVIEW_FIXTURES)) {
    await writeFile(join(assetsDir, `preview.${extension}`), bytes);
  }
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "format-product",
      name: "Format Product",
      defaultVariantId: "default",
      variants: [{
        id: "default",
        name: "Default",
        references: Object.keys(PRODUCT_PREVIEW_FIXTURES).map((extension) => ({
          id: `preview-${extension}`,
          path: `product-masters/format-product/assets/preview.${extension}`,
          role: "subject",
          strength: "strict",
        })),
      }],
    },
  );

  for (const [extension, bytes] of Object.entries(PRODUCT_PREVIEW_FIXTURES)) {
    const result = await readProductReferencePreview(
      { projectDir },
      {
        productMasterId: "format-product",
        variantId: "default",
        referenceId: `preview-${extension}`,
      },
    );
    assert.equal(result.mimeType, expectedMimeTypes[extension]);
    assert.equal(result.fileSize, bytes.length);
    assert.equal(result.dataUrl, `data:${expectedMimeTypes[extension]};base64,${bytes.toString("base64")}`);
    assert.match(result.cacheKey, /^sha256:[a-f0-9]{64}$/u);
  }
});

test("product previews reject PNG, APNG, and other cross-format extension mismatches", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-mismatch-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const assetsDir = join(projectDir, "canvas", "product-masters", "format-product", "assets");
  const mismatches = [{
    id: "png-as-apng",
    fileName: "ordinary.apng",
    bytes: PRODUCT_PREVIEW_FIXTURES.png,
  }, {
    id: "apng-as-png",
    fileName: "animated.png",
    bytes: PRODUCT_PREVIEW_FIXTURES.apng,
  }, {
    id: "jpeg-as-gif",
    fileName: "photo.gif",
    bytes: PRODUCT_PREVIEW_FIXTURES.jpg,
  }];
  await mkdir(assetsDir, { recursive: true });
  for (const mismatch of mismatches) {
    await writeFile(join(assetsDir, mismatch.fileName), mismatch.bytes);
  }
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "format-product",
      name: "Format Product",
      defaultVariantId: "default",
      variants: [{
        id: "default",
        name: "Default",
        references: mismatches.map(({ id, fileName }) => ({
          id,
          path: `product-masters/format-product/assets/${fileName}`,
          role: "subject",
          strength: "strict",
        })),
      }],
    },
  );

  for (const mismatch of mismatches) {
    await assert.rejects(
      readProductReferencePreview(
        { projectDir },
        {
          productMasterId: "format-product",
          variantId: "default",
          referenceId: mismatch.id,
        },
      ),
      (error) => error?.message === "Product reference preview format is not supported.",
    );
  }
});

test("product preview failures never disclose the resolved local file path", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-error-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/missing.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.httpStatus === 500 &&
      error?.message === "Product data is unavailable." &&
      !error.message.includes(projectDir)
    ),
  );
});

test("a product preview preserves a scope error code without disclosing either scope path", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-scope-"));
  const outsideCanvasDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-other-canvas-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(outsideCanvasDir, { recursive: true, force: true }));
  const { readProductReferencePreview } = await import("../mcp/lib/project-library.mjs");

  await assert.rejects(
    readProductReferencePreview(
      { projectDir, canvasDir: outsideCanvasDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_SCOPE_MISMATCH" &&
      error?.httpStatus === 400 &&
      error?.message === "Product reference preview scope is invalid." &&
      !error.message.includes(projectDir) &&
      !error.message.includes(outsideCanvasDir)
    ),
  );
});

test("a product preview rejects a reference file symlink that escapes the product assets directory", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-link-"));
  const outsideDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-outside-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(outsideDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const assetsDir = join(projectDir, "canvas", "product-masters", "garmin-s70", "assets");
  const outsidePath = join(outsideDir, "private.png");
  await mkdir(assetsDir, { recursive: true });
  await writeFile(outsidePath, "private-image-bytes");
  await symlink(outsidePath, join(assetsDir, "linked.png"));
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/linked.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable."
    ),
  );
});

test("a product preview rejects an assets-directory symlink that escapes the product directory", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-dir-link-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const productDir = join(projectDir, "canvas", "product-masters", "garmin-s70");
  const sharedDir = join(projectDir, "canvas", "shared-private-assets");
  await mkdir(productDir, { recursive: true });
  await mkdir(sharedDir, { recursive: true });
  await writeFile(join(sharedDir, "linked.png"), "private-image-bytes");
  await symlink(sharedDir, join(productDir, "assets"));
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/linked.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable."
    ),
  );
});

test("a product preview rejects a product-directory symlink that changes the trusted product root", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-product-link-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const productMastersDir = join(projectDir, "canvas", "product-masters");
  const sharedProductDir = join(projectDir, "canvas", "shared-product");
  await mkdir(productMastersDir, { recursive: true });
  await mkdir(join(sharedProductDir, "assets"), { recursive: true });
  await writeFile(join(sharedProductDir, "assets", "front.png"), "private-image-bytes");
  await symlink(sharedProductDir, join(productMastersDir, "garmin-s70"));
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => (
      error?.code === "COWART_PRODUCT_READ_FAILED" &&
      error?.message === "Product data is unavailable."
    ),
  );
});

test("a product preview rejects SVG even when it is a saved product reference", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-svg-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.svg";
  const assetsDir = join(projectDir, "canvas", "product-masters", "garmin-s70", "assets");
  await mkdir(assetsDir, { recursive: true });
  await writeFile(join(projectDir, "canvas", relativePath), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => error?.message === "Product reference preview format is not supported.",
  );
});

test("a product preview rejects SVG content disguised with a PNG extension", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-fake-png-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const assetsDir = join(projectDir, "canvas", "product-masters", "garmin-s70", "assets");
  await mkdir(assetsDir, { recursive: true });
  await writeFile(
    join(projectDir, "canvas", relativePath),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => error?.message === "Product reference preview format is not supported.",
  );
});

test("a product preview rejects files larger than 25 MB before reading them", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-large-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const absolutePath = join(projectDir, "canvas", relativePath);
  await mkdir(join(projectDir, "canvas", "product-masters", "garmin-s70", "assets"), { recursive: true });
  await writeFile(absolutePath, Buffer.from([0]));
  await truncate(absolutePath, 25 * 1024 * 1024 + 1);
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  await assert.rejects(
    readProductReferencePreview(
      { projectDir },
      { productMasterId: "garmin-s70", variantId: "gray", referenceId: "gray-front" },
    ),
    (error) => error?.message === "Product reference preview is too large.",
  );
});

test("a product preview rejects an unknown product, variant, or reference id", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "cowart-product-preview-ids-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const {
    readProductReferencePreview,
    saveProductMaster,
  } = await import("../mcp/lib/project-library.mjs");
  const relativePath = "product-masters/garmin-s70/assets/front.png";
  const absolutePath = join(projectDir, "canvas", relativePath);
  await mkdir(join(projectDir, "canvas", "product-masters", "garmin-s70", "assets"), { recursive: true });
  await writeFile(absolutePath, "image-bytes");
  await saveProductMaster(
    { projectDir, now: "2026-08-30T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "Gray",
        references: [{
          id: "gray-front",
          path: relativePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const cases = [
    {
      selection: { productMasterId: "missing-product", variantId: "gray", referenceId: "gray-front" },
      message: "product master not found: missing-product",
    },
    {
      selection: { productMasterId: "garmin-s70", variantId: "bronze", referenceId: "gray-front" },
      message: "product variant not found: bronze",
    },
    {
      selection: { productMasterId: "garmin-s70", variantId: "gray", referenceId: "back" },
      message: "product reference not found: back",
    },
  ];
  for (const { selection, message } of cases) {
    await assert.rejects(
      readProductReferencePreview({ projectDir }, selection),
      (error) => error?.message === message && !error.message.includes(projectDir),
    );
  }
});
