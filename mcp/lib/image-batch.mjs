import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import { generateNKeysBetween } from "fractional-indexing";

import {
  pageAssetUrl,
  pageDirName,
  resolveCanvasDir,
  withCowartCanvasTransaction,
  writeCowartFocusRequest,
} from "./canvas-storage.mjs";
import { planBatchLayout } from "./batch-layout.mjs";
import { runImageDelivery } from './image-delivery.mjs';
import { shapePageBounds, viewOrigin } from './canvas-geometry.mjs';
import { nextWebImageOrigin } from './web-image-layout.mjs';

const MAX_BATCH_ITEMS = 200;
const SUPPORTED_EXTENSIONS = new Set([".jpeg", ".jpg", ".png", ".webp"]);
const VISUAL_RECIPE_STRENGTHS = new Set(["draft", "production", "campaign"]);

function optionalString(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value.trim();
}

function requiredObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
}

function normalizeVisualRecipe(value) {
  if (value === undefined || value === null) return undefined;
  const recipe = requiredObject(value, "visualRecipe");
  const id = optionalString(recipe.id, "visualRecipe.id");
  const primaryMechanism = optionalString(recipe.primaryMechanism, "visualRecipe.primaryMechanism");
  const strength = optionalString(recipe.strength, "visualRecipe.strength");
  if (!id) throw new Error("visualRecipe.id is required.");
  if (!primaryMechanism) throw new Error("visualRecipe.primaryMechanism is required.");
  if (!VISUAL_RECIPE_STRENGTHS.has(strength)) {
    throw new Error("visualRecipe.strength must be draft, production, or campaign.");
  }
  return Object.fromEntries(Object.entries({
    id,
    name: optionalString(recipe.name, "visualRecipe.name"),
    family: optionalString(recipe.family, "visualRecipe.family"),
    primaryMechanism,
    secondaryMechanism: optionalString(recipe.secondaryMechanism, "visualRecipe.secondaryMechanism"),
    strength,
    sourceUrl: optionalString(recipe.sourceUrl, "visualRecipe.sourceUrl"),
    license: optionalString(recipe.license, "visualRecipe.license"),
    attribution: optionalString(recipe.attribution, "visualRecipe.attribution"),
  }).filter(([, fieldValue]) => fieldValue !== undefined));
}

function normalizeGeneration(value) {
  if (value === undefined || value === null) return undefined;
  const generation = requiredObject(value, "generation");
  const targetTool = optionalString(generation.targetTool, "generation.targetTool");
  if (!targetTool) throw new Error("generation.targetTool is required.");
  return Object.fromEntries(Object.entries({
    targetTool,
    model: optionalString(generation.model, "generation.model"),
  }).filter(([, fieldValue]) => fieldValue !== undefined));
}

function positiveNumber(value, fallback, label) {
  const resolved = value === undefined ? fallback : value;
  if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved <= 0) {
    throw new Error(`${label} must be a positive number.`);
  }
  return resolved;
}

function nonNegativeNumber(value, fallback, label) {
  const resolved = value === undefined ? fallback : value;
  if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return resolved;
}

function sanitizeIdPart(value, fallback) {
  return String(value || fallback)
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || fallback;
}

function uniqueRecordId(store, prefix, seed) {
  let id = `${prefix}:${sanitizeIdPart(seed, prefix)}`;
  let counter = 2;
  while (store[id]) {
    id = `${prefix}:${sanitizeIdPart(seed, prefix)}-${counter}`;
    counter += 1;
  }
  return id;
}

function mimeTypeForExtension(extension) {
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  return "image/jpeg";
}

async function readImageDimensions(filePath) {
  const buffer = await readFile(filePath);
  if (buffer.length >= 24 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length >= 10 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      const size = buffer.readUInt16BE(offset + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      offset += 2 + size;
    }
  }
  if (buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP" && buffer.toString("ascii", 12, 16) === "VP8X") {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  throw new Error(`Could not read image dimensions for ${filePath}. Use a PNG, JPEG, or WebP image.`);
}

function pageIdForShape(store, shapeId) {
  let record = store[shapeId];
  const visited = new Set();
  while (record && !visited.has(record.id)) {
    visited.add(record.id);
    if (record.typeName === "page") return record.id;
    record = store[record.parentId];
  }
  return null;
}

function pageBoundsForShape(store, shape) {
  return shapePageBounds(store, shape);
}

function pageContentBounds(store, pageId) {
  const shapes = Object.values(store).filter(
    (record) => record?.typeName === "shape" && pageIdForShape(store, record.id) === pageId,
  );
  if (shapes.length === 0) return null;
  const bounds = shapes.map((shape) => pageBoundsForShape(store, shape));
  const left = Math.min(...bounds.map((item) => item.x));
  const top = Math.min(...bounds.map((item) => item.y));
  const right = Math.max(...bounds.map((item) => item.x + item.width));
  const bottom = Math.max(...bounds.map((item) => item.y + item.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function isSafeChildPath(parent, child) {
  const childPath = relative(parent, child);
  return childPath && !childPath.startsWith("..") && !childPath.includes(`..${sep}`);
}

async function validateImages(images) {
  if (!Array.isArray(images) || images.length === 0) throw new Error("images must include at least one item.");
  if (images.length > MAX_BATCH_ITEMS) throw new Error(`images must include at most ${MAX_BATCH_ITEMS} items.`);
  return Promise.all(images.map(async (image, index) => {
    const imagePath = resolve(optionalString(image?.imagePath, `images[${index}].imagePath`));
    const extension = extname(imagePath).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`images[${index}] must be a PNG, JPEG, or WebP image.`);
    }
    let fileStats;
    try {
      fileStats = await stat(imagePath);
    } catch (error) {
      if (error?.code === "ENOENT") throw new Error(`images[${index}] does not exist: ${imagePath}`);
      throw error;
    }
    if (!fileStats.isFile()) throw new Error(`images[${index}] is not a file: ${imagePath}`);
    return {
      imagePath,
      extension,
      fileSize: fileStats.size,
      imageSize: await readImageDimensions(imagePath),
      altText: optionalString(image.altText, `images[${index}].altText`),
      prompt: optionalString(image.prompt, `images[${index}].prompt`),
    };
  }));
}

function batchMeta(args, image, batchId, batchIndex, assetUrl) {
  return Object.fromEntries(Object.entries({
    batchId,
    batchIndex,
    batchTitle: optionalString(args.batchTitle, "batchTitle") || "Generated image batch",
    productMasterId: optionalString(args.productMasterId, "productMasterId"),
    variantId: optionalString(args.variantId, "variantId"),
    prompt: image.prompt || optionalString(args.prompt, "prompt"),
    visualRecipe: args.visualRecipe,
    generation: args.generation,
    sourceAssetUrl: assetUrl,
  }).filter(([, value]) => value !== undefined));
}

async function insertLocalCreativeImageBatchUnlocked(args = {}, dependencies = {}, delivery) {
  const images = await validateImages(args.images);
  const normalizedArgs = {
    ...args,
    visualRecipe: normalizeVisualRecipe(args.visualRecipe),
    generation: normalizeGeneration(args.generation),
  };
  const readCanvasState = dependencies.readCanvasState;
  const saveCanvasSnapshot = dependencies.saveCanvasSnapshot;
  const state = await readCanvasState(args, { hydrateAssets: false });
  if (!state?.snapshot?.store || !state.snapshot.schema) {
    throw new Error("No local canvas snapshot exists. Open and save the canvas before inserting a batch.");
  }

  const snapshot = JSON.parse(JSON.stringify(state.snapshot));
  const store = snapshot.store;
  const requestedPageId = optionalString(args.pageId, "pageId");
  const sourceId = args.intent === 'edit_image' ? args.source?.sourceShapeId : null;
  const anchorShapeId = optionalString(args.placementAnchorShapeId || args.anchorShapeId || sourceId, "anchorShapeId");
  if (args.origin !== undefined && anchorShapeId) {
    throw new Error("origin and anchorShapeId cannot both be provided.");
  }
  const anchorShape = anchorShapeId ? store[anchorShapeId] : null;
  if (anchorShapeId && anchorShape?.typeName !== "shape") throw new Error(`Anchor shape not found: ${anchorShapeId}`);
  const pageId = requestedPageId || (anchorShape && pageIdForShape(store, anchorShapeId)) ||
    state.viewState?.currentPageId || Object.values(store).find((record) => record?.typeName === "page")?.id;
  if (!pageId || store[pageId]?.typeName !== "page") throw new Error(`Target page not found: ${pageId || "unknown"}`);
  if (anchorShape && pageIdForShape(store, anchorShapeId) !== pageId) {
    throw new Error(`Anchor shape ${anchorShapeId} is not on ${pageId}.`);
  }
  if (sourceId && pageIdForShape(store, sourceId) !== pageId) throw new Error('Edit source is on a different page; rebind explicitly.');

  const itemWidth = positiveNumber(args.itemWidth, 360, "itemWidth");
  const itemHeight = positiveNumber(
    args.itemHeight,
    Math.round(itemWidth * (images[0].imageSize.height / images[0].imageSize.width)),
    "itemHeight",
  );
  const gapX = nonNegativeNumber(args.gapX, 40, "gapX");
  const gapY = nonNegativeNumber(args.gapY, 40, "gapY");
  const columns = args.columns === undefined ? Math.min(3, images.length) : args.columns;
  const placement = args.placement || "right";
  const margin = nonNegativeNumber(args.margin, 80, "margin");
  const explicitOrigin = args.origin === undefined ? undefined : {
    x: args.origin?.x,
    y: args.origin?.y,
  };
  const inferredAnchor = anchorShape ? pageBoundsForShape(store, anchorShape) : null;
  const webLayout = args.webLayout;
  if (webLayout && images.length !== 1) throw new Error('逐张自动排列只接受单张交付');
  const autoOrigin = webLayout ? nextWebImageOrigin({
    ...webLayout, width: itemWidth, height: itemHeight, fallback: viewOrigin(state.viewState),
    occupied: Object.values(store).filter(s => s.typeName === 'shape' && pageIdForShape(store, s.id) === pageId).map(s => ({
      ...shapePageBounds(store, s), groupId: s.meta?.localCreative?.webLayout?.groupId, index: s.meta?.localCreative?.webLayout?.index,
    })),
  }) : null;
  const layout = planBatchLayout({
    itemCount: images.length,
    columns,
    origin: autoOrigin || explicitOrigin || (!inferredAnchor ? viewOrigin(state.viewState) : undefined),
    anchor: autoOrigin || explicitOrigin ? undefined : inferredAnchor,
    placement,
    margin,
    itemSize: { width: itemWidth, height: itemHeight },
    gap: { x: gapX, y: gapY },
  });

  const batchId = sanitizeIdPart(optionalString(args.batchId, "batchId") || `batch-${delivery.operationId}`, "batch");
  const siblingIndexes = Object.values(store)
    .filter((record) => record?.typeName === "shape" && record.parentId === pageId && typeof record.index === "string")
    .map((record) => record.index)
    .sort();
  const indexes = generateNKeysBetween(siblingIndexes.at(-1) ?? null, null, images.length);
  const canvasDir = resolveCanvasDir(args);
  const assetsDir = join(canvasDir, "pages", pageDirName(pageId), "assets");
  if (!isSafeChildPath(canvasDir, assetsDir)) throw new Error(`Unsafe page assets directory: ${assetsDir}`);

  const records = images.map((image, index) => {
    const scale = Math.min(itemWidth / image.imageSize.width, itemHeight / image.imageSize.height);
    const displayWidth = image.imageSize.width * scale, displayHeight = image.imageSize.height * scale;
    const fileName = `${batchId}-${String(index + 1).padStart(3, "0")}-${randomUUID()}${image.extension}`;
    const filePath = join(assetsDir, fileName);
    const assetUrl = pageAssetUrl(pageId, fileName);
    const assetId = uniqueRecordId(store, "asset", `${batchId}-${index + 1}`);
    store[assetId] = { reserved: true };
    const shapeId = uniqueRecordId(store, "shape", `${batchId}-${index + 1}`);
    delete store[assetId];
    const localCreative = batchMeta(normalizedArgs, image, batchId, index, assetUrl);
    if (webLayout) localCreative.webLayout = webLayout;
    return {
      image,
      fileName,
      filePath,
      assetId,
      shapeId,
      assetRecord: {
        id: assetId,
        typeName: "asset",
        type: "image",
        props: {
          name: fileName,
          src: assetUrl,
          w: image.imageSize.width,
          h: image.imageSize.height,
          fileSize: image.fileSize,
          mimeType: mimeTypeForExtension(image.extension),
          isAnimated: false,
        },
        meta: { localCreative },
      },
      shapeRecord: {
        x: layout.items[index].x + (itemWidth - displayWidth) / 2,
        y: layout.items[index].y + (itemHeight - displayHeight) / 2,
        rotation: 0,
        isLocked: false,
        opacity: 1,
        meta: { localCreative },
        id: shapeId,
        type: "image",
        props: {
          w: displayWidth,
          h: displayHeight,
          assetId,
          playing: true,
          url: "",
          crop: null,
          flipX: false,
          flipY: false,
          altText: image.altText || `${localCreative.batchTitle} ${index + 1}`,
        },
        parentId: pageId,
        index: indexes[index],
        typeName: "shape",
      },
    };
  });
  records.forEach((record, index) => {
    delivery.stamp(record.assetRecord, index);
    delivery.stamp(record.shapeRecord, index);
  });
  delivery.snapshot = snapshot;

  if (!args.dryRun) {
      await mkdir(assetsDir, { recursive: true });
      for (const record of records) {
        await delivery.registerFile({ path: record.filePath, assetUrl: record.assetRecord.props.src });
        await copyFile(record.image.imagePath, record.filePath);
        store[record.assetId] = record.assetRecord;
        store[record.shapeId] = record.shapeRecord;
      }
      const saveResult = await saveCanvasSnapshot(args, snapshot, pageId, {
        requiredRecordIds: records.flatMap((record) => [record.assetId, record.shapeId]),
      });
      if (!saveResult?.ok) throw new Error(saveResult?.message || "Could not save the image batch to the canvas.");
  }

  return {
    batchId,
    batchTitle: optionalString(args.batchTitle, "batchTitle") || "Generated image batch",
    canvasDir,
    pageId,
    shapeIds: records.map((record) => record.shapeId),
    assetIds: records.map((record) => record.assetId),
    assetFiles: records.map((record) => record.filePath),
    bounds: layout.bounds,
    dryRun: Boolean(args.dryRun),
  };
}

export async function insertLocalCreativeImageBatch(args = {}, dependencies = {}) {
  normalizeVisualRecipe(args.visualRecipe);
  normalizeGeneration(args.generation);
  return runImageDelivery(args, (transaction, delivery) => insertLocalCreativeImageBatchUnlocked(args, {
    readCanvasState: dependencies.readCanvasState || transaction.readCanvasState,
    saveCanvasSnapshot: dependencies.saveCanvasSnapshot || (
      (_args, snapshot, pageId, options) => transaction.saveCanvasPageSnapshot(snapshot, pageId, options)
    ),
  }, delivery), dependencies);
}
