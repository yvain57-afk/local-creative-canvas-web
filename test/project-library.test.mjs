import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

async function retryCowartBusy(operation) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (error?.code !== "COWART_WRITE_BUSY" || attempt === 29) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error("unreachable");
}

test("a new project returns an empty versioned product library", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));

  const module = await import("../mcp/lib/project-library.mjs").catch(() => null);
  assert.ok(module?.readProjectLibrary, "readProjectLibrary must be implemented");

  const result = await module.readProjectLibrary({ projectDir });

  assert.equal(result.library.schemaVersion, 1);
  assert.deepEqual(result.library.productMasters, []);
  assert.equal(result.storage, "empty");
  assert.equal(result.path, join(resolve(projectDir), "canvas", "project.json"));
});

test("a product master preserves multiple variants and reference roles", async () => {
  const { validateProductMaster } = await import("../mcp/lib/project-library.mjs");
  assert.equal(typeof validateProductMaster, "function");

  const product = validateProductMaster({
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    preserveFeatures: ["round bezel", "three right-side buttons"],
    variants: [
      {
        id: "gray",
        name: "灰色",
        references: [
          {
            id: "gray-front",
            path: "product-masters/garmin-s70/assets/S70-gray.png",
            role: "subject",
            strength: "strict",
          },
        ],
      },
      {
        id: "bronze",
        name: "古铜色",
        references: [
          {
            id: "bronze-front",
            path: "product-masters/garmin-s70/assets/S70-bronze.jpg",
            role: "subject",
            strength: "strict",
          },
        ],
      },
    ],
  });

  assert.equal(product.defaultVariantId, "gray");
  assert.deepEqual(product.variants.map((variant) => variant.id), ["gray", "bronze"]);
  assert.deepEqual(
    product.variants.map((variant) => variant.references[0].role),
    ["subject", "subject"],
  );
  assert.deepEqual(
    product.variants.map((variant) => variant.references[0].strength),
    ["strict", "strict"],
  );
});

test("a malformed product master is rejected before it reaches disk", async () => {
  const { validateProductMaster } = await import("../mcp/lib/project-library.mjs");
  const validReference = {
    id: "front",
    path: "product-masters/garmin-s70/assets/front.png",
    role: "subject",
    strength: "strict",
  };
  const validProduct = {
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    variants: [{ id: "gray", name: "灰色", references: [validReference] }],
  };

  assert.throws(
    () => validateProductMaster({ ...validProduct, id: "Garmin S70" }),
    /lowercase letters, numbers, and hyphens/,
  );
  assert.throws(
    () => validateProductMaster({ ...validProduct, variants: [{ id: "gray", name: "灰色", references: [] }] }),
    /at least one reference/,
  );
  assert.throws(
    () => validateProductMaster({
      ...validProduct,
      variants: [{ id: "gray", name: "灰色", references: [validReference, validReference] }],
    }),
    /reference ids must be unique/,
  );
  assert.throws(
    () => validateProductMaster({ ...validProduct, schemaVersion: 99 }),
    /product master schema version 99 is newer than supported version 1/,
  );
  assert.throws(
    () => validateProductMaster({ ...validProduct, preserveFeatures: "round bezel" }),
    /preserveFeatures must be an array/,
  );
  assert.throws(
    () => validateProductMaster({ ...validProduct, createdAt: { bad: true } }),
    /product master createdAt must be a non-empty string/,
  );
  for (const unsafePath of ["/Users/example/Desktop/product.png", "../../secret.png"]) {
    assert.throws(
      () => validateProductMaster({
        ...validProduct,
        variants: [
          {
            id: "gray",
            name: "灰色",
            references: [{ ...validReference, path: unsafePath }],
          },
        ],
      }),
      /must stay inside product-masters\/garmin-s70\/assets/,
    );
  }
});

test("a project created by a newer schema is rejected explicitly", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const canvasDir = join(realpathSync.native(projectDir), "canvas");
  await mkdir(canvasDir, { recursive: true });
  await writeFile(
    join(canvasDir, "project.json"),
    JSON.stringify({ schemaVersion: 99, productMasters: [] }),
  );
  const { readProjectLibrary } = await import("../mcp/lib/project-library.mjs");

  await assert.rejects(
    readProjectLibrary({ projectDir }),
    /schema version 99 is newer than supported version 1/,
  );
});

test("duplicate or incomplete product index entries are rejected", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const canvasDir = join(projectDir, "canvas");
  await mkdir(canvasDir, { recursive: true });
  const entry = {
    id: "garmin-s70",
    name: "Garmin Approach S70",
    defaultVariantId: "gray",
    variantCount: 2,
    updatedAt: "2026-08-20T08:00:00.000Z",
  };
  await writeFile(
    join(canvasDir, "project.json"),
    JSON.stringify({ schemaVersion: 1, productMasters: [entry, entry] }),
  );
  const { readProjectLibrary } = await import("../mcp/lib/project-library.mjs");

  await assert.rejects(
    readProjectLibrary({ projectDir }),
    /product master index ids must be unique/,
  );

  await writeFile(
    join(canvasDir, "project.json"),
    JSON.stringify({
      schemaVersion: 1,
      productMasters: [{ id: "garmin-s70", name: "Garmin Approach S70" }],
    }),
  );
  await assert.rejects(
    readProjectLibrary({ projectDir }),
    /variantCount must be a positive integer/,
  );
});

test("saving a product master atomically writes its detail file and project index", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { saveProductMaster } = await import("../mcp/lib/project-library.mjs");
  assert.equal(typeof saveProductMaster, "function");
  const now = "2026-08-20T08:00:00.000Z";

  const result = await saveProductMaster(
    { projectDir, now },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "gray-front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    },
  );

  const canvasDir = join(resolve(projectDir), "canvas");
  const masterPath = join(canvasDir, "product-masters", "garmin-s70.json");
  const savedMaster = JSON.parse(await readFile(masterPath, "utf8"));
  const savedLibrary = JSON.parse(await readFile(join(canvasDir, "project.json"), "utf8"));
  assert.equal(result.masterPath, masterPath);
  assert.equal(savedMaster.updatedAt, now);
  assert.deepEqual(savedLibrary.productMasters, [
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variantCount: 1,
      updatedAt: now,
    },
  ]);
  assert.deepEqual(
    (await readdir(canvasDir, { recursive: true })).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("concurrent product saves keep every entry in the project index", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { readProjectLibrary, saveProductMaster } = await import("../mcp/lib/project-library.mjs");

  await Promise.all(
    Array.from({ length: 20 }, (_, index) => {
      const id = `product-${String(index + 1).padStart(2, "0")}`;
      return retryCowartBusy(() => saveProductMaster(
        { projectDir, now: `2026-08-20T08:00:${String(index).padStart(2, "0")}.000Z` },
        {
          id,
          name: `Product ${index + 1}`,
          defaultVariantId: "default",
          variants: [
            {
              id: "default",
              name: "Default",
              references: [
                {
                  id: "front",
                  path: `product-masters/${id}/assets/front.png`,
                  role: "subject",
                  strength: "strict",
                },
              ],
            },
          ],
        },
      ));
    }),
  );

  const { library } = await readProjectLibrary({ projectDir });
  assert.equal(library.productMasters.length, 20);
  assert.deepEqual(
    new Set(library.productMasters.map((product) => product.id)),
    new Set(Array.from({ length: 20 }, (_, index) => `product-${String(index + 1).padStart(2, "0")}`)),
  );
});

test("separate processes recover one stale lock and keep every save", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const lockPath = join(projectDir, "canvas", ".cowart-canvas.lock");
  await mkdir(lockPath, { recursive: true });
  const staleTime = new Date(Date.now() - 60_000);
  await utimes(lockPath, staleTime, staleTime);
  const workerPath = fileURLToPath(
    new URL("./fixtures/save-product-worker.mjs", import.meta.url),
  );

  for (const index of Array.from({ length: 20 }, (_, value) => value)) {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [workerPath, projectDir, String(index + 1)]);
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr || `worker exited with code ${code}`));
      });
    });
  }

  const { library } = await (await import("../mcp/lib/project-library.mjs"))
    .readProjectLibrary({ projectDir });
  assert.equal(library.productMasters.length, 20);
});

test("reading the library recovers an index entry from an already-written master detail", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const canvasDir = join(projectDir, "canvas");
  const mastersDir = join(canvasDir, "product-masters");
  await mkdir(mastersDir, { recursive: true });
  await writeFile(
    join(mastersDir, "garmin-s70.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      createdAt: "2026-08-20T08:00:00.000Z",
      updatedAt: "2026-08-20T08:00:00.000Z",
      preserveFeatures: [],
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    }),
  );
  const { readProjectLibrary } = await import("../mcp/lib/project-library.mjs");

  const result = await readProjectLibrary({ projectDir });

  assert.equal(result.storage, "recovered");
  assert.deepEqual(result.library.productMasters.map((product) => product.id), ["garmin-s70"]);
});

test("reading the library repairs a stale index from a newer master detail", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { readProjectLibrary, saveProductMaster } = await import("../mcp/lib/project-library.mjs");
  const saved = await saveProductMaster(
    { projectDir, now: "2026-08-20T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    },
  );
  const detail = JSON.parse(await readFile(saved.masterPath, "utf8"));
  await writeFile(
    saved.masterPath,
    JSON.stringify({
      ...detail,
      name: "Garmin Approach S70 Recovered",
      updatedAt: "2026-08-21T08:00:00.000Z",
    }),
  );

  const result = await readProjectLibrary({ projectDir });

  assert.equal(result.storage, "recovered");
  assert.deepEqual(result.library.productMasters, [
    {
      id: "garmin-s70",
      name: "Garmin Approach S70 Recovered",
      defaultVariantId: "gray",
      variantCount: 1,
      updatedAt: "2026-08-21T08:00:00.000Z",
    },
  ]);
});

test("index recovery preserves unknown fields from future plugin versions", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { readProjectLibrary, saveProductMaster } = await import("../mcp/lib/project-library.mjs");
  const saved = await saveProductMaster(
    { projectDir, now: "2026-08-20T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    },
  );
  const project = JSON.parse(await readFile(saved.libraryPath, "utf8"));
  await writeFile(
    saved.libraryPath,
    JSON.stringify({
      ...project,
      productMasters: [
        {
          ...project.productMasters[0],
          name: "Stale Name",
          futureIndex: { keep: true },
        },
      ],
    }),
  );

  const result = await readProjectLibrary({ projectDir });

  assert.equal(result.storage, "recovered");
  assert.equal(result.library.productMasters[0].name, "Garmin Approach S70");
  assert.deepEqual(result.library.productMasters[0].futureIndex, { keep: true });

  await saveProductMaster(
    { projectDir, now: "2026-08-22T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70 Updated",
      defaultVariantId: "gray",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    },
  );
  const savedProject = JSON.parse(await readFile(saved.libraryPath, "utf8"));
  assert.deepEqual(savedProject.productMasters[0].futureIndex, { keep: true });
});

test("recovery rejects stored product details without required timestamps", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const mastersDir = join(projectDir, "canvas", "product-masters");
  await mkdir(mastersDir, { recursive: true });
  await writeFile(
    join(mastersDir, "garmin-s70.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      createdAt: "2026-08-20T08:00:00.000Z",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [
            {
              id: "front",
              path: "product-masters/garmin-s70/assets/S70-gray.png",
              role: "subject",
              strength: "strict",
            },
          ],
        },
      ],
    }),
  );
  const { readProjectLibrary } = await import("../mcp/lib/project-library.mjs");

  await assert.rejects(
    readProjectLibrary({ projectDir }),
    /stored product master updatedAt is required/,
  );

  const missingCreatedAt = JSON.parse(
    await readFile(join(mastersDir, "garmin-s70.json"), "utf8"),
  );
  delete missingCreatedAt.createdAt;
  missingCreatedAt.updatedAt = "2026-08-20T08:00:00.000Z";
  await writeFile(join(mastersDir, "garmin-s70.json"), JSON.stringify(missingCreatedAt));
  await assert.rejects(
    readProjectLibrary({ projectDir }),
    /stored product master createdAt is required/,
  );
});

test("product updates preserve omitted fields and nested future metadata", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { saveProductMaster } = await import("../mcp/lib/project-library.mjs");
  const references = [
    {
      id: "front",
      path: "product-masters/garmin-s70/assets/S70-gray.png",
      role: "subject",
      strength: "strict",
      futureReferenceField: { keep: true },
    },
  ];

  await saveProductMaster(
    { projectDir, now: "2026-08-20T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      customPolicy: { futureField: true },
      preserveFeatures: ["round bezel"],
      variants: [
        {
          id: "gray",
          name: "灰色",
          futureVariantField: { keep: true },
          references,
        },
      ],
    },
  );
  const result = await saveProductMaster(
    { projectDir, now: "2026-08-21T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70 Updated",
      defaultVariantId: "gray",
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [{
            id: "front",
            path: "product-masters/garmin-s70/assets/S70-gray.png",
            role: "subject",
            strength: "strict",
          }],
        },
      ],
    },
  );

  assert.equal(result.productMaster.createdAt, "2026-08-20T08:00:00.000Z");
  assert.equal(result.productMaster.updatedAt, "2026-08-21T08:00:00.000Z");
  assert.deepEqual(result.productMaster.customPolicy, { futureField: true });
  assert.deepEqual(result.productMaster.preserveFeatures, ["round bezel"]);
  assert.deepEqual(result.productMaster.variants[0].futureVariantField, { keep: true });
  assert.deepEqual(result.productMaster.variants[0].references[0].futureReferenceField, { keep: true });
  assert.equal(result.productMaster.name, "Garmin Approach S70 Updated");

  const cleared = await saveProductMaster(
    { projectDir, now: "2026-08-22T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70 Updated",
      defaultVariantId: "gray",
      preserveFeatures: [],
      variants: [
        {
          id: "gray",
          name: "灰色",
          references: [{
            id: "front",
            path: "product-masters/garmin-s70/assets/S70-gray.png",
            role: "subject",
            strength: "strict",
          }],
        },
      ],
    },
  );
  assert.deepEqual(cleared.productMaster.preserveFeatures, []);
});

test("saving source references copies them into the project and removes external paths", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "local-creative-source-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  t.after(() => rm(sourceDir, { recursive: true, force: true }));
  const sourcePath = join(sourceDir, "S70 gray.png");
  await writeFile(sourcePath, "product-image-bytes");

  const { saveProductMasterWithAssets } = await import("../mcp/lib/project-library.mjs");
  assert.equal(typeof saveProductMasterWithAssets, "function");

  const result = await saveProductMasterWithAssets(
    { projectDir, now: "2026-08-20T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "灰色",
        references: [{
          id: "gray-front",
          sourcePath,
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const reference = result.productMaster.variants[0].references[0];
  assert.equal(Object.hasOwn(reference, "sourcePath"), false);
  assert.match(reference.path, /^product-masters\/garmin-s70\/assets\/gray-gray-front-[a-f0-9-]+\.png$/);
  assert.equal(reference.originalFileName, "S70 gray.png");
  assert.equal(
    await readFile(join(projectDir, "canvas", reference.path), "utf8"),
    "product-image-bytes",
  );
  assert.equal(await readFile(sourcePath, "utf8"), "product-image-bytes");
});

test("product masters can be listed and one detail can be read by id", async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), "local-creative-library-"));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const { getProductMaster, listProductMasters, saveProductMaster } = await import(
    "../mcp/lib/project-library.mjs"
  );
  assert.equal(typeof getProductMaster, "function");
  assert.equal(typeof listProductMasters, "function");

  await saveProductMaster(
    { projectDir, now: "2026-08-20T08:00:00.000Z" },
    {
      id: "garmin-s70",
      name: "Garmin Approach S70",
      defaultVariantId: "gray",
      variants: [{
        id: "gray",
        name: "灰色",
        references: [{
          id: "front",
          path: "product-masters/garmin-s70/assets/front.png",
          role: "subject",
          strength: "strict",
        }],
      }],
    },
  );

  const listed = await listProductMasters({ projectDir });
  const detail = await getProductMaster({ projectDir }, "garmin-s70");
  assert.equal(listed.productMasters.length, 1);
  assert.equal(listed.productMasters[0].id, "garmin-s70");
  assert.equal(detail.productMaster.name, "Garmin Approach S70");
  assert.match(detail.path, /product-masters\/garmin-s70\.json$/);
  await assert.rejects(
    getProductMaster({ projectDir }, "../garmin-s70"),
    /lowercase letters, numbers, and hyphens/,
  );
});
