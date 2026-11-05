import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { generateKeyBetween } from "fractional-indexing";
import { z } from "zod";

import {
  COWART_STATIC_BUILD_DIR,
  cowartStaticHtml,
} from "./lib/cowart-static-widget.mjs";
import {
  nonEmptyString,
  pageAssetUrl,
  pageDirName,
  pathResolve,
  readCowartCanvasState,
  readCowartContentRevision,
  readCowartPageAsset,
  readCowartSelectionState,
  readCowartViewState,
  resolveCanvasDir,
  resolveCowartPaths,
  saveCowartCanvasSnapshot,
  withCowartCanvasTransaction,
  writeCowartSelectionState,
  writeCowartViewState,
  acknowledgeCowartPresentation,
} from "./lib/canvas-storage.mjs";
import { pluginPath } from "./lib/plugin-root.mjs";
import {
  LOCAL_CREATIVE_CANVAS_RENDER_TOOL,
  LOCAL_CREATIVE_CANVAS_WIDGET_NAME,
  LOCAL_CREATIVE_CANVAS_WIDGET_URI,
} from "./lib/widget-identity.mjs";
import {
  getProductMasterForWidget,
  getProductMaster,
  listProductMasterCatalog,
  listProductMasters,
  readProductReferencePreview,
  saveProductMasterWithAssets,
} from "./lib/project-library.mjs";
import { insertLocalCreativeImageBatch } from "./lib/image-batch.mjs";
import { runImageDelivery, requestDeliveryFocus } from './lib/image-delivery.mjs';
import { bindEditSource, assertEditSource } from './lib/edit-source.mjs';
import { shapePageBounds, viewOrigin } from './lib/canvas-geometry.mjs';
import { composeRegion, regionSchema } from './lib/region-composition.mjs';
import { inspectImageFile, contentHash } from './lib/image-artifacts.mjs';
import { editableLayoutSchema, renderEditableLayout } from '../src/design/editableLayout.js';
import { registerDesignWorkflowTools } from "./lib/design-workflow-tools.mjs";
import { inlineWidget, registerWidgetResource } from "./lib/widget-resource.mjs";

const TOOL_RENDER_WIDGET = LOCAL_CREATIVE_CANVAS_RENDER_TOOL;
const TOOL_GET_CANVAS_STATE = "get_cowart_canvas_state";
const TOOL_GET_CONTENT_REVISION = "get_cowart_content_revision";
const TOOL_SAVE_CANVAS_STATE = "save_cowart_canvas_state";
const TOOL_SAVE_SELECTION_STATE = "save_cowart_selection_state";
const TOOL_SAVE_VIEW_STATE = "save_cowart_view_state";
const TOOL_GET_SELECTION = "get_cowart_selection";
const TOOL_INSERT_IMAGE = "insert_cowart_image";
const TOOL_INSERT_HTML_DRAFT = "insert_cowart_html_draft";
const TOOL_SAVE_REFERENCE_IMAGE = "save_cowart_reference_image";
const TOOL_READ_PAGE_ASSET = "read_cowart_page_asset";
const TOOL_DOWNLOAD_FILE = "download_cowart_file";
const TOOL_COPY_IMAGE_TO_CLIPBOARD = "copy_cowart_image_to_clipboard";
const TOOL_LIST_PRODUCT_MASTERS = "list_local_creative_product_masters";
const TOOL_GET_PRODUCT_MASTER = "get_local_creative_product_master";
const TOOL_SAVE_PRODUCT_MASTER = "save_local_creative_product_master";
const TOOL_LIST_PRODUCT_CATALOG = "list_local_creative_product_catalog";
const TOOL_GET_PRODUCT_MASTER_FOR_WIDGET = "get_local_creative_product_master_for_widget";
const TOOL_READ_PRODUCT_REFERENCE_PREVIEW = "read_local_creative_product_reference_preview";
const TOOL_INSERT_IMAGE_BATCH = "insert_local_creative_image_batch";

const execFileAsync = promisify(execFile);

const PAGE_ID_PREFIX = "page:";
const COWART_WIDGET_URI = LOCAL_CREATIVE_CANVAS_WIDGET_URI;
const COWART_HTML_DRAFT_URL_ORIGIN = "http://cowart.local";
const DEFAULT_DISPLAY_MODE = "fullscreen";
const COWART_CONNECT_DOMAINS = [];
const COWART_RESOURCE_DOMAINS = ["data:", "blob:"];
const COWART_FRAME_DOMAINS = ["data:", "blob:"];

const projectArgsSchema = {
  projectDir: z.string().trim().optional(),
  canvasDir: z.string().trim().optional(),
};
const editSourceSchema = z.object({
  sourceShapeId: z.string().min(1), sourceAssetId: z.string().min(1), parentVersionId: z.string().min(1),
  baselineVersionId: z.string().optional(), contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  originalWidth: z.number().int().positive(), originalHeight: z.number().int().positive(),
});
const deliveryArgsSchema = {
  operationId: z.string().regex(/^[a-zA-Z0-9:_-]{1,160}$/).optional().describe('Stable delivery id. Reuse for save/display retries; use a new id only for a new generation attempt.'),
  taskId: z.string().min(1).optional(), originSessionId: z.string().optional(),
  intent: z.enum(['create_image', 'edit_image', 'fill_placeholder']).optional(),
  source: editSourceSchema.optional(),
  placementAnchorShapeId: z.string().optional(),
};

const displayModeSchema = z.enum(["fullscreen", "inline"]);

const productReferenceSchema = z.object({
  id: z.string().trim().describe("Stable lowercase reference id, such as gray-front."),
  sourcePath: z.string().trim().optional().describe("Absolute path to a local source image to copy into the project."),
  path: z.string().trim().optional().describe("Existing project-relative product asset path when reusing a saved reference."),
  role: z.enum(["subject", "style", "composition", "palette", "edit-source", "mask"])
    .describe("How the agent should use this reference image."),
  strength: z.enum(["strict", "guided", "inspiration"])
    .describe("How faithfully generation should preserve this reference."),
  originalFileName: z.string().trim().optional().describe("Original human-readable file name."),
}).passthrough().refine(
  (reference) => Boolean(reference.sourcePath || reference.path),
  { message: "Each product reference needs sourcePath or path." },
);

const productVariantSchema = z.object({
  id: z.string().trim().describe("Stable lowercase variant id, such as gray or bronze."),
  name: z.string().trim().describe("Human-readable variant name."),
  references: z.array(productReferenceSchema).min(1).describe("One or more product reference images."),
}).passthrough();

const productMasterSchema = z.object({
  schemaVersion: z.literal(1).optional().describe("Product master schema version."),
  id: z.string().trim().describe("Stable lowercase product id, such as garmin-s70."),
  name: z.string().trim().describe("Human-readable product name."),
  defaultVariantId: z.string().trim().describe("Variant id to use when none is specified."),
  preserveFeatures: z.array(z.string().trim()).optional()
    .describe("Visual features that image generation should preserve."),
  variants: z.array(productVariantSchema).min(1).describe("Available product variants and references."),
}).passthrough();

const visualRecipeSchema = z.object({
  id: z.string().trim().min(1).describe("Stable source-qualified style or recipe id."),
  name: z.string().trim().min(1).optional().describe("Human-readable visual style name."),
  family: z.string().trim().min(1).optional().describe("Legacy visual recipe task family."),
  primaryMechanism: z.string().trim().min(1).describe("Primary visual mechanism used by the series."),
  secondaryMechanism: z.string().trim().min(1).optional()
    .describe("Optional secondary visual mechanism used by the series."),
  strength: z.enum(["draft", "production", "campaign"])
    .describe("Legacy visual recipe strengthening level."),
  sourceUrl: z.string().trim().url().optional().describe("Original style or recipe source URL."),
  license: z.string().trim().min(1).optional().describe("Source recipe license when known."),
  attribution: z.string().trim().min(1).optional().describe("Required source attribution when known."),
});

const generationTraceSchema = z.object({
  targetTool: z.string().trim().min(1).describe("Generation tool family, such as GPT-Image or Nano Banana."),
  model: z.string().trim().min(1).optional().describe("Exact model name or version when known."),
});

const pluginManifest = JSON.parse(
  readFileSync(pluginPath(".codex-plugin", "plugin.json"), "utf8"),
);

const server = new McpServer(
  {
    name: pluginManifest.name,
    version: pluginManifest.version,
  },
  {
    instructions:
      "Manage the project-local Local Creative Canvas widget. Open render_local_creative_canvas_widget in the explicitly scoped project. Reuse existing product masters, HTML, Slides and workflow runs. Direct/annotation production uses create_local_creative_direct_run with bounded native authorization; planning never generates. Bind an explicitly identified clean original through bind_local_creative_edit_source before editing; screenshots express intent only. Create, edit and placeholder fill are distinct intents. Deliver exact current-call PNG/JPEG files with stable taskId/operationId through insert_cowart_image or insert_local_creative_image_batch. Save retries recover existing records; focus retries use request_local_creative_delivery_focus without generation. Saved does not mean displayed or adopted: renderer decode/viewport acknowledgment and explicit adoption are separate. Do not claim multi-file atomicity. Use compose_local_creative_image_region for aligned lossless PNG region composition and save_local_creative_editable_layout for independent local layers. Preserve originals and annotations; never silently switch to API billing or increase count. Do not hand-write tldraw records.",
  },
);

registerCowartWidget(server);
registerCowartStateTools(server);
registerLocalCreativeProductTools(server);
registerLocalCreativeBatchTools(server);
registerDesignWorkflowTools(server, projectArgsSchema);
registerCowartImageTools(server);

const transport = new StdioServerTransport();
await server.connect(transport);

function finiteNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isSafeChildPath(parent, child) {
  const pathToChild = relative(parent, child);
  return pathToChild && !pathToChild.startsWith("..") && !pathToChild.includes(`..${sep}`);
}

function sanitizeFileName(name, fallbackName = "image.png") {
  const rawName = basename(String(name || fallbackName));
  const extension = extname(rawName) || extname(fallbackName) || ".png";
  const baseName = rawName
    .slice(0, rawName.length - extname(rawName).length)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${baseName || "image"}${extension}`;
}

function sanitizeDirectoryName(name, fallbackName = "Cowart Export") {
  return basename(String(name || fallbackName))
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 120) || fallbackName;
}

function sanitizeHtmlFileName(name, fallbackName = "draft.html") {
  const safeName = sanitizeFileName(name, fallbackName);
  return /\.html?$/i.test(safeName) ? safeName : `${safeName.replace(/\.[^.]+$/, "")}.html`;
}

function sanitizeIdPart(value, fallback = "image") {
  return String(value || fallback)
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || fallback;
}

function mimeTypeForFile(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".apng":
      return "image/apng";
    case ".avif":
      return "image/avif";
    case ".gif":
      return "image/gif";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".htm":
    case ".html":
      return "text/html";
    default:
      return "application/octet-stream";
  }
}

function parseDownloadDataUrl(dataUrl) {
  const match = /^data:([^;,]+)?((?:;[^,]*)?),(.*)$/s.exec(String(dataUrl || ""));
  if (!match) throw new Error("Invalid download dataUrl.");
  const mimeType = nonEmptyString(match[1]) || "application/octet-stream";
  const parameters = match[2] || "";
  const payload = match[3] || "";
  const buffer = /;base64(?:;|$)/i.test(parameters)
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8");
  return { buffer, mimeType };
}

async function uniqueFilePath(dir, requestedName) {
  const safeName = sanitizeFileName(requestedName);
  const ext = extname(safeName);
  const base = safeName.slice(0, safeName.length - ext.length);
  let candidate = safeName;
  let counter = 2;
  while (true) {
    const candidatePath = join(dir, candidate);
    try {
      await stat(candidatePath);
      candidate = `${base}-v${counter}${ext}`;
      counter += 1;
    } catch (error) {
      if (error?.code === "ENOENT") return { fileName: candidate, filePath: candidatePath };
      throw error;
    }
  }
}

async function uniqueDirectoryPath(dir, requestedName) {
  const safeName = sanitizeDirectoryName(requestedName);
  let candidate = safeName;
  let counter = 2;
  while (true) {
    const candidatePath = join(dir, candidate);
    try {
      await stat(candidatePath);
      candidate = `${safeName}-${counter}`;
      counter += 1;
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { directoryName: candidate, directoryPath: candidatePath };
      }
      throw error;
    }
  }
}

function uniqueRecordId(store, prefix, seed) {
  const cleanSeed = sanitizeIdPart(seed);
  let candidate = `${prefix}:${cleanSeed}`;
  let counter = 2;
  while (store[candidate]) {
    candidate = `${prefix}:${cleanSeed}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function getRecord(store, id, label) {
  const record = store[id];
  if (!record) throw new Error(`Missing ${label}: ${id}`);
  return record;
}

function findPageIdForShape(store, shapeId) {
  let record = getRecord(store, shapeId, "shape");
  const visited = new Set();
  while (record && !visited.has(record.id)) {
    visited.add(record.id);
    if (record.typeName === "page") return record.id;
    const parentId = record.parentId;
    if (!parentId) break;
    const parent = store[parentId];
    if (parent?.typeName === "page") return parent.id;
    record = parent;
  }
  return null;
}

function getPageShapes(store, pageId) {
  const shapes = [];
  const byParent = new Map();
  for (const record of Object.values(store)) {
    if (record?.typeName !== "shape") continue;
    const siblings = byParent.get(record.parentId) ?? [];
    siblings.push(record);
    byParent.set(record.parentId, siblings);
  }
  const queue = [...(byParent.get(pageId) ?? [])];
  while (queue.length > 0) {
    const shape = queue.shift();
    shapes.push(shape);
    queue.push(...(byParent.get(shape.id) ?? []));
  }
  return shapes;
}

function localBoundsForShape(shape) {
  if (!shape || shape.typeName !== "shape") return null;
  if (shape.type === "arrow") {
    const start = shape.props?.start ?? { x: 0, y: 0 };
    const end = shape.props?.end ?? { x: 0, y: 0 };
    const minX = Math.min(start.x ?? 0, end.x ?? 0);
    const minY = Math.min(start.y ?? 0, end.y ?? 0);
    const maxX = Math.max(start.x ?? 0, end.x ?? 0);
    const maxY = Math.max(start.y ?? 0, end.y ?? 0);
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }
  const w = finiteNumber(shape.props?.w, shape.type === "text" ? 160 : 1);
  const h = finiteNumber(shape.props?.h, shape.type === "text" ? 40 : 1);
  return { x: 0, y: 0, w, h };
}

function pageBoundsForShape(store, shape) {
  const local = localBoundsForShape(shape);
  if (!local) return null;
  if (shape.props?.w && shape.props?.h) {
    const bounds = shapePageBounds(store, shape);
    return { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height };
  }
  let x = finiteNumber(shape.x, 0) + local.x;
  let y = finiteNumber(shape.y, 0) + local.y;
  let parent = store[shape.parentId];
  const visited = new Set([shape.id]);
  while (parent?.typeName === "shape" && !visited.has(parent.id)) {
    visited.add(parent.id);
    x += finiteNumber(parent.x, 0);
    y += finiteNumber(parent.y, 0);
    parent = store[parent.parentId];
  }
  return { x, y, w: local.w, h: local.h };
}

function rectsOverlap(a, b, padding = 0) {
  return !(
    a.x + a.w + padding <= b.x ||
    b.x + b.w + padding <= a.x ||
    a.y + a.h + padding <= b.y ||
    b.y + b.h + padding <= a.y
  );
}

function chooseIndex(store, parentId) {
  const siblingIndexes = Object.values(store)
    .filter((record) => record?.typeName === "shape" && record.parentId === parentId && typeof record.index === "string")
    .map((record) => record.index)
    .sort();
  return generateKeyBetween(siblingIndexes.at(-1) ?? null, null);
}

function firstSelectedShapeId(selection) {
  return selection?.selectedShapes?.length === 1 ? selection.selectedShapes[0]?.id : null;
}

function isAiImageHolderShape(shape) {
  return shape?.typeName === "shape" && shape.meta?.cowartAiImageHolder === true;
}

function isAiDraftHolderShape(shape) {
  return shape?.typeName === "shape" && shape.meta?.cowartAiDraftHolder === true;
}

function isAiSlidesShape(shape) {
  return shape?.typeName === "shape" && shape.meta?.cowartAiSlides === true;
}

function isCowartHtmlDraftShape(shape) {
  return shape?.typeName === "shape" && shape.type === "embed" && (
    shape.meta?.cowartHtmlDraft === true ||
    /^data:text\/html(?:;[^,]*)?,/i.test(String(shape.props?.url || ""))
  );
}

function cowartHtmlDraftVirtualUrl(assetUrl) {
  return `${COWART_HTML_DRAFT_URL_ORIGIN}${assetUrl}`;
}

function cowartHtmlDraftDataUrl(htmlContent) {
  return `data:text/html;base64,${Buffer.from(String(htmlContent || ""), "utf8").toString("base64")}`;
}

function collectDescendantShapeIds(store, shapeId) {
  if (!shapeId) return [];
  const byParent = new Map();
  for (const record of Object.values(store)) {
    if (record?.typeName !== "shape") continue;
    const children = byParent.get(record.parentId) ?? [];
    children.push(record.id);
    byParent.set(record.parentId, children);
  }

  const descendants = [];
  const queue = [...(byParent.get(shapeId) ?? [])];
  const visited = new Set([shapeId]);
  while (queue.length > 0) {
    const childId = queue.shift();
    if (!childId || visited.has(childId)) continue;
    visited.add(childId);
    descendants.push(childId);
    queue.push(...(byParent.get(childId) ?? []));
  }
  return descendants;
}

function choosePlacement({ store, pageId, parentId, anchorShape, width, height, margin, placement, origin }) {
  const anchorBounds = anchorShape ? pageBoundsForShape(store, anchorShape) : null;
  let x = anchorBounds ? anchorBounds.x + anchorBounds.w + margin : origin?.x || 0;
  let y = anchorBounds ? anchorBounds.y : origin?.y || 0;

  if (placement === "left" && anchorBounds) x = anchorBounds.x - width - margin;
  if (placement === "below" && anchorBounds) {
    x = anchorBounds.x;
    y = anchorBounds.y + anchorBounds.h + margin;
  }

  const pageShapes = getPageShapes(store, pageId);
  const obstacles = pageShapes
    .filter((shape) => shape.parentId === parentId && shape.id !== anchorShape?.id)
    .map((shape) => pageBoundsForShape(store, shape))
    .filter(Boolean);

  const stepX = Math.max(width + margin, 1);
  const stepY = Math.max(height + margin, 1);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const candidate = { x, y, w: width, h: height };
    if (!obstacles.some((bounds) => rectsOverlap(candidate, bounds, margin / 2))) return candidate;
    if (placement === "below") y += stepY;
    else if (placement === "left") x -= stepX;
    else x += stepX;
  }

  return { x, y, w: width, h: height };
}

async function getImageDimensions(filePath) {
  const buffer = await readFile(filePath);
  if (buffer.length >= 24 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length >= 10 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      const size = buffer.readUInt16BE(offset + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      offset += 2 + size;
    }
  }
  if (buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }
  }
  throw new Error(`Could not read image dimensions for ${filePath}. Pass displayWidth/displayHeight and use a PNG/JPEG/WebP source.`);
}

async function insertCowartImage(args = {}) {
  return runImageDelivery(args, (transaction, delivery) => insertCowartImageInTransaction(args, transaction, delivery));
}

async function insertCowartImageInTransaction(args, transaction, delivery) {
  const imagePath = nonEmptyString(args.imagePath);
  if (!imagePath) throw new Error("imagePath is required.");

  const sourceImagePath = pathResolve(imagePath);
  const sourceStat = await stat(sourceImagePath);
  if (!sourceStat.isFile()) throw new Error(`imagePath is not a file: ${sourceImagePath}`);

  const canvasState = await transaction.readCanvasState({ hydrateAssets: false });
  const snapshot = canvasState.snapshot;
  if (!snapshot || typeof snapshot !== "object" || !snapshot.schema || !snapshot.store) {
    throw new Error("No Cowart canvas snapshot exists yet. Open the Cowart widget for the target project and create or save the canvas before inserting images.");
  }

  const store = snapshot.store;
  const { viewState } = await readCowartViewState(args);

  const isEdit = args.intent === 'edit_image' || args.shapeMeta?.cowartGeneratedFromAnnotationEdit === true || Boolean(args.sourceShapeId);
  const bound = isEdit ? await assertEditSource(args, args.source, snapshot) : null;
  const anchorShapeId = nonEmptyString(args.placementAnchorShapeId) || nonEmptyString(args.anchorShapeId) || bound?.source.sourceShapeId || null;
  const anchorShape = anchorShapeId ? getRecord(store, anchorShapeId, "anchor shape") : null;
  const pageId =
    nonEmptyString(args.pageId) ||
    (anchorShape ? findPageIdForShape(store, anchorShape.id) : null) ||
    nonEmptyString(viewState?.currentPageId) ||
    Object.values(store).find((record) => record?.typeName === "page")?.id;
  if (!pageId || !store[pageId]) throw new Error("Could not determine target pageId.");
  if (anchorShape && findPageIdForShape(store, anchorShape.id) !== pageId) throw new Error('Placement anchor is on a different page.');
  if (bound && bound.pageId !== pageId) throw new Error('Edit source page changed; rebind explicitly.');

  const imageSize = { width: delivery.artifacts[0].width, height: delivery.artifacts[0].height };
  const anchorBounds = anchorShape ? pageBoundsForShape(store, anchorShape) : null;
  const shouldTargetAiImageHolder = !isEdit && args.intent !== 'create_image' && args.matchAnchor !== false && isAiImageHolderShape(anchorShape) && anchorBounds;
  const shouldReplaceAiImageHolder = shouldTargetAiImageHolder && args.replaceAiImageHolder !== false;
  delivery.intent = isEdit ? 'edit_image' : shouldTargetAiImageHolder ? 'fill_placeholder' : 'create_image';
  const shouldFillAiImageHolder = shouldTargetAiImageHolder && !shouldReplaceAiImageHolder;
  const matchAnchor = args.matchAnchor !== false && anchorBounds;
  const width = shouldTargetAiImageHolder
    ? finiteNumber(anchorShape.props?.w, anchorBounds.w)
    : finiteNumber(args.displayWidth, matchAnchor ? anchorBounds.w : Math.min(imageSize.width, 512));
  const height = shouldTargetAiImageHolder
    ? finiteNumber(anchorShape.props?.h, anchorBounds.h)
    : finiteNumber(
      args.displayHeight,
      Math.round(width * (imageSize.height / imageSize.width)),
    );
  const margin = Math.max(0, finiteNumber(args.margin, 40));
  const placement = ["right", "left", "below"].includes(args.placement) ? args.placement : "right";
  let parentId = anchorShape?.parentId && store[anchorShape.parentId] ? anchorShape.parentId : pageId;
  let rotation = 0;
  let bounds = null;

  if (shouldFillAiImageHolder && anchorShape.type === "frame") {
    parentId = anchorShape.id;
    bounds = { x: 0, y: 0, w: width, h: height };
  } else if (shouldTargetAiImageHolder) {
    parentId = anchorShape.parentId && store[anchorShape.parentId] ? anchorShape.parentId : pageId;
    rotation = finiteNumber(anchorShape.rotation, 0);
    bounds = {
      x: finiteNumber(anchorShape.x, 0),
      y: finiteNumber(anchorShape.y, 0),
      w: width,
      h: height,
    };
  } else {
    parentId = anchorShape?.parentId && store[anchorShape.parentId]?.typeName === "page" ? anchorShape.parentId : pageId;
    bounds = choosePlacement({ store, pageId, parentId, anchorShape, width, height, margin, placement, origin: args.origin || viewOrigin(viewState) });
  }

  const canvasDir = resolveCanvasDir(args);
  const assetsDir = join(canvasDir, "pages", pageDirName(pageId), "assets");
  if (!isSafeChildPath(resolveCanvasDir(args), assetsDir)) {
    throw new Error(`Unsafe page assets directory: ${assetsDir}`);
  }
  const { fileName, filePath } = await uniqueFilePath(assetsDir, args.fileName || basename(sourceImagePath));
  const recordSeed = sanitizeIdPart(fileName);
  const assetId = uniqueRecordId(store, "asset", recordSeed);
  const shapeId = uniqueRecordId(store, "shape", recordSeed);
  const replacedShapeIds = shouldReplaceAiImageHolder && anchorShapeId
    ? [anchorShapeId, ...collectDescendantShapeIds(store, anchorShapeId)]
    : [];
  const replacedImageShapeIds = replacedShapeIds.filter((id) => store[id]?.typeName === "shape" && store[id]?.type === "image");
  const index = shouldReplaceAiImageHolder && typeof anchorShape?.index === "string"
    ? anchorShape.index
    : chooseIndex(store, parentId);
  const mimeType = mimeTypeForFile(fileName);

  const assetRecord = {
    id: assetId,
    typeName: "asset",
    type: "image",
    props: {
      name: fileName,
      src: pageAssetUrl(pageId, fileName),
      w: imageSize.width,
      h: imageSize.height,
      fileSize: sourceStat.size,
      mimeType,
      isAnimated: false,
    },
    meta: args.assetMeta && typeof args.assetMeta === "object" ? args.assetMeta : {},
  };

  const shapeMeta = args.shapeMeta && typeof args.shapeMeta === "object" ? { ...args.shapeMeta } : {};
  if (bound) {
    shapeMeta.cowartAnnotationSourceShapeId = bound.source.sourceShapeId;
  } else {
    delete shapeMeta.cowartAnnotationSourceShapeId;
  }
  if (shouldTargetAiImageHolder && anchorShapeId && !shapeMeta.cowartGeneratedForAiImageHolder) {
    shapeMeta.cowartGeneratedForAiImageHolder = anchorShapeId;
  }
  if (shouldReplaceAiImageHolder && anchorShapeId) {
    shapeMeta.cowartReplacedAiImageHolder = true;
  }
  if (nonEmptyString(args.annotationScreenshot) && !shapeMeta.cowartAnnotationScreenshot) {
    shapeMeta.cowartAnnotationScreenshot = nonEmptyString(args.annotationScreenshot);
  }

  const shapeRecord = {
    x: bounds.x,
    y: bounds.y,
    rotation,
    isLocked: false,
    opacity: 1,
    meta: shapeMeta,
    id: shapeId,
    type: "image",
    props: {
      w: width,
      h: height,
      assetId,
      playing: true,
      url: "",
      crop: null,
      flipX: false,
      flipY: false,
      altText: nonEmptyString(args.altText) || "Cowart inserted image",
    },
    parentId,
    index,
    typeName: "shape",
  };
  delivery.stamp(assetRecord, 0);
  delivery.stamp(shapeRecord, 0);
  delivery.snapshot = snapshot;

  if (!args.dryRun) {
    await mkdir(assetsDir, { recursive: true });
    await delivery.registerFile({ path: filePath, assetUrl: assetRecord.props.src });
    await copyFile(sourceImagePath, filePath);
    for (const replacedShapeId of replacedShapeIds) {
      delete store[replacedShapeId];
    }
    store[assetId] = assetRecord;
    store[shapeId] = shapeRecord;
    const saveArgs = replacedImageShapeIds.length > 0
      ? {
          ...args,
          acknowledgedImageShapeDeletes: Array.from(new Set([
            ...(Array.isArray(args.acknowledgedImageShapeDeletes) ? args.acknowledgedImageShapeDeletes : []),
            ...replacedImageShapeIds,
          ])),
        }
      : args;
    const saveResult = await transaction.saveCanvasSnapshot(snapshot, saveArgs);
    if (!saveResult?.ok) {
      throw new Error(saveResult?.message || "Could not save the inserted image to the canvas.");
    }
  }

  return {
    canvasDir,
    cowartUrl: nonEmptyString(args.cowartUrl),
    pageId,
    parentId,
    anchorShapeId,
    assetId,
    shapeId,
    shapeIds: [shapeId],
    assetIds: [assetId],
    assetFiles: [filePath],
    index,
    sourceImagePath,
    assetFile: filePath,
    assetUrl: assetRecord.props.src,
    imageSize,
    bounds,
    replacedAiImageHolder: shouldReplaceAiImageHolder,
    replacedShapeIds,
    dryRun: Boolean(args.dryRun),
  };
}

async function insertCowartHtmlDraft(args = {}) {
  return withCowartCanvasTransaction(
    args,
    (transaction) => insertCowartHtmlDraftInTransaction(args, transaction),
  );
}

async function insertCowartHtmlDraftInTransaction(args, transaction) {
  const htmlContent = nonEmptyString(args.htmlContent);
  const htmlPath = nonEmptyString(args.htmlPath);
  if (!htmlContent && !htmlPath) {
    throw new Error("htmlContent or htmlPath is required.");
  }

  const sourceHtmlPath = htmlPath ? pathResolve(htmlPath) : null;
  const finalHtml = htmlContent ?? await readFile(sourceHtmlPath, "utf8");
  if (!nonEmptyString(finalHtml)) {
    throw new Error("HTML draft content is empty.");
  }
  if (sourceHtmlPath) {
    const sourceStat = await stat(sourceHtmlPath);
    if (!sourceStat.isFile()) throw new Error(`htmlPath is not a file: ${sourceHtmlPath}`);
  }

  const canvasState = await transaction.readCanvasState({ hydrateAssets: false });
  const snapshot = canvasState.snapshot;
  if (!snapshot || typeof snapshot !== "object" || !snapshot.schema || !snapshot.store) {
    throw new Error("No Cowart canvas snapshot exists yet. Open the Cowart widget for the target project and create or save the canvas before inserting HTML drafts.");
  }

  const store = snapshot.store;
  const { selection } = await readCowartSelectionState(args);
  const { viewState } = await readCowartViewState(args);

  const draftShapeId = nonEmptyString(args.draftShapeId) || nonEmptyString(args.anchorShapeId) || (args.intent === 'editable_layout' ? null : firstSelectedShapeId(selection));
  const draftShape = draftShapeId ? getRecord(store, draftShapeId, "AI draft holder shape") : null;
  const pageId =
    nonEmptyString(args.pageId) ||
    (draftShape ? findPageIdForShape(store, draftShape.id) : null) ||
    nonEmptyString(viewState?.currentPageId) ||
    Object.values(store).find((record) => record?.typeName === "page")?.id;
  if (!pageId || !store[pageId]) throw new Error("Could not determine target pageId.");

  const anchorBounds = draftShape ? pageBoundsForShape(store, draftShape) : null;
  const shouldUpdateExistingDraft = args.updateExistingDraft !== false && isCowartHtmlDraftShape(draftShape) && anchorBounds;
  const shouldTargetDraftHolder = args.matchAnchor !== false && isAiDraftHolderShape(draftShape) && anchorBounds;
  const shouldTargetAiSlides = isAiSlidesShape(draftShape);
  const shouldReplaceDraftHolder = shouldTargetDraftHolder && args.replaceDraftHolder !== false;
  const matchAnchor = args.matchAnchor !== false && anchorBounds;
  const width = shouldUpdateExistingDraft || shouldTargetDraftHolder
    ? finiteNumber(draftShape.props?.w, anchorBounds.w)
    : finiteNumber(args.displayWidth, shouldTargetAiSlides ? 1024 : matchAnchor ? anchorBounds.w : 512);
  const height = shouldUpdateExistingDraft || shouldTargetDraftHolder
    ? finiteNumber(draftShape.props?.h, anchorBounds.h)
    : finiteNumber(args.displayHeight, shouldTargetAiSlides ? 576 : matchAnchor ? anchorBounds.h : 683);
  const margin = Math.max(0, finiteNumber(args.margin, 40));
  const placement = ["right", "left", "below"].includes(args.placement) ? args.placement : "right";
  let parentId = draftShape?.parentId && store[draftShape.parentId] ? draftShape.parentId : pageId;
  let rotation = 0;
  let bounds = null;

  if (shouldTargetAiSlides) {
    const padding = Math.max(0, finiteNumber(draftShape.meta?.cowartAiSlidesPadding, 12));
    const gap = Math.max(0, finiteNumber(draftShape.meta?.cowartAiSlidesGap, 32));
    const slideItems = Object.values(store)
      .filter((record) => record?.typeName === "shape" && record.parentId === draftShape.id)
      .sort((a, b) => String(a.index || "").localeCompare(String(b.index || "")));
    const nextX = slideItems.reduce(
      (cursor, item) => Math.max(cursor, finiteNumber(item.x, padding) + finiteNumber(item.props?.w, 0) + gap),
      padding,
    );
    parentId = draftShape.id;
    rotation = 0;
    bounds = { x: nextX, y: padding, w: width, h: height };
  } else if (shouldUpdateExistingDraft || shouldTargetDraftHolder) {
    parentId = draftShape.parentId && store[draftShape.parentId] ? draftShape.parentId : pageId;
    rotation = finiteNumber(draftShape.rotation, 0);
    bounds = {
      x: finiteNumber(draftShape.x, 0),
      y: finiteNumber(draftShape.y, 0),
      w: width,
      h: height,
    };
  } else {
    parentId = draftShape?.parentId && store[draftShape.parentId]?.typeName === "page" ? draftShape.parentId : pageId;
    bounds = choosePlacement({ store, pageId, parentId, anchorShape: draftShape, width, height, margin, placement });
  }

  const canvasDir = resolveCanvasDir(args);
  const assetsDir = join(canvasDir, "pages", pageDirName(pageId), "assets");
  if (!isSafeChildPath(canvasDir, assetsDir)) {
    throw new Error(`Unsafe page assets directory: ${assetsDir}`);
  }
  const existingAssetUrl = shouldUpdateExistingDraft
    ? nonEmptyString(draftShape.meta?.cowartHtmlDraftAssetUrl)
    : null;
  const expectedAssetPrefix = `/page-assets/${pageDirName(pageId)}/`;
  let existingFileName = null;
  if (existingAssetUrl?.startsWith(expectedAssetPrefix)) {
    try {
      existingFileName = decodeURIComponent(existingAssetUrl.slice(expectedAssetPrefix.length).split(/[?#]/)[0]);
    } catch (_error) {
      existingFileName = null;
    }
  }
  const shouldForkSharedAsset = Boolean(
    shouldUpdateExistingDraft &&
      existingAssetUrl &&
      Object.values(store).some(
        (record) =>
          record?.id !== draftShape.id &&
          isCowartHtmlDraftShape(record) &&
          nonEmptyString(record.meta?.cowartHtmlDraftAssetUrl) === existingAssetUrl,
      ),
  );
  const requestedName = sanitizeHtmlFileName(
    existingFileName || args.fileName,
    `draft-${Date.now()}.html`,
  );
  const fileTarget = shouldUpdateExistingDraft && existingFileName && !shouldForkSharedAsset && args.intent !== 'editable_layout'
    ? { fileName: requestedName, filePath: join(assetsDir, requestedName) }
    : await uniqueFilePath(assetsDir, requestedName);
  const { fileName, filePath } = fileTarget;
  if (!isSafeChildPath(assetsDir, filePath)) {
    throw new Error(`Unsafe HTML draft file path: ${filePath}`);
  }
  const recordSeed = sanitizeIdPart(fileName, "html-draft");
  const shapeId = shouldUpdateExistingDraft ? draftShape.id : uniqueRecordId(store, "shape", recordSeed);
  const replacedShapeIds = shouldReplaceDraftHolder && draftShapeId
    ? [draftShapeId, ...collectDescendantShapeIds(store, draftShapeId)]
    : [];
  const index = shouldUpdateExistingDraft && typeof draftShape?.index === "string"
    ? draftShape.index
    : shouldReplaceDraftHolder && typeof draftShape?.index === "string"
    ? draftShape.index
    : chooseIndex(store, parentId);
  const assetUrl = pageAssetUrl(pageId, fileName);
  const shapeMeta = args.shapeMeta && typeof args.shapeMeta === "object" ? { ...args.shapeMeta } : {};
  if (shouldTargetDraftHolder && draftShapeId && !shapeMeta.cowartGeneratedForAiDraftHolder) {
    shapeMeta.cowartGeneratedForAiDraftHolder = draftShapeId;
  }
  if (shouldReplaceDraftHolder && draftShapeId) {
    shapeMeta.cowartReplacedAiDraftHolder = true;
  }
  if (shouldTargetAiSlides && draftShapeId && !shapeMeta.cowartAiSlidesParentShapeId) {
    shapeMeta.cowartAiSlidesParentShapeId = draftShapeId;
  }

  const shapeRecord = {
    x: bounds.x,
    y: bounds.y,
    rotation,
    isLocked: false,
    opacity: 1,
    meta: {
      ...(shouldUpdateExistingDraft && draftShape.meta && typeof draftShape.meta === "object" ? draftShape.meta : {}),
      cowartHtmlDraft: true,
      cowartHtmlDraftAssetUrl: assetUrl,
      ...shapeMeta,
    },
    id: shapeId,
    type: "embed",
    props: {
      ...(shouldUpdateExistingDraft && draftShape.props && typeof draftShape.props === "object" ? draftShape.props : {}),
      w: width,
      h: height,
      url: cowartHtmlDraftDataUrl(finalHtml),
    },
    parentId,
    index,
    typeName: "shape",
  };

  if (!args.dryRun) {
    await mkdir(assetsDir, { recursive: true });
    await writeFile(filePath, finalHtml);
    for (const replacedShapeId of replacedShapeIds) {
      delete store[replacedShapeId];
    }
    store[shapeId] = shapeRecord;
    const saveResult = await transaction.saveCanvasSnapshot(snapshot);
    if (!saveResult?.ok) {
      throw new Error(saveResult?.message || "Could not save the inserted HTML draft to the canvas.");
    }
  }

  return {
    canvasDir,
    pageId,
    parentId,
    draftShapeId,
    shapeId,
    index,
    assetFile: filePath,
    assetUrl,
    virtualUrl: cowartHtmlDraftVirtualUrl(assetUrl),
    displayUrlKind: "data:text/html;base64",
    bounds,
    updatedExistingHtmlDraft: Boolean(shouldUpdateExistingDraft),
    forkedSharedHtmlDraftAsset: shouldForkSharedAsset,
    replacedAiDraftHolder: shouldReplaceDraftHolder,
    replacedShapeIds,
    dryRun: Boolean(args.dryRun),
  };
}

async function saveCowartReferenceImage(args = {}) {
  return withCowartCanvasTransaction(
    args,
    (transaction) => saveCowartReferenceImageInTransaction(args, transaction),
  );
}

async function saveCowartReferenceImageInTransaction(args, transaction) {
  const canvasState = await transaction.readCanvasState({ hydrateAssets: false });
  const snapshot = canvasState.snapshot;
  if (!snapshot || typeof snapshot !== "object" || !snapshot.schema || !snapshot.store) {
    throw new Error("No Cowart canvas snapshot exists yet. Open the Cowart widget for the target project and create or save the canvas before saving reference images.");
  }

  const store = snapshot.store;
  const { selection } = await readCowartSelectionState(args);
  const { viewState } = await readCowartViewState(args);
  const holderShapeId = nonEmptyString(args.holderShapeId) || nonEmptyString(args.anchorShapeId) || firstSelectedShapeId(selection);
  const holderShape = holderShapeId ? getRecord(store, holderShapeId, "AI image holder shape") : null;
  const pageId =
    nonEmptyString(args.pageId) ||
    (holderShape ? findPageIdForShape(store, holderShape.id) : null) ||
    nonEmptyString(viewState?.currentPageId) ||
    Object.values(store).find((record) => record?.typeName === "page")?.id;
  if (!pageId || !store[pageId]) throw new Error("Could not determine target pageId for the reference image.");

  const result = await transaction.writePageAsset({
    pageId,
    fileName: args.fileName,
    dataUrl: args.dataUrl,
    dataBase64: args.dataBase64,
    mimeType: args.mimeType,
  });
  const { projectDir } = resolveCowartPaths(args);

  return {
    ...result,
    projectDir,
    holderShapeId: holderShape?.id ?? holderShapeId ?? null,
    assetPathRelativeToProject: relative(projectDir, result.assetPath),
    assetPathRelativeToCanvas: relative(result.canvasDir, result.assetPath),
  };
}

async function downloadCowartFile(args = {}) {
  const assetUrl = nonEmptyString(args.assetUrl);
  const dataUrl = nonEmptyString(args.dataUrl);
  const dataBase64 = nonEmptyString(args.dataBase64);
  let buffer = null;
  let mimeType = nonEmptyString(args.mimeType) || "application/octet-stream";
  let sourceFileName = null;

  if (assetUrl) {
    const asset = await readCowartPageAsset(args, { assetUrl });
    buffer = Buffer.from(asset.dataBase64, "base64");
    mimeType = asset.mimeType || mimeType;
    sourceFileName = basename(asset.assetPath);
  } else if (dataUrl) {
    const parsed = parseDownloadDataUrl(dataUrl);
    buffer = parsed.buffer;
    mimeType = nonEmptyString(args.mimeType) || parsed.mimeType;
  } else if (dataBase64) {
    buffer = Buffer.from(dataBase64, "base64");
  } else {
    throw new Error("assetUrl, dataUrl, or dataBase64 is required.");
  }

  if (!buffer.length) throw new Error("Cowart download data is empty.");

  const downloadsDir = join(homedir(), "Downloads");
  const requestedName = sanitizeFileName(
    nonEmptyString(args.fileName) || sourceFileName,
    `cowart-download-${Date.now()}.png`,
  );
  const requestedDirectoryName = nonEmptyString(args.directoryName);
  const requestedSubdirectory = nonEmptyString(args.subdirectory);
  let directoryName = requestedDirectoryName
    ? sanitizeDirectoryName(requestedDirectoryName)
    : null;
  let exportRoot = directoryName ? join(downloadsDir, directoryName) : downloadsDir;
  if (directoryName && args.uniqueDirectory === true) {
    const uniqueDirectory = await uniqueDirectoryPath(downloadsDir, directoryName);
    directoryName = uniqueDirectory.directoryName;
    exportRoot = uniqueDirectory.directoryPath;
  }
  const targetDir = requestedSubdirectory
    ? join(exportRoot, sanitizeDirectoryName(requestedSubdirectory, "pages"))
    : exportRoot;
  if (!isSafeChildPath(downloadsDir, targetDir) && targetDir !== downloadsDir) {
    throw new Error("Invalid Cowart download directory.");
  }
  await mkdir(targetDir, { recursive: true });
  const { fileName, filePath } = args.overwrite === true
    ? { fileName: requestedName, filePath: join(targetDir, requestedName) }
    : await uniqueFilePath(targetDir, requestedName);
  await writeFile(filePath, buffer);

  return {
    ok: true,
    fileName,
    filePath,
    directoryName,
    directoryPath: exportRoot,
    mimeType,
    fileSize: buffer.length,
  };
}

async function copyCowartImageToClipboard(args = {}) {
  const dataUrl = nonEmptyString(args.dataUrl);
  const dataBase64 = nonEmptyString(args.dataBase64);
  let buffer = null;
  let mimeType = nonEmptyString(args.mimeType) || "image/png";

  if (dataUrl) {
    const parsed = parseDownloadDataUrl(dataUrl);
    buffer = parsed.buffer;
    mimeType = nonEmptyString(args.mimeType) || parsed.mimeType;
  } else if (dataBase64) {
    buffer = Buffer.from(dataBase64, "base64");
  } else {
    throw new Error("dataUrl or dataBase64 is required.");
  }

  if (!buffer.length) throw new Error("Cowart clipboard image data is empty.");
  if (mimeType !== "image/png") throw new Error(`Cowart clipboard only supports image/png, received ${mimeType}.`);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("Cowart clipboard data is not a valid PNG image.");
  }

  const dimensions = readPngDimensions(buffer);
  if (args.dryRun !== true) {
    await writePngToSystemClipboard(buffer);
  }

  return {
    ok: true,
    mimeType,
    fileSize: buffer.length,
    width: dimensions.width,
    height: dimensions.height,
    platform: platform(),
    dryRun: args.dryRun === true,
  };
}

function readPngDimensions(buffer) {
  if (buffer.length < 24 || buffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Cowart clipboard PNG is missing its IHDR header.");
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

async function writePngToSystemClipboard(buffer) {
  const systemPlatform = platform();
  const tempDir = await mkdtemp(join(tmpdir(), "cowart-clipboard-"));
  const pngPath = join(tempDir, "cowart-copy.png");

  try {
    await writeFile(pngPath, buffer);
    if (systemPlatform === "darwin") {
      const script = [
        "on run argv",
        "set imageFile to POSIX file (item 1 of argv)",
        "set the clipboard to (read imageFile as «class PNGf»)",
        "end run",
      ].join("\n");
      await execFileAsync("/usr/bin/osascript", ["-e", script, pngPath], { timeout: 10000 });
      return;
    }

    if (systemPlatform === "win32") {
      const script = [
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "$image = [System.Drawing.Image]::FromFile($env:COWART_CLIPBOARD_PNG_PATH)",
        "try { [System.Windows.Forms.Clipboard]::SetImage($image) } finally { $image.Dispose() }",
      ].join("; ");
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-STA", "-Command", script],
        {
          env: { ...process.env, COWART_CLIPBOARD_PNG_PATH: pngPath },
          timeout: 10000,
        },
      );
      return;
    }

    throw new Error(`Cowart system clipboard is not supported on ${systemPlatform}.`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Cowart system clipboard")) throw error;
    throw new Error(`系统剪贴板写入失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function registerCowartWidget(mcpServer) {
  registerWidgetResource(mcpServer, {
    name: LOCAL_CREATIVE_CANVAS_WIDGET_NAME,
    uri: COWART_WIDGET_URI,
    title: "Local Creative Canvas",
    description:
      "A native Codex widget that renders the Local Creative tldraw canvas directly and persists canvas data in the active project.",
    connectDomains: COWART_CONNECT_DOMAINS,
    resourceDomains: COWART_RESOURCE_DOMAINS,
    frameDomains: COWART_FRAME_DOMAINS,
    html: async () => inlineWidget({
      html: await cowartStaticHtml(),
      appVersion: pluginManifest.version,
      initialDisplayMode: DEFAULT_DISPLAY_MODE,
    }),
  });

  registerAppTool(
    mcpServer,
    TOOL_RENDER_WIDGET,
    {
      title: "Render Local Creative Canvas Widget",
      description:
        "Open the native Cowart canvas widget for the active Codex project. Pass projectDir for the user's workspace so canvas data is stored under <projectDir>/canvas.",
      inputSchema: {
        ...projectArgsSchema,
        title: z.string().trim().optional(),
        displayMode: displayModeSchema.optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: COWART_WIDGET_URI,
          visibility: ["model", "app"],
        },
        "ui/resourceUri": COWART_WIDGET_URI,
        "openai/ui": {
          preferredModelDisplayMode: DEFAULT_DISPLAY_MODE,
        },
        "openai/outputTemplate": COWART_WIDGET_URI,
        "openai/widgetAccessible": true,
        "openai/toolInvocation/invoking": "Opening Cowart canvas...",
        "openai/toolInvocation/invoked": "Cowart canvas ready",
      },
    },
    async (input = {}) => {
      const { projectDir, canvasDir } = resolveCowartPaths(input);
      const title = nonEmptyString(input.title) || "Local Creative Canvas";
      const preferredDisplayMode = normalizeDisplayMode(input.displayMode);
      await cowartStaticHtml();

      return {
        content: [
          {
            type: "text",
            text: "Rendered Local Creative Canvas widget.",
          },
        ],
        structuredContent: {
          version: 1,
          widget: LOCAL_CREATIVE_CANVAS_WIDGET_NAME,
          title,
          rendering: "native-widget",
          staticDir: COWART_STATIC_BUILD_DIR,
          projectDir,
          canvasDir,
          preferredDisplayMode,
        },
        _meta: {
          "openai/outputTemplate": COWART_WIDGET_URI,
          widgetData: {
            title,
            rendering: "native-widget",
            staticDir: COWART_STATIC_BUILD_DIR,
            projectDir,
            canvasDir,
            preferredDisplayMode,
          },
        },
      };
    },
  );
}

function registerCowartStateTools(mcpServer) {
  mcpServer.registerTool(
    TOOL_GET_CONTENT_REVISION,
    {
      title: "Get Cowart Content Revision",
      description:
        "Read the lightweight project canvas content revision without loading the full tldraw snapshot.",
      inputSchema: projectArgsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const revision = await readCowartContentRevision(input);
      return {
        content: [{
          type: "text",
          text: `Loaded Cowart content revision ${revision.revision} (${revision.state}).`,
        }],
        structuredContent: revision,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_GET_CANVAS_STATE,
    {
      title: "Get Cowart Canvas State",
      description:
        "Read the project-backed Cowart canvas snapshot, view state, and storage paths. The widget uses this instead of a localhost /api/canvas request.",
      inputSchema: {
        ...projectArgsSchema,
        hydrateAssets: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const state = await readCowartCanvasState(input, { hydrateAssets: input.hydrateAssets === true });
      return {
        content: [
          {
            type: "text",
            text: `Loaded Cowart canvas state from ${state.canvasDir} (${state.storage}).`,
          },
        ],
        structuredContent: state,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_READ_PAGE_ASSET,
    {
      title: "Read Cowart Page Asset",
      description:
        "Read one project-local Cowart /page-assets/... image or HTML asset for lazy widget rendering. Prefer this over hydrating all assets into the canvas snapshot.",
      inputSchema: {
        ...projectArgsSchema,
        assetUrl: z.string().trim(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const asset = await readCowartPageAsset(input, { assetUrl: input.assetUrl });
      return {
        content: [
          {
            type: "text",
            text: `Loaded Cowart page asset ${asset.assetUrl}.`,
          },
        ],
        structuredContent: asset,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_SAVE_CANVAS_STATE,
    {
      title: "Save Cowart Canvas State",
      description:
        "Persist a Cowart/tldraw store snapshot to the project canvas directory, preserving per-page files and page-local assets.",
      inputSchema: {
        ...projectArgsSchema,
        snapshot: z.any(),
        protectImageRecords: z.boolean().optional(),
        acknowledgedImageShapeDeletes: z.array(z.string()).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await saveCowartCanvasSnapshot(input, input.snapshot);
      if (!result.ok) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: result.message || "Invalid Cowart canvas snapshot.",
            },
          ],
          structuredContent: result,
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Saved Cowart canvas state (${result.storage}).`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_SAVE_SELECTION_STATE,
    {
      title: "Save Cowart Selection State",
      description:
        "Persist the current Cowart widget selection to canvas/cowart-selection.json so Codex can target selected shapes.",
      inputSchema: {
        ...projectArgsSchema,
        selection: z.any(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await writeCowartSelectionState(input, input.selection);
      return {
        content: [
          {
            type: "text",
            text: `Saved Cowart selection state to ${result.path}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_SAVE_VIEW_STATE,
    {
      title: "Save Cowart View State",
      description:
        "Persist the current Cowart page and camera state to canvas/cowart-view-state.json.",
      inputSchema: {
        ...projectArgsSchema,
        viewState: z.any(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await writeCowartViewState(input, input.viewState);
      return {
        content: [
          {
            type: "text",
            text: `Saved Cowart view state to ${result.path}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );
}

function registerLocalCreativeProductTools(mcpServer) {
  mcpServer.registerTool(
    TOOL_LIST_PRODUCT_MASTERS,
    {
      title: "List Local Creative Product Masters",
      description:
        "List reusable product masters stored in the active project's local canvas library before generating product imagery.",
      inputSchema: projectArgsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await listProductMasters(input);
      return {
        content: [{
          type: "text",
          text: result.productMasters.length === 0
            ? "No local product masters are saved for this project."
            : result.productMasters.map((product) => `${product.id}: ${product.name}`).join("\n"),
        }],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_GET_PRODUCT_MASTER,
    {
      title: "Get Local Creative Product Master",
      description:
        "Read one reusable product master with its variants, preservation rules, and project-local reference image paths.",
      inputSchema: {
        ...projectArgsSchema,
        productMasterId: z.string().trim().describe("Saved lowercase product id to read."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await getProductMaster(input, input.productMasterId);
      return {
        content: [{
          type: "text",
          text: `Loaded product master ${result.productMaster.name} (${result.productMaster.id}).`,
        }],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_SAVE_PRODUCT_MASTER,
    {
      title: "Save Local Creative Product Master",
      description:
        "Create or update a reusable local product master. Local sourcePath images are copied into the project and persisted only as portable project-relative paths.",
      inputSchema: {
        ...projectArgsSchema,
        productMaster: productMasterSchema.describe("Product identity, variants, references, and features to preserve."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await saveProductMasterWithAssets(input, input.productMaster);
      return {
        content: [{
          type: "text",
          text: `Saved product master ${result.productMaster.name} with ${result.productMaster.variants.length} variant(s).`,
        }],
        structuredContent: result,
      };
    },
  );

  const appReadAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const appOnlyMeta = {
    ui: { visibility: ["app"] },
    "openai/widgetAccessible": true,
  };

  registerAppTool(
    mcpServer,
    TOOL_LIST_PRODUCT_CATALOG,
    {
      title: "List Local Creative Product Catalog for Widget",
      description: "List path-free product master details for the Local Creative Canvas widget.",
      inputSchema: projectArgsSchema,
      annotations: appReadAnnotations,
      _meta: appOnlyMeta,
    },
    async (input = {}) => {
      const result = await listProductMasterCatalog(input);
      return {
        content: [{ type: "text", text: `Loaded ${result.products.length} product master(s).` }],
        structuredContent: result,
      };
    },
  );

  registerAppTool(
    mcpServer,
    TOOL_GET_PRODUCT_MASTER_FOR_WIDGET,
    {
      title: "Get Local Creative Product Master for Widget",
      description: "Read one path-free product master detail for the Local Creative Canvas widget.",
      inputSchema: {
        ...projectArgsSchema,
        productMasterId: z.string().trim().min(1),
      },
      annotations: appReadAnnotations,
      _meta: appOnlyMeta,
    },
    async (input = {}) => {
      const result = await getProductMasterForWidget(input, input.productMasterId);
      return {
        content: [{ type: "text", text: `Loaded product master ${result.product.name}.` }],
        structuredContent: result,
      };
    },
  );

  registerAppTool(
    mcpServer,
    TOOL_READ_PRODUCT_REFERENCE_PREVIEW,
    {
      title: "Read Local Creative Product Reference Preview",
      description: "Read one saved product reference by product, variant, and reference id without accepting file paths.",
      inputSchema: {
        ...projectArgsSchema,
        productMasterId: z.string().trim().min(1),
        variantId: z.string().trim().min(1),
        referenceId: z.string().trim().min(1),
      },
      annotations: appReadAnnotations,
      _meta: appOnlyMeta,
    },
    async (input = {}) => {
      const result = await readProductReferencePreview(input, input);
      return {
        content: [{ type: "text", text: `Loaded product reference preview ${result.referenceId}.` }],
        structuredContent: result,
      };
    },
  );
}

function registerLocalCreativeBatchTools(mcpServer) {
  mcpServer.registerTool(
    TOOL_INSERT_IMAGE_BATCH,
    {
      title: "Insert Local Creative Image Batch",
      description:
        "Atomically copy and arrange a complete local image series on one canvas page. Validate the whole group first; if any image or save fails, the tool leaves no partial batch.",
      inputSchema: {
        ...projectArgsSchema,
        ...deliveryArgsSchema,
        images: z.array(z.object({
          imagePath: z.string().trim().describe("Absolute local path to one generated PNG, JPEG, or WebP image."),
          altText: z.string().trim().optional().describe("Short accessible description for this result."),
          prompt: z.string().trim().optional().describe("Prompt specific to this image, when different from the batch prompt."),
        })).min(1).max(200).describe("Ordered images to insert as one indivisible batch."),
        batchId: z.string().trim().optional().describe("Stable series id; generated automatically when omitted."),
        batchTitle: z.string().trim().optional().describe("Human-readable series name shown in batch metadata."),
        productMasterId: z.string().trim().optional().describe("Saved product master used for this series."),
        variantId: z.string().trim().optional().describe("Product variant used for this series."),
        prompt: z.string().trim().optional().describe("Shared generation prompt or prompt summary."),
        visualRecipe: visualRecipeSchema.optional()
          .describe("Optional legacy visual recipe metadata retained for existing batch compatibility; not required for external prompts."),
        generation: generationTraceSchema.optional()
          .describe("Generation tool and model provenance persisted with every result."),
        pageId: z.string().trim().optional().describe("Target tldraw page id; the current page is used when omitted."),
        anchorShapeId: z.string().trim().optional().describe("Optional shape beside which the batch should be placed."),
        origin: z.object({
          x: z.number().describe("Canvas x coordinate for the batch origin."),
          y: z.number().describe("Canvas y coordinate for the batch origin."),
        }).optional().describe("Exact top-left canvas position; cannot be combined with an anchor shape."),
        placement: z.enum(["right", "left", "below"]).optional()
          .describe("Direction relative to the anchor or existing page content."),
        margin: z.number().nonnegative().optional().describe("Distance from the anchor or existing content."),
        columns: z.number().int().positive().max(200).optional().describe("Number of images per row; defaults to at most three."),
        itemWidth: z.number().positive().optional().describe("Uniform displayed width for every image."),
        itemHeight: z.number().positive().optional().describe("Uniform displayed height; defaults to the first image aspect ratio."),
        gapX: z.number().nonnegative().optional().describe("Horizontal gap between images."),
        gapY: z.number().nonnegative().optional().describe("Vertical gap between images."),
        dryRun: z.boolean().optional().describe("Plan and validate the batch without copying files or saving the canvas."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await insertLocalCreativeImageBatch(input);
      return {
        content: [{
          type: "text",
          text: result.dryRun ? `Planned ${result.shapeIds.length} images.` : result.persistenceState === 'verified' ? `Saved and verified ${result.shapeIds.length} images on ${result.pageId}; display: ${result.presentationState}.` : 'Delivery pending verification. Retry this operationId; do not regenerate.',
        }],
        structuredContent: result,
      };
    },
  );
}

function registerCowartImageTools(mcpServer) {
  registerAppTool(mcpServer, 'save_local_creative_editable_layout', {
    title: 'Save editable local layers', description: 'Create or explicitly update a structured HTML layout with independent text/image/background layers. Does not invoke image generation. Legacy HTML remains unchanged unless explicitly targeted.',
    inputSchema: { ...projectArgsSchema, layout: editableLayoutSchema, pageId: z.string().optional(), draftShapeId: z.string().optional(), expectedLayoutSha256: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, _meta: { 'openai/widgetAccessible': true },
  }, async input => {
    const layout = editableLayoutSchema.parse(input.layout);
    const result = await withCowartCanvasTransaction(input, async tx => {
      const state = await tx.readCanvasState({ hydrateAssets: false });
      if (input.draftShapeId) {
        const old = state.snapshot?.store?.[input.draftShapeId]?.meta?.localCreative?.layout;
        if (!old || contentHash(Buffer.from(JSON.stringify(old))) !== input.expectedLayoutSha256) throw new Error('版式已变化或并非结构化版式，请刷新后重试；不覆盖旧 HTML。');
      }
      for (const layer of layout.layers.filter(l => l.type === 'image')) await readCowartPageAsset(input, {assetUrl:layer.assetUrl});
      const previous = input.draftShapeId ? state.snapshot.store[input.draftShapeId].meta.localCreative : null;
      return insertCowartHtmlDraftInTransaction({ ...input, intent: 'editable_layout', htmlContent: renderEditableLayout(layout), displayWidth: layout.width / 2, displayHeight: layout.height / 2, updateExistingDraft: Boolean(input.draftShapeId), replaceDraftHolder: false, shapeMeta: { localCreative: { layout, layoutSha256: contentHash(Buffer.from(JSON.stringify(layout))), layoutHistory: previous ? [...(previous.layoutHistory || []), { layout: previous.layout, assetUrl: state.snapshot.store[input.draftShapeId].meta.cowartHtmlDraftAssetUrl }] : [], adoption: 'unreviewed' } } }, tx);
    });
    return { content: [{type:'text',text:'Independent layers saved locally; no model was called.'}], structuredContent: result };
  });
  registerAppTool(mcpServer, 'set_local_creative_adoption', {
    title: 'Adopt or reject saved versions', description: 'Explicit user adoption of selected saved versions. Preserves all shapes/assets and never guesses that viewing means approval.',
    inputSchema: { ...projectArgsSchema, shapeIds: z.array(z.string()).min(1).max(100), adoption: z.enum(['unreviewed','adopted','rejected']) }, annotations: { readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false }, _meta:{'openai/widgetAccessible':true},
  }, async input => {
    const result = await withCowartCanvasTransaction(input, async tx => {
      const {snapshot}=await tx.readCanvasState({hydrateAssets:false});
      for(const id of input.shapeIds) { const shape=snapshot.store[id]; if(shape?.typeName!=='shape' || (!shape.meta?.localCreative?.delivery && !shape.meta?.localCreative?.layout)) throw new Error('只可评审已交付的图片或结构化版式。'); }
      for(const id of input.shapeIds) { const shape=snapshot.store[id]; shape.meta={...shape.meta,localCreative:{...shape.meta.localCreative,adoption:input.adoption}}; }
      await tx.saveCanvasSnapshot(snapshot);
      return {shapeIds:input.shapeIds,adoption:input.adoption};
    });
    return {content:[{type:'text',text:'Explicit adoption saved; historical versions preserved.'}],structuredContent:result};
  });
  registerAppTool(mcpServer, 'compose_local_creative_image_region', {
    title: 'Compose a precise PNG region', description: 'Locally compose an aligned PNG candidate into a fixed clean parent using a pixel rectangle or alpha-mask PNG. Verifies decoded outside RGBA equality and delivers a new version. Never generates images. ICC/HDR/16-bit inputs are explicitly unsupported.',
    inputSchema: { ...projectArgsSchema, ...deliveryArgsSchema, source: editSourceSchema, candidatePath: z.string().min(1), maskPath: z.string().optional(), region: regionSchema.optional(), feather: z.number().int().min(0).max(64).default(0), alignmentConfirmed: z.literal(true), operationId: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { 'openai/widgetAccessible': true },
  }, async input => {
    const bound = await assertEditSource(input, input.source);
    const candidate = await inspectImageFile(input.candidatePath);
    const mask = input.maskPath ? await inspectImageFile(input.maskPath) : null;
    const composed = composeRegion({ parentBuffer: await readFile(bound.assetPath), candidateBuffer: await readFile(candidate.path), maskBuffer: mask ? await readFile(mask.path) : undefined, region: input.region, feather: input.feather, alignmentConfirmed: input.alignmentConfirmed });
    const cache = join(resolveCanvasDir(input), 'delivery-artifacts');
    await mkdir(cache, { recursive: true });
    const imagePath = join(cache, `region-${contentHash(composed.buffer)}.png`);
    try { await writeFile(imagePath, composed.buffer, { flag: 'wx' }); } catch (error) { if (error.code !== 'EEXIST') throw error; if (contentHash(await readFile(imagePath)) !== contentHash(composed.buffer)) throw new Error('Composition cache hash conflict.'); }
    const { candidatePath, maskPath, ...delivery } = input;
    const result = await insertCowartImage({ ...delivery, imagePath, intent: 'edit_image', pageId: bound.pageId, placement: 'right', matchAnchor: true, shapeMeta: { localCreativePreciseRegion: { ...composed.verification, candidateSha256: candidate.sha256, maskSha256: mask?.sha256 || null, region: input.region || null, feather: input.feather } } });
    return { content: [{ type: 'text', text: `Region composed locally; outside changed pixels: ${composed.verification.outsideChangedPixels}; persistence: ${result.persistenceState}.` }], structuredContent: { ...result, verification: composed.verification } };
  });
  registerAppTool(mcpServer, 'acknowledge_local_creative_presentation', {
    title: 'Acknowledge visible delivery', description: 'Widget-only acknowledgement after images decode and the target is in view. Does not imply user adoption.',
    inputSchema: { ...projectArgsSchema, requestId: z.string().min(1), operationId: z.string().min(1), sessionId: z.string().min(1), shapeIds: z.array(z.string()).min(1), assetBindings: z.array(z.object({ shapeId: z.string(), assetId: z.string(), assetUrl: z.string(), contentSha256: z.string() })).optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true },
  }, async input => ({ content: [{ type: 'text', text: 'Widget reports the decoded delivery in view; adoption remains unreviewed.' }], structuredContent: await acknowledgeCowartPresentation(input, input) }));
  registerAppTool(mcpServer, 'bind_local_creative_edit_source', {
    title: 'Bind clean edit source', description: 'Read only an explicitly identified image and bind its original asset/hash/dimensions. Never infer editing intent from other canvas objects.',
    inputSchema: { ...projectArgsSchema, sourceShapeId: z.string().min(1), sourceAssetId: z.string().optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { 'openai/widgetAccessible': true },
  }, async input => ({ content: [{ type: 'text', text: 'Clean original bound; annotation screenshot is the edit brief, not the pixel source.' }], structuredContent: await bindEditSource(input, input.sourceShapeId, input.sourceAssetId) }));
  registerAppTool(mcpServer, 'request_local_creative_delivery_focus', {
    title: 'Locate saved delivery', description: 'Verify and locate an existing delivery without generating or duplicating images.',
    inputSchema: { ...projectArgsSchema, operationId: z.string().min(1), originSessionId: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { 'openai/widgetAccessible': true },
  }, async input => ({ content: [{ type: 'text', text: 'Saved delivery location requested; no model was called.' }], structuredContent: await requestDeliveryFocus(input) }));
  registerAppTool(
    mcpServer,
    TOOL_COPY_IMAGE_TO_CLIPBOARD,
    {
      title: "Copy Cowart PNG to system clipboard",
      description:
        "Copy a PNG rendered by the Cowart widget to the local system clipboard when the widget iframe cannot use the browser Clipboard API.",
      inputSchema: {
        ...projectArgsSchema,
        dataUrl: z.string().optional(),
        dataBase64: z.string().optional(),
        mimeType: z.literal("image/png").optional(),
        dryRun: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
        "openai/widgetAccessible": true,
      },
    },
    async (input = {}) => {
      const result = await copyCowartImageToClipboard(input);
      return {
        content: [
          {
            type: "text",
            text: result.dryRun
              ? `Validated Cowart clipboard PNG (${result.width}x${result.height}).`
              : `Copied Cowart PNG to the system clipboard (${result.width}x${result.height}).`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_DOWNLOAD_FILE,
    {
      title: "Download Cowart File",
      description:
        "Save an image, HTML draft, or exported Slides package file requested by the Cowart widget into the user's system Downloads folder.",
      inputSchema: {
        ...projectArgsSchema,
        assetUrl: z.string().trim().optional(),
        fileName: z.string().trim().optional(),
        dataUrl: z.string().optional(),
        dataBase64: z.string().optional(),
        mimeType: z.string().trim().optional(),
        directoryName: z.string().trim().optional(),
        subdirectory: z.string().trim().optional(),
        overwrite: z.boolean().optional(),
        uniqueDirectory: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await downloadCowartFile(input);
      return {
        content: [
          {
            type: "text",
            text: `Downloaded Cowart file to ${result.filePath}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_SAVE_REFERENCE_IMAGE,
    {
      title: "Save Cowart Reference Image",
      description:
        "Save a widget-selected reference image into the current Cowart page's assets folder so Codex can read it from the local project when ui/message image attachments are unavailable.",
      inputSchema: {
        ...projectArgsSchema,
        holderShapeId: z.string().trim().optional(),
        anchorShapeId: z.string().trim().optional(),
        pageId: z.string().trim().optional(),
        fileName: z.string().trim().optional(),
        dataUrl: z.string().optional(),
        dataBase64: z.string().optional(),
        mimeType: z.string().trim().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await saveCowartReferenceImage(input);
      return {
        content: [
          {
            type: "text",
            text: `Saved Cowart reference image to ${result.assetPath}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_INSERT_HTML_DRAFT,
    {
      title: "Insert Cowart HTML Draft",
      description:
        "Save a single-file HTML draft into the current Cowart page's assets folder, update a targeted existing HTML draft in place, replace a targeted AI HTML holder, or append a 16:9 HTML page inside an AI Slides frame.",
      inputSchema: {
        ...projectArgsSchema,
        htmlContent: z.string().optional(),
        htmlPath: z.string().trim().optional(),
        draftShapeId: z.string().trim().optional(),
        anchorShapeId: z.string().trim().optional(),
        pageId: z.string().trim().optional(),
        fileName: z.string().trim().optional(),
        placement: z.enum(["right", "left", "below"]).optional(),
        margin: z.number().optional(),
        matchAnchor: z.boolean().optional(),
        replaceDraftHolder: z.boolean().optional(),
        updateExistingDraft: z.boolean().optional(),
        displayWidth: z.number().optional(),
        displayHeight: z.number().optional(),
        shapeMeta: z.record(z.string(), z.unknown()).optional(),
        dryRun: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await insertCowartHtmlDraft(input);
      return {
        content: [
          {
            type: "text",
            text: `${result.dryRun ? "Planned" : "Inserted"} HTML draft ${result.shapeId} on ${result.pageId} at (${result.bounds.x}, ${result.bounds.y}) using ${result.index}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  mcpServer.registerTool(
    TOOL_GET_SELECTION,
    {
      title: "Get Cowart Selection",
      description:
        "Return the currently selected Cowart/tldraw shapes and image asset metadata from a project's canvas/cowart-selection.json state file.",
      inputSchema: projectArgsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const { selection, selectionFile } = await readCowartSelectionState(input);
      const selectedShapes = selection.selectedShapes ?? [];
      const summary =
        selectedShapes.length === 0
          ? "No Cowart shapes are currently selected."
          : selectedShapes
              .map((shape) => {
                const assetName = shape.asset?.name ? ` (${shape.asset.name})` : "";
                return `${shape.id} [${shape.type ?? "unknown"}]${assetName}`;
              })
              .join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { selection, selectionFile },
      };
    },
  );

  mcpServer.registerTool(
    TOOL_INSERT_IMAGE,
    {
      title: "Insert Cowart Image",
      description:
        "Copy a local bitmap into a Cowart page-local assets folder, create a tldraw image asset and shape, replace a targeted AI image holder by default, otherwise place it beside an anchor or clear page area, and save the project-backed Cowart canvas.",
      inputSchema: {
        imagePath: z.string().trim(),
        ...deliveryArgsSchema,
        projectDir: z.string().trim().optional(),
        canvasDir: z.string().trim().optional(),
        cowartUrl: z.string().trim().optional(),
        pageId: z.string().trim().optional(),
        anchorShapeId: z.string().trim().optional(),
        sourceShapeId: z.string().trim().optional(),
        origin: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
        fileName: z.string().trim().optional(),
        placement: z.enum(["right", "left", "below"]).optional(),
        margin: z.number().optional(),
        matchAnchor: z.boolean().optional(),
        replaceAiImageHolder: z.boolean().optional(),
        displayWidth: z.number().optional(),
        displayHeight: z.number().optional(),
        altText: z.string().trim().optional(),
        annotationScreenshot: z.string().trim().optional(),
        shapeMeta: z.record(z.string(), z.unknown()).optional(),
        assetMeta: z.record(z.string(), z.unknown()).optional(),
        dryRun: z.boolean().optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input = {}) => {
      const result = await insertCowartImage(input);
      return {
        content: [
          {
            type: "text",
            text: result.dryRun ? `Planned ${result.shapeId}.` : result.persistenceState === 'verified' ? `Saved and verified ${result.shapeId} on ${result.pageId}; display: ${result.presentationState}.` : 'Image delivery pending verification. Retry this operationId, not generation.',
          },
        ],
        structuredContent: result,
      };
    },
  );
}

function normalizeDisplayMode(displayMode) {
  const parsed = displayModeSchema.safeParse(displayMode);
  return parsed.success ? parsed.data : DEFAULT_DISPLAY_MODE;
}
