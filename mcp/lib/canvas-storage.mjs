import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import properLockfile from "proper-lockfile";

import {
  assertCowartScopeWritable,
  CowartStorageError,
  COWART_STORAGE_ERROR_CODES,
  resolveCowartScope,
} from "./plugin-root.mjs";
import {
  normalizeCanvasRevision,
  readStableCanvasRevision,
} from "../../src/runtime/canvasRevision.js";

const PAGE_ID_PREFIX = "page:";
const GLOBAL_ASSETS_ROUTE = "/assets/";
const PAGE_ASSETS_ROUTE = "/page-assets/";
const CANVAS_FILE_NAME = "cowart-canvas.json";
const CONTENT_REVISION_FILE_NAME = "cowart-content-revision.json";
const CONTENT_DIRTY_FILE_NAME = ".cowart-content-dirty";
const CANVAS_STATE_READ_ATTEMPTS = 3;
const CANVAS_LOCK_STALE_MS = 10_000;
const canvasTransactionStorage = new AsyncLocalStorage();

const mimeTypes = new Map([
  [".apng", "image/apng"],
  [".avif", "image/avif"],
  [".gif", "image/gif"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".htm", "text/html"],
  [".html", "text/html"],
]);

export function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function pathResolve(value) {
  return resolve(String(value));
}

export function resolveCowartPaths(args = {}) {
  return resolveCowartScope(args);
}

export function resolveCanvasDir(args = {}) {
  return resolveCowartPaths(args).canvasDir;
}

export function resolveSelectionFile(args = {}) {
  return join(resolveCanvasDir(args), "cowart-selection.json");
}

export function resolveViewStateFile(args = {}) {
  return join(resolveCanvasDir(args), "cowart-view-state.json");
}

export function resolveFocusRequestFile(args = {}) {
  return join(resolveCanvasDir(args), "local-creative-focus.json");
}

export function pageDirName(pageId) {
  return encodeURIComponent(String(pageId).replace(PAGE_ID_PREFIX, ""));
}

export function pageAssetUrl(pageId, fileName) {
  return `${PAGE_ASSETS_ROUTE}${pageDirName(pageId)}/${encodeURIComponent(fileName)}`;
}

function canvasFile(args = {}) {
  return join(resolveCanvasDir(args), CANVAS_FILE_NAME);
}

function contentRevisionFile(args = {}) {
  return join(resolveCanvasDir(args), CONTENT_REVISION_FILE_NAME);
}

function contentDirtyFile(args = {}) {
  return join(resolveCanvasDir(args), CONTENT_DIRTY_FILE_NAME);
}

function canvasPagesDir(args = {}) {
  return join(resolveCanvasDir(args), "pages");
}

function canvasAssetsDir(args = {}) {
  return join(resolveCanvasDir(args), "assets");
}

function pagesManifestFile(args = {}) {
  return join(canvasPagesDir(args), "manifest.json");
}

function pageFilePath(args, pageId) {
  return join(canvasPagesDir(args), pageDirName(pageId), CANVAS_FILE_NAME);
}

function pageAssetsDir(args, pageId) {
  return join(canvasPagesDir(args), pageDirName(pageId), "assets");
}

function isCanvasSnapshot(value) {
  return value && typeof value === "object" && value.store && value.schema;
}

function isSelectionState(value) {
  return value && typeof value === "object" && Array.isArray(value.selectedShapes);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isViewState(value) {
  return (
    value &&
    typeof value === "object" &&
    value.version === 1 &&
    (value.currentPageId === null || typeof value.currentPageId === "string") &&
    value.camera &&
    typeof value.camera === "object" &&
    isFiniteNumber(value.camera.x) &&
    isFiniteNumber(value.camera.y) &&
    isFiniteNumber(value.camera.z)
  );
}

function isFocusRequest(value) {
  return (
    value &&
    typeof value === "object" &&
    value.version === 1 &&
    nonEmptyString(value.requestId) &&
    nonEmptyString(value.pageId) &&
    Array.isArray(value.shapeIds) &&
    value.shapeIds.length > 0 &&
    value.shapeIds.every((id) => nonEmptyString(id)) &&
    new Set(value.shapeIds).size === value.shapeIds.length &&
    value.bounds &&
    isFiniteNumber(value.bounds.x) &&
    isFiniteNumber(value.bounds.y) &&
    isFiniteNumber(value.bounds.width) &&
    value.bounds.width > 0 &&
    isFiniteNumber(value.bounds.height) &&
    value.bounds.height > 0 &&
    nonEmptyString(value.createdAt)
  );
}

function isSafeChildPath(parent, child) {
  const pathToChild = relative(parent, child);
  return pathToChild && !pathToChild.startsWith("..") && !pathToChild.includes(`..${sep}`);
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function appendSuppressedError(primaryError, suppressedError) {
  try {
    if (!primaryError || (typeof primaryError !== "object" && typeof primaryError !== "function")) {
      return;
    }
    const suppressed = Array.isArray(primaryError.suppressed) ? primaryError.suppressed : [];
    primaryError.suppressed = [...suppressed, suppressedError];
  } catch {
    // Secondary cleanup failures must never replace the transaction's primary error.
  }
}

function defaultViewState() {
  return {
    version: 1,
    currentPageId: null,
    camera: { x: 0, y: 0, z: 1 },
    updatedAt: null,
  };
}

function getPageRecords(snapshot) {
  return Object.values(snapshot.store)
    .filter((record) => record?.typeName === "page")
    .sort((a, b) => String(a.index ?? "").localeCompare(String(b.index ?? "")));
}

function getAssetIdsForShapes(shapes) {
  return new Set(
    shapes
      .map((shape) => shape?.props?.assetId)
      .filter((assetId) => typeof assetId === "string"),
  );
}

function getShapeRecordsForPage(snapshot, pageId) {
  const shapesByParent = new Map();
  for (const record of Object.values(snapshot.store)) {
    if (record?.typeName !== "shape") continue;
    const siblings = shapesByParent.get(record.parentId) ?? [];
    siblings.push(record);
    shapesByParent.set(record.parentId, siblings);
  }

  const shapes = [];
  const queue = [...(shapesByParent.get(pageId) ?? [])];
  while (queue.length > 0) {
    const shape = queue.shift();
    shapes.push(shape);
    queue.push(...(shapesByParent.get(shape.id) ?? []));
  }
  return shapes;
}

function isBindingForShapes(record, shapeIds) {
  if (record?.typeName !== "binding") return false;
  const fromId = record.fromId ?? record.props?.fromId;
  const toId = record.toId ?? record.props?.toId;
  return shapeIds.has(fromId) || shapeIds.has(toId);
}

function snapshotForPage(snapshot, page) {
  const pageId = page.id;
  const pageShapes = getShapeRecordsForPage(snapshot, pageId);
  const shapeIds = new Set(pageShapes.map((shape) => shape.id));
  const assetIds = getAssetIdsForShapes(pageShapes);
  const store = {};

  for (const record of Object.values(snapshot.store)) {
    if (!record?.id) continue;
    if (record.typeName === "page") {
      if (record.id === pageId) store[record.id] = record;
      continue;
    }
    if (record.typeName === "shape") {
      if (shapeIds.has(record.id)) store[record.id] = record;
      continue;
    }
    if (record.typeName === "asset") {
      if (assetIds.has(record.id)) store[record.id] = record;
      continue;
    }
    if (record.typeName === "binding") {
      if (isBindingForShapes(record, shapeIds)) store[record.id] = record;
      continue;
    }
    store[record.id] = record;
  }

  return {
    schema: snapshot.schema,
    store,
  };
}

function extensionFromMimeType(mimeType) {
  switch (mimeType) {
    case "image/apng":
      return ".apng";
    case "image/avif":
      return ".avif";
    case "image/gif":
      return ".gif";
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/svg+xml":
      return ".svg";
    case "image/webp":
      return ".webp";
    case "text/html":
      return ".html";
    default:
      return ".bin";
  }
}

function sanitizeAssetFileName(name, fallbackName, mimeType) {
  const rawName = basename(String(name || fallbackName || "asset"));
  const extension = extname(rawName) || extensionFromMimeType(mimeType);
  const baseName = rawName
    .slice(0, rawName.length - extname(rawName).length)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${baseName || "asset"}${extension}`;
}

async function uniqueAssetFilePath(dir, requestedName) {
  const safeName = sanitizeAssetFileName(requestedName, "asset", null);
  const extension = extname(safeName);
  const baseName = safeName.slice(0, safeName.length - extension.length);
  let fileName = safeName;
  let counter = 2;

  while (true) {
    const filePath = join(dir, fileName);
    try {
      await stat(filePath);
      fileName = `${baseName}-v${counter}${extension}`;
      counter += 1;
    } catch (error) {
      if (error?.code === "ENOENT") return { fileName, filePath };
      throw error;
    }
  }
}

function parseDataUrl(src) {
  const match = /^data:([^;,]+)?(?:;[^,]*)?,(.*)$/s.exec(src);
  if (!match) return null;
  const mimeType = match[1] || "application/octet-stream";
  const encoded = match[2];
  const isBase64 = /^data:[^,]*;base64,/i.test(src);
  const buffer = isBase64 ? Buffer.from(encoded, "base64") : Buffer.from(decodeURIComponent(encoded));
  return { buffer, mimeType };
}

function localAssetFilePathFromUrl(src, args = {}) {
  let route = null;
  let baseDir = null;
  if (src.startsWith(GLOBAL_ASSETS_ROUTE)) {
    route = GLOBAL_ASSETS_ROUTE;
    baseDir = canvasAssetsDir(args);
  } else if (src.startsWith(PAGE_ASSETS_ROUTE)) {
    const parts = src.slice(PAGE_ASSETS_ROUTE.length).split("/");
    const pageDir = decodeURIComponent(parts.shift() ?? "");
    if (!pageDir || parts.length === 0) return null;
    const assetDir = join(canvasPagesDir(args), pageDir, "assets");
    const filePath = resolve(assetDir, ...parts.map(decodeURIComponent));
    return isSafeChildPath(assetDir, filePath) ? filePath : null;
  } else {
    return null;
  }

  const requestedPath = decodeURIComponent(src.slice(route.length));
  const filePath = resolve(baseDir, requestedPath);
  return isSafeChildPath(baseDir, filePath) ? filePath : null;
}

function stringSet(value) {
  return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
}

function getImageShapeRefs(snapshot) {
  if (!isCanvasSnapshot(snapshot)) return [];

  const refs = [];
  for (const page of getPageRecords(snapshot)) {
    for (const shape of getShapeRecordsForPage(snapshot, page.id)) {
      if (shape?.typeName !== "shape" || shape.type !== "image") continue;

      const assetId = typeof shape.props?.assetId === "string" ? shape.props.assetId : null;
      const asset = assetId ? snapshot.store[assetId] : null;
      refs.push({
        pageId: page.id,
        shapeId: shape.id,
        assetId,
        assetSrc: typeof asset?.props?.src === "string" ? asset.props.src : null,
        assetName: typeof asset?.props?.name === "string" ? asset.props.name : null,
      });
    }
  }
  return refs;
}

async function hasRecoverableImagePayload(args, imageRef) {
  if (typeof imageRef.assetSrc !== "string") return false;
  if (imageRef.assetSrc.startsWith("data:")) return true;

  const filePath = localAssetFilePathFromUrl(imageRef.assetSrc, args);
  if (!filePath) return false;

  try {
    return (await stat(filePath)).isFile();
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function getUnacknowledgedImageLosses(args, previousSnapshot, nextSnapshot) {
  if (!args.protectImageRecords) return [];

  const acknowledgedDeletes = stringSet(args.acknowledgedImageShapeDeletes);
  const nextImageShapeIds = new Set(getImageShapeRefs(nextSnapshot).map((ref) => ref.shapeId));
  const losses = [];

  for (const imageRef of getImageShapeRefs(previousSnapshot)) {
    if (nextImageShapeIds.has(imageRef.shapeId)) continue;
    if (acknowledgedDeletes.has(imageRef.shapeId)) continue;
    if (!(await hasRecoverableImagePayload(args, imageRef))) continue;
    losses.push(imageRef);
  }

  return losses;
}

async function localizePageAsset(args, asset, pageId) {
  const src = asset?.props?.src;
  if (!src || typeof src !== "string" || /^https?:\/\//.test(src)) return asset;

  const currentPagePrefix = `${PAGE_ASSETS_ROUTE}${pageDirName(pageId)}/`;
  if (src.startsWith(currentPagePrefix)) return asset;

  const localizedAsset = cloneJson(asset);
  const dataUrl = src.startsWith("data:") ? parseDataUrl(src) : null;
  const sourceFilePath = dataUrl ? null : localAssetFilePathFromUrl(src, args);
  if (!dataUrl && !sourceFilePath) return localizedAsset;

  const fileName = sanitizeAssetFileName(
    dataUrl ? null : localizedAsset.props.name,
    sourceFilePath ? basename(sourceFilePath) : localizedAsset.id.replace(":", "-"),
    dataUrl?.mimeType ?? localizedAsset.props.mimeType,
  );
  const destinationDir = pageAssetsDir(args, pageId);
  const destinationPath = join(destinationDir, fileName);

  await mkdir(destinationDir, { recursive: true });
  if (dataUrl) {
    await writeFile(destinationPath, dataUrl.buffer);
    localizedAsset.props.mimeType = localizedAsset.props.mimeType ?? dataUrl.mimeType;
    localizedAsset.props.fileSize = dataUrl.buffer.length;
  } else if (resolve(sourceFilePath) !== resolve(destinationPath)) {
    await copyFile(sourceFilePath, destinationPath);
    localizedAsset.props.fileSize = (await stat(destinationPath)).size;
  }

  localizedAsset.props.name = fileName;
  localizedAsset.props.src = pageAssetUrl(pageId, fileName);
  return localizedAsset;
}

async function localizePageAssets(args, pageSnapshot, pageId) {
  const entries = await Promise.all(
    Object.entries(pageSnapshot.store).map(async ([id, record]) => {
      if (record?.typeName !== "asset") return [id, record];
      return [id, await localizePageAsset(args, record, pageId)];
    }),
  );
  return {
    ...pageSnapshot,
    store: Object.fromEntries(entries),
  };
}

async function readJsonFile(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function readStoredContentRevision(args = {}) {
  try {
    const stored = await readJsonFile(contentRevisionFile(args));
    const normalized = normalizeCanvasRevision({ ...stored, state: "clean" });
    return {
      version: normalized.version,
      revision: normalized.revision,
      updatedAt: normalized.updatedAt,
    };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { version: 1, revision: 0, updatedAt: null };
    }
    if (error?.code === COWART_STORAGE_ERROR_CODES.CONTENT_REVISION_CORRUPT) {
      throw error;
    }
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.CONTENT_REVISION_CORRUPT,
      `Invalid Cowart content revision in ${contentRevisionFile(args)}.`,
      { cause: error },
    );
  }
}

async function hasContentDirtyMarker(args = {}) {
  try {
    await stat(contentDirtyFile(args));
    return true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return false;
  }
}

export async function readCowartContentRevision(args = {}) {
  const revision = await readStableCanvasRevision({
    readStoredRevision: () => readStoredContentRevision(args),
    hasDirtyMarker: () => hasContentDirtyMarker(args),
    yieldRetry: () => new Promise((resolveRetry) => setImmediate(resolveRetry)),
  });
  if (revision) return revision;
  throw new CowartStorageError(
    COWART_STORAGE_ERROR_CODES.WRITE_BUSY,
    `Cowart content revision changed while reading ${resolveCanvasDir(args)}. Retry the revision read.`,
  );
}

async function createContentDirtyMarker(args = {}) {
  await writeFile(
    contentDirtyFile(args),
    `${JSON.stringify({ version: 1, createdAt: new Date().toISOString() })}\n`,
    { flag: "wx" },
  );
}

async function clearContentDirtyMarker(args = {}) {
  await rm(contentDirtyFile(args), { force: true });
}

async function bumpStoredContentRevision(args = {}) {
  const current = await readStoredContentRevision(args);
  if (current.revision === Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Cowart content revision cannot exceed Number.MAX_SAFE_INTEGER.");
  }
  const next = {
    version: 1,
    revision: current.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(contentRevisionFile(args), next);
  return next;
}

async function recoverDirtyContentRevision(args = {}) {
  if (!await hasContentDirtyMarker(args)) return null;
  const recovered = await bumpStoredContentRevision(args);
  await clearContentDirtyMarker(args);
  return recovered;
}

async function readPageSnapshots(args = {}) {
  let manifest = null;
  try {
    manifest = await readJsonFile(pagesManifestFile(args));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (manifest) {
    if (!Array.isArray(manifest.pages)) throw new Error(`Invalid pages manifest in ${pagesManifestFile(args)}`);
    const snapshots = [];
    for (const page of manifest.pages) {
      const filePath = pageFilePath(args, page.id);
      const snapshot = await readJsonFile(filePath);
      if (!isCanvasSnapshot(snapshot)) {
        throw new Error(`Invalid canvas snapshot in ${filePath}`);
      }
      snapshots.push({ filePath, snapshot });
    }
    return snapshots;
  }

  let entries;
  try {
    entries = await readdir(canvasPagesDir(args), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const filePath = join(canvasPagesDir(args), entry.name, CANVAS_FILE_NAME);
    try {
      const snapshot = await readJsonFile(filePath);
      if (isCanvasSnapshot(snapshot)) snapshots.push({ filePath, snapshot });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return snapshots;
}

async function loadStoredCanvasSnapshot(args = {}) {
  const pageSnapshots = await readPageSnapshots(args);
  if (pageSnapshots.length > 0) {
    const [{ snapshot: firstSnapshot }] = pageSnapshots;
    const mergedSnapshot = {
      schema: firstSnapshot.schema,
      store: {},
    };

    for (const { snapshot } of pageSnapshots) {
      Object.assign(mergedSnapshot.store, snapshot.store);
    }
    return {
      snapshot: mergedSnapshot,
      path: canvasPagesDir(args),
      storage: "per-page",
    };
  }

  try {
    return {
      snapshot: await readJsonFile(canvasFile(args)),
      path: canvasFile(args),
      storage: "legacy-single-file",
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { snapshot: null, path: canvasPagesDir(args), storage: "empty" };
    }
    throw error;
  }
}

async function writeJsonAtomic(filePath, payload) {
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempFile, `${JSON.stringify(payload, null, 2)}\n`);
    await rename(tempFile, filePath);
  } finally { await rm(tempFile, { force: true }); }
}

async function saveStoredCanvasSnapshot(args, snapshot) {
  const pages = getPageRecords(snapshot);
  if (pages.length === 0) {
    await writeJsonAtomic(canvasFile(args), snapshot);
    return { storage: "legacy-single-file", paths: [canvasFile(args)] };
  }

  let previousManifest = null;
  try {
    previousManifest = await readJsonFile(pagesManifestFile(args));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const paths = [];
  for (const page of pages) {
    const filePath = pageFilePath(args, page.id);
    const pageSnapshot = await localizePageAssets(args, snapshotForPage(snapshot, page), page.id);
    await writeJsonAtomic(filePath, pageSnapshot);
    paths.push(filePath);
  }

  const manifest = {
    version: 1,
    source: "cowart",
    pages: pages.map((page) => ({
      id: page.id,
      name: page.name,
      index: page.index,
      path: relative(resolveCanvasDir(args), pageFilePath(args, page.id)),
    })),
  };
  await writeJsonAtomic(pagesManifestFile(args), manifest);

  const currentPageIds = new Set(pages.map((page) => page.id));
  for (const previousPage of previousManifest?.pages ?? []) {
    if (!nonEmptyString(previousPage?.id) || currentPageIds.has(previousPage.id)) continue;
    await rm(dirname(pageFilePath(args, previousPage.id)), { recursive: true, force: true });
  }

  return { storage: "per-page", paths };
}

async function hydrateSnapshotAssets(args, snapshot) {
  if (!snapshot) return { snapshot, hydratedAssets: [] };

  const hydrated = cloneJson(snapshot);
  const hydratedAssets = [];

  for (const record of Object.values(hydrated.store)) {
    if (record?.typeName !== "asset" || record.type !== "image") continue;
    const src = record.props?.src;
    if (typeof src !== "string" || src.startsWith("data:") || /^https?:\/\//.test(src)) continue;

    const filePath = localAssetFilePathFromUrl(src, args);
    if (!filePath) continue;

    try {
      const buffer = await readFile(filePath);
      const mimeType = record.props.mimeType || mimeTypes.get(extname(filePath).toLowerCase()) || "application/octet-stream";
      record.props.src = `data:${mimeType};base64,${buffer.toString("base64")}`;
      record.props.mimeType = mimeType;
      record.props.fileSize = record.props.fileSize ?? buffer.length;
      hydratedAssets.push({ assetId: record.id, source: src, filePath });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  return { snapshot: hydrated, hydratedAssets };
}

async function writeCowartPageAssetUnlocked(args = {}, options = {}) {
  const pageId = nonEmptyString(options.pageId);
  if (!pageId) throw new Error("pageId is required to save a Cowart page asset.");

  const dataUrl = nonEmptyString(options.dataUrl);
  const dataBase64 = nonEmptyString(options.dataBase64);
  let parsed = null;
  if (dataUrl) {
    parsed = parseDataUrl(dataUrl);
  } else if (dataBase64) {
    parsed = {
      buffer: Buffer.from(dataBase64, "base64"),
      mimeType: nonEmptyString(options.mimeType) || "application/octet-stream",
    };
  }
  if (!parsed?.buffer?.length) {
    throw new Error("Expected a non-empty dataUrl or dataBase64 image payload.");
  }

  const mimeType = nonEmptyString(options.mimeType) || parsed.mimeType || "application/octet-stream";
  if (!mimeType.startsWith("image/")) {
    throw new Error(`Cowart page assets only accept image payloads. Received ${mimeType}.`);
  }

  const canvasDir = resolveCanvasDir(args);
  const destinationDir = pageAssetsDir(args, pageId);
  if (!isSafeChildPath(canvasDir, destinationDir)) {
    throw new Error(`Unsafe Cowart page assets directory: ${destinationDir}`);
  }

  const requestedName = sanitizeAssetFileName(
    options.fileName,
    `reference-${Date.now()}`,
    mimeType,
  );
  const { fileName, filePath } = await uniqueAssetFilePath(destinationDir, requestedName);
  await mkdir(destinationDir, { recursive: true });
  await writeFile(filePath, parsed.buffer);

  return {
    ok: true,
    canvasDir,
    pageId,
    fileName,
    assetPath: filePath,
    assetUrl: pageAssetUrl(pageId, fileName),
    mimeType,
    fileSize: parsed.buffer.length,
  };
}

export async function writeCowartPageAsset(args = {}, options = {}) {
  return withCowartCanvasTransaction(
    args,
    ({ writePageAsset }) => writePageAsset(options),
  );
}

export async function readCowartPageAsset(args = {}, options = {}) {
  const assetUrl = nonEmptyString(options.assetUrl);
  if (!assetUrl) throw new Error("assetUrl is required to read a Cowart page asset.");
  if (!assetUrl.startsWith(PAGE_ASSETS_ROUTE) && !assetUrl.startsWith(GLOBAL_ASSETS_ROUTE)) {
    throw new Error(`Unsupported Cowart asset URL: ${assetUrl}`);
  }

  const filePath = localAssetFilePathFromUrl(assetUrl, args);
  if (!filePath) throw new Error(`Unsafe Cowart asset URL: ${assetUrl}`);

  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) throw new Error(`Cowart asset is not a file: ${assetUrl}`);

  const mimeType = mimeTypes.get(extname(filePath).toLowerCase()) || "application/octet-stream";
  if (!mimeType.startsWith("image/") && mimeType !== "text/html") {
    throw new Error(`Cowart page assets only expose image or HTML payloads. Received ${mimeType}.`);
  }

  const buffer = await readFile(filePath);
  return {
    ok: true,
    canvasDir: resolveCanvasDir(args),
    assetUrl,
    assetPath: filePath,
    mimeType,
    fileSize: fileStat.size,
    dataBase64: buffer.toString("base64"),
  };
}

async function readCowartCanvasStatePayload(args = {}, { hydrateAssets = false } = {}) {
  const { projectDir, canvasDir } = resolveCowartPaths(args);
  const loaded = await loadStoredCanvasSnapshot(args);
  const hydrated = hydrateAssets
    ? await hydrateSnapshotAssets(args, loaded.snapshot)
    : { snapshot: loaded.snapshot, hydratedAssets: [] };
  const { viewState, viewStateFile } = await readCowartViewState(args);
  let focusRequest = null;
  let focusRequestError = null;
  let focusRequestFile = resolveFocusRequestFile(args);
  try {
    const focusResult = await readCowartFocusRequest(args);
    focusRequest = focusResult.focusRequest;
    focusRequestFile = focusResult.focusRequestFile;
  } catch (error) {
    focusRequestError = error instanceof Error ? error.message : String(error);
  }

  return {
    version: 1,
    projectDir,
    canvasDir,
    snapshot: hydrated.snapshot,
    path: loaded.path,
    storage: loaded.storage,
    viewState,
    viewStateFile,
    focusRequest,
    focusRequestFile,
    focusRequestError,
    presentation: await readCowartPresentationState(args),
    selectionFile: resolveSelectionFile(args),
    hydratedAssets: hydrated.hydratedAssets,
  };
}

export async function readCowartCanvasState(args = {}, options = {}) {
  for (let attempt = 0; attempt < CANVAS_STATE_READ_ATTEMPTS; attempt += 1) {
    const revisionBefore = await readCowartContentRevision(args);
    if (revisionBefore.state === "clean") {
      const state = await readCowartCanvasStatePayload(args, options);
      const revisionAfter = await readCowartContentRevision(args);
      if (
        revisionAfter.state === "clean" &&
        revisionAfter.revision === revisionBefore.revision
      ) {
        return { ...state, contentRevision: revisionAfter };
      }
    }
    if (attempt + 1 < CANVAS_STATE_READ_ATTEMPTS) {
      await new Promise((resolveRetry) => setImmediate(resolveRetry));
    }
  }
  throw new CowartStorageError(
    COWART_STORAGE_ERROR_CODES.WRITE_BUSY,
    `Cowart content changed while reading ${resolveCanvasDir(args)}. Retry the full canvas read.`,
  );
}

export async function readCowartFocusRequest(args = {}) {
  const focusRequestFile = resolveFocusRequestFile(args);
  try {
    const focusRequest = await readJsonFile(focusRequestFile);
    if (!isFocusRequest(focusRequest)) throw new Error(`Invalid focus request in ${focusRequestFile}`);
    return { focusRequest, focusRequestFile };
  } catch (error) {
    if (error?.code === "ENOENT") return { focusRequest: null, focusRequestFile };
    throw error;
  }
}

async function writeCowartFocusRequestUnlocked(args = {}, focusRequest) {
  const focusRequestFile = resolveFocusRequestFile(args);
  const payload = {
    ...focusRequest,
    version: 1,
    createdAt: focusRequest?.createdAt ?? new Date().toISOString(),
  };
  if (!isFocusRequest(payload)) throw new Error("Invalid local creative focus request.");
  await writeJsonAtomic(focusRequestFile, payload);
  return { ok: true, path: focusRequestFile, focusRequest: payload };
}

export async function writeCowartFocusRequest(args = {}, focusRequest) {
  return withCowartCanvasTransaction(
    args,
    ({ writeFocusRequest }) => writeFocusRequest(focusRequest),
  );
}

export async function readCowartPresentationState(args = {}) {
  try {
    const value = await readJsonFile(join(resolveCanvasDir(args), 'local-creative-presentation.json'));
    return value.version === 1 && Array.isArray(value.records) ? value : { version: 1, records: [] };
  } catch (error) {
    return { version: 1, records: [], ...(error.code !== 'ENOENT' ? { warning: 'Presentation receipts unavailable.' } : {}) };
  }
}

export async function acknowledgeCowartPresentation(args, acknowledgement) {
  return withCowartCanvasTransaction(args, async transaction => {
    const state = await transaction.readCanvasState({ hydrateAssets: false });
    const focus = state.focusRequest;
    if (!focus || focus.requestId !== acknowledgement.requestId || focus.operationId !== acknowledgement.operationId || !acknowledgement.sessionId || JSON.stringify(focus.shapeIds) !== JSON.stringify(acknowledgement.shapeIds)) throw new Error('Presentation request changed; refresh before acknowledging.');
    if (focus.shapeIds.some(id => !state.snapshot?.store?.[id])) throw new Error('Presentation shapes unavailable.');
    if (focus.operationId && !focus.assetBindings?.length) throw new Error('Original presentation asset identity is missing; locate the saved delivery again.');
    if (focus.assetBindings?.length) {
      if (JSON.stringify(focus.assetBindings) !== JSON.stringify(acknowledgement.assetBindings)) throw new Error('Presentation assets changed; refresh before acknowledging.');
      const { inspectImageFile } = await import('./image-artifacts.mjs');
      for (const binding of focus.assetBindings) {
        const shape = state.snapshot.store[binding.shapeId], asset = state.snapshot.store[binding.assetId];
        if (shape?.props?.assetId !== binding.assetId || asset?.props?.src !== binding.assetUrl || asset?.meta?.localCreative?.delivery?.contentSha256 !== binding.contentSha256) throw new Error('Presentation assets changed.');
        const file = await readCowartPageAsset(args, { assetUrl: binding.assetUrl });
        if ((await inspectImageFile(file.assetPath)).sha256 !== binding.contentSha256) throw new Error('Presentation file content changed.');
      }
    }
    const previous = await readCowartPresentationState(args);
    const record = { requestId: focus.requestId, operationId: focus.operationId, sessionId: acknowledgement.sessionId, shapeIds: focus.shapeIds, assetBindings: focus.assetBindings, status: 'displayed', displayedAt: new Date().toISOString() };
    const records = [...previous.records.filter(r => !(r.requestId === record.requestId && r.sessionId === record.sessionId)), record].slice(-100);
    await transaction.writePresentationState({ version: 1, records });
    return { ok: true, presentationState: 'displayed', record };
  });
}

async function saveCowartCanvasSnapshotUnlocked(args = {}, snapshot) {
  const { sanitizeCanvasSnapshotForTldraw } = await import("../../src/canvasSnapshot.js");
  const sanitized = sanitizeCanvasSnapshotForTldraw(snapshot);
  if (!sanitized.snapshot) {
    return {
      ok: false,
      storage: "invalid",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
    };
  }

  const previous = await loadStoredCanvasSnapshot(args);
  if (args.protectPageRecords) {
    const missingPages = Object.values(previous.snapshot?.store ?? {})
      .filter(record => record.typeName === "page" && !sanitized.snapshot.store[record.id])
      .map(record => ({ id: record.id, name: record.name }));
    if (missingPages.length) return {
      ok: false,
      storage: "blocked-destructive-page-loss",
      paths: [],
      blockedPageLosses: missingPages,
      message: "本次保存缺少本机已有页面，已暂停以避免丢失内容。当前修改仍保留，请先导出备份再刷新。",
    };
  }
  const imageLosses = await getUnacknowledgedImageLosses(args, previous.snapshot, sanitized.snapshot);
  if (imageLosses.length > 0) {
    return {
      ok: false,
      storage: "blocked-destructive-image-loss",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
      blockedImageLosses: imageLosses,
      message: `Cowart refused to save because ${imageLosses.length} existing image shape(s) disappeared without a user delete confirmation.`,
    };
  }

  const result = await saveStoredCanvasSnapshot(args, sanitized.snapshot);
  return {
    ok: true,
    ...result,
    skippedRecords: sanitized.skippedRecords,
  };
}

async function saveCowartCanvasPageSnapshotUnlocked(args, snapshot, pageId, options = {}) {
  const { sanitizeCanvasSnapshotForTldraw } = await import("../../src/canvasSnapshot.js");
  const sanitized = sanitizeCanvasSnapshotForTldraw(snapshot);
  if (!sanitized.snapshot) {
    return {
      ok: false,
      storage: "invalid",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
    };
  }
  const requiredRecordIds = Array.isArray(options.requiredRecordIds) ? options.requiredRecordIds : [];
  const missingRequiredRecordIds = requiredRecordIds.filter((id) => !sanitized.snapshot.store[id]);
  if (missingRequiredRecordIds.length > 0) {
    return {
      ok: false,
      storage: "invalid",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
      missingRequiredRecordIds,
      message: `Canvas validation rejected ${missingRequiredRecordIds.length} required batch record(s).`,
    };
  }

  const page = sanitized.snapshot.store[pageId];
  if (page?.typeName !== "page") {
    return {
      ok: false,
      storage: "invalid",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
      message: `Canvas page not found: ${pageId}`,
    };
  }
  const previous = await loadStoredCanvasSnapshot(args);
  const imageLosses = await getUnacknowledgedImageLosses(args, previous.snapshot, sanitized.snapshot);
  if (imageLosses.length > 0) {
    return {
      ok: false,
      storage: "blocked-destructive-image-loss",
      paths: [],
      skippedRecords: sanitized.skippedRecords,
      blockedImageLosses: imageLosses,
      message: `Cowart refused to save because ${imageLosses.length} existing image shape(s) disappeared without a user delete confirmation.`,
    };
  }

  if (previous.storage === "per-page") {
    const filePath = pageFilePath(args, pageId);
    const localized = await localizePageAssets(args, snapshotForPage(sanitized.snapshot, page), pageId);
    await writeJsonAtomic(filePath, localized);
    return {
      ok: true,
      storage: "per-page",
      paths: [filePath],
      skippedRecords: sanitized.skippedRecords,
    };
  }
  if (previous.storage === "legacy-single-file") {
    await writeJsonAtomic(canvasFile(args), sanitized.snapshot);
    return {
      ok: true,
      storage: "legacy-single-file",
      paths: [canvasFile(args)],
      skippedRecords: sanitized.skippedRecords,
    };
  }
  return {
    ok: false,
    storage: "empty",
    paths: [],
    skippedRecords: sanitized.skippedRecords,
    message: "No saved canvas exists. Open and save the canvas before inserting a batch.",
  };
}

export async function withCowartCanvasTransaction(args = {}, operation) {
  if (typeof operation !== "function") throw new Error("canvas transaction operation is required.");
  const scope = resolveCowartScope(args);
  assertCowartScopeWritable(scope);
  const activeTransaction = canvasTransactionStorage.getStore();
  if (activeTransaction?.active) {
    if (activeTransaction.scopeKey !== scope.scopeKey) {
      throw new CowartStorageError(
        COWART_STORAGE_ERROR_CODES.CROSS_SCOPE_TRANSACTION,
        `Cowart transaction for ${activeTransaction.scopeKey} cannot write to ${scope.scopeKey}. Start a separate transaction after the current one finishes.`,
      );
    }
    return operation(activeTransaction.transaction);
  }

  const canvasDir = scope.canvasDir;
  await mkdir(canvasDir, { recursive: true });
  let release;
  try {
    release = await properLockfile.lock(canvasDir, {
      lockfilePath: join(canvasDir, ".cowart-canvas.lock"),
      realpath: false,
      stale: CANVAS_LOCK_STALE_MS,
      update: 2_000,
      retries: {
        retries: 8,
        factor: 1.2,
        minTimeout: 25,
        maxTimeout: 100,
        randomize: false,
      },
    });
  } catch (error) {
    if (error?.code === "ELOCKED") {
      throw new CowartStorageError(
        COWART_STORAGE_ERROR_CODES.WRITE_BUSY,
        `Cowart storage is busy for ${canvasDir}. Retry after the current write finishes.`,
        { cause: error },
      );
    }
    throw error;
  }

  try {
    await recoverDirtyContentRevision(args);
  } catch (recoveryError) {
    try {
      await release();
    } catch (releaseError) {
      appendSuppressedError(recoveryError, releaseError);
    }
    throw recoveryError;
  }

  const scopedArgs = (overrides = {}) => {
    const nextArgs = { ...args, ...overrides };
    const nextScope = resolveCowartScope(nextArgs);
    if (nextScope.scopeKey !== scope.scopeKey) {
      throw new CowartStorageError(
        COWART_STORAGE_ERROR_CODES.CROSS_SCOPE_TRANSACTION,
        `Cowart transaction for ${scope.scopeKey} cannot write to ${nextScope.scopeKey}.`,
      );
    }
    return nextArgs;
  };
  const transactionContext = {
    active: true,
    scopeKey: scope.scopeKey,
    transaction: null,
    pendingOperations: new Set(),
    pendingFailures: [],
    nextOperationIndex: 0,
    contentPreparationPromise: null,
    contentDirtyCreated: false,
    contentChanged: false,
    contentResults: [],
  };
  const assertTransactionActive = () => {
    if (transactionContext.active) return;
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.TRANSACTION_CLOSED,
      `Cowart transaction for ${scope.scopeKey} has already finished. Start a new transaction for another write.`,
    );
  };
  const prepareContentMutation = async () => {
    if (!transactionContext.contentPreparationPromise) {
      transactionContext.contentPreparationPromise = createContentDirtyMarker(args)
        .then(() => {
          transactionContext.contentDirtyCreated = true;
        });
    }
    await transactionContext.contentPreparationPromise;
  };
  const trackCapability = (operation, { content = false } = {}) => {
    assertTransactionActive();
    const operationIndex = transactionContext.nextOperationIndex;
    transactionContext.nextOperationIndex += 1;
    let operationPromise;
    try {
      operationPromise = Promise.resolve().then(async () => {
        if (content) await prepareContentMutation();
        const result = await operation();
        if (content && result?.ok !== false) {
          transactionContext.contentChanged = true;
          if (result && typeof result === "object") {
            transactionContext.contentResults.push(result);
          }
        }
        return result;
      });
    } catch (error) {
      operationPromise = Promise.reject(error);
    }
    let trackedPromise;
    trackedPromise = operationPromise
      .then(
        () => undefined,
        (error) => {
          transactionContext.pendingFailures.push({ index: operationIndex, error });
        },
      )
      .finally(() => {
        transactionContext.pendingOperations.delete(trackedPromise);
      });
    transactionContext.pendingOperations.add(trackedPromise);
    return operationPromise;
  };
  const drainPendingOperations = async () => {
    while (transactionContext.pendingOperations.size > 0) {
      await Promise.all([...transactionContext.pendingOperations]);
    }
  };
  const transaction = {
    scope,
    readCanvasState: (options = {}) => trackCapability(
      () => readCowartCanvasState(args, options),
    ),
    saveCanvasSnapshot: (snapshot, overrides = {}) => trackCapability(
      () => saveCowartCanvasSnapshotUnlocked(scopedArgs(overrides), snapshot),
      { content: true },
    ),
    saveCanvasPageSnapshot: (snapshot, pageId, options = {}) => trackCapability(
      () => saveCowartCanvasPageSnapshotUnlocked(args, snapshot, pageId, options),
      { content: true },
    ),
    writePageAsset: (options = {}) => trackCapability(
      () => writeCowartPageAssetUnlocked(args, options),
    ),
    writeFocusRequest: (focusRequest) => trackCapability(
      () => writeCowartFocusRequestUnlocked(args, focusRequest),
      { content: true },
    ),
    writeSelectionState: (selection) => trackCapability(
      () => writeCowartSelectionStateUnlocked(args, selection),
    ),
    writeViewState: (viewState) => trackCapability(
      () => writeCowartViewStateUnlocked(args, viewState),
    ),
    writePresentationState: (value) => trackCapability(
      () => writeJsonAtomic(join(resolveCanvasDir(args), 'local-creative-presentation.json'), value),
    ),
  };
  transactionContext.transaction = transaction;
  let operationResult;
  let primaryError;
  let hasPrimaryError = false;
  try {
    try {
      operationResult = await canvasTransactionStorage.run(
        transactionContext,
        () => operation(transaction),
      );
    } catch (error) {
      primaryError = error;
      hasPrimaryError = true;
    }
    try {
      await drainPendingOperations();
    } catch (error) {
      if (hasPrimaryError) {
        appendSuppressedError(primaryError, error);
      } else {
        primaryError = error;
        hasPrimaryError = true;
      }
    }
    if (!hasPrimaryError && transactionContext.pendingFailures.length > 0) {
      transactionContext.pendingFailures.sort((a, b) => a.index - b.index);
      primaryError = transactionContext.pendingFailures[0].error;
      hasPrimaryError = true;
    }
    if (!hasPrimaryError && transactionContext.contentDirtyCreated) {
      try {
        const committedRevision = transactionContext.contentChanged
          ? await bumpStoredContentRevision(args)
          : await readStoredContentRevision(args);
        if (transactionContext.contentChanged) {
          for (const result of transactionContext.contentResults) {
            result.revision = committedRevision.revision;
          }
        }
        await clearContentDirtyMarker(args);
      } catch (error) {
        primaryError = error;
        hasPrimaryError = true;
      }
    }
  } finally {
    transactionContext.active = false;
    try {
      await release();
    } catch (releaseError) {
      if (hasPrimaryError) {
        appendSuppressedError(primaryError, releaseError);
      } else {
        primaryError = releaseError;
        hasPrimaryError = true;
      }
    }
  }
  if (hasPrimaryError) throw primaryError;
  return operationResult;
}

export async function saveCowartCanvasSnapshot(args = {}, snapshot) {
  return withCowartCanvasTransaction(
    args,
    ({ saveCanvasSnapshot }) => saveCanvasSnapshot(snapshot),
  );
}

export async function readCowartSelectionState(args = {}) {
  const selectionFile = resolveSelectionFile(args);
  try {
    const selection = await readJsonFile(selectionFile);
    if (!isSelectionState(selection)) {
      throw new Error(`Invalid selection state in ${selectionFile}`);
    }
    return { selection, selectionFile };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return {
        selection: { selectedShapes: [], updatedAt: null },
        selectionFile,
      };
    }
    throw error;
  }
}

async function writeCowartSelectionStateUnlocked(args = {}, selection) {
  if (!isSelectionState(selection)) {
    throw new Error("Expected a Cowart selection state.");
  }
  const selectionFile = resolveSelectionFile(args);
  const payload = {
    ...selection,
    updatedAt: selection.updatedAt ?? new Date().toISOString(),
  };
  await writeJsonAtomic(selectionFile, payload);
  return { ok: true, path: selectionFile, selection: payload };
}

export async function writeCowartSelectionState(args = {}, selection) {
  return withCowartCanvasTransaction(
    args,
    ({ writeSelectionState }) => writeSelectionState(selection),
  );
}

export async function readCowartViewState(args = {}) {
  const viewStateFile = resolveViewStateFile(args);
  try {
    const viewState = await readJsonFile(viewStateFile);
    return { viewState: isViewState(viewState) ? viewState : defaultViewState(), viewStateFile };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { viewState: defaultViewState(), viewStateFile };
    }
    throw error;
  }
}

async function writeCowartViewStateUnlocked(args = {}, viewState) {
  if (!isViewState(viewState)) {
    throw new Error("Expected a Cowart view state.");
  }
  const viewStateFile = resolveViewStateFile(args);
  const payload = {
    ...viewState,
    updatedAt: viewState.updatedAt ?? new Date().toISOString(),
  };
  await writeJsonAtomic(viewStateFile, payload);
  return { ok: true, path: viewStateFile, viewState: payload };
}

export async function writeCowartViewState(args = {}, viewState) {
  return withCowartCanvasTransaction(
    args,
    ({ writeViewState }) => writeViewState(viewState),
  );
}
