import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { withCowartCanvasTransaction } from "./canvas-storage.mjs";
import {
  CowartStorageError,
  COWART_STORAGE_ERROR_CODES,
  resolveCowartScope,
} from "./plugin-root.mjs";

const PROJECT_LIBRARY_SCHEMA_VERSION = 1;
const REFERENCE_ROLES = new Set([
  "subject",
  "style",
  "composition",
  "palette",
  "edit-source",
  "mask",
]);
const REFERENCE_STRENGTHS = new Set(["strict", "guided", "inspiration"]);
const SAFE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const PRODUCT_IMAGE_EXTENSIONS = new Set([".apng", ".avif", ".gif", ".jpeg", ".jpg", ".png", ".svg", ".webp"]);
const PRODUCT_PREVIEW_EXTENSIONS = new Set([".apng", ".avif", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);
const PRODUCT_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
const PRODUCT_MASTER_WIDGET_MAX_BYTES = 5 * 1024 * 1024;
const PRODUCT_WIDGET_READ_CHUNK_BYTES = 64 * 1024;
const PRODUCT_WIDGET_READ_ERROR_CODE = "COWART_PRODUCT_READ_FAILED";
const PRODUCT_PREVIEW_MIME_TYPES = new Map([
  [".apng", "image/apng"],
  [".avif", "image/avif"],
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

function requiredString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is required.`);
  }
  return value.trim();
}

function optionalString(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function safeId(value, label) {
  const id = requiredString(value, label);
  if (!SAFE_ID_PATTERN.test(id)) {
    throw new Error(`${label} must use lowercase letters, numbers, and hyphens.`);
  }
  return id;
}

function safeProductAssetPath(value, productId, label) {
  const path = requiredString(value, label);
  const expectedPrefix = `product-masters/${productId}/assets/`;
  const hasUnsafeSegment = path.split("/").some((segment) => segment === "." || segment === "..");
  if (
    path.startsWith("/") ||
    /^[a-zA-Z]:/.test(path) ||
    path.includes("\\") ||
    hasUnsafeSegment ||
    !path.startsWith(expectedPrefix) ||
    path === expectedPrefix
  ) {
    throw new Error(`${label} must stay inside ${expectedPrefix}.`);
  }
  return path;
}

function isStrictChildPath(parent, child) {
  const relativePath = relative(parent, child);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

function validateReference(reference, label, productId) {
  const role = requiredString(reference?.role, `${label}.role`);
  const strength = requiredString(reference?.strength, `${label}.strength`);
  if (!REFERENCE_ROLES.has(role)) throw new Error(`${label}.role is not supported.`);
  if (!REFERENCE_STRENGTHS.has(strength)) throw new Error(`${label}.strength is not supported.`);
  return {
    ...reference,
    id: safeId(reference?.id, `${label}.id`),
    path: safeProductAssetPath(reference?.path, productId, `${label}.path`),
    role,
    strength,
  };
}

export function validateProductMaster(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("product master must be an object.");
  }
  if (input.schemaVersion > PROJECT_LIBRARY_SCHEMA_VERSION) {
    throw new Error(
      `product master schema version ${input.schemaVersion} is newer than supported version ${PROJECT_LIBRARY_SCHEMA_VERSION}.`,
    );
  }
  if (
    input.schemaVersion !== undefined &&
    input.schemaVersion !== PROJECT_LIBRARY_SCHEMA_VERSION
  ) {
    throw new Error(`product master schema version must be ${PROJECT_LIBRARY_SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(input.variants) || input.variants.length === 0) {
    throw new Error("product master must include at least one variant.");
  }
  if (input.preserveFeatures !== undefined && !Array.isArray(input.preserveFeatures)) {
    throw new Error("preserveFeatures must be an array.");
  }
  const productId = safeId(input.id, "product master id");

  const variants = input.variants.map((variant, variantIndex) => {
    if (!Array.isArray(variant?.references) || variant.references.length === 0) {
      throw new Error(`variants[${variantIndex}] must include at least one reference.`);
    }
    const references = variant.references.map((reference, referenceIndex) =>
      validateReference(reference, `variants[${variantIndex}].references[${referenceIndex}]`, productId),
    );
    const referenceIds = references.map((reference) => reference.id);
    if (new Set(referenceIds).size !== referenceIds.length) {
      throw new Error(`variants[${variantIndex}] reference ids must be unique.`);
    }
    return {
      ...variant,
      id: safeId(variant.id, `variants[${variantIndex}].id`),
      name: requiredString(variant.name, `variants[${variantIndex}].name`),
      references,
    };
  });

  const variantIds = variants.map((variant) => variant.id);
  if (new Set(variantIds).size !== variantIds.length) {
    throw new Error("product master variant ids must be unique.");
  }
  const defaultVariantId = safeId(input.defaultVariantId, "defaultVariantId");
  if (!variantIds.includes(defaultVariantId)) {
    throw new Error("defaultVariantId must match an existing variant.");
  }

  const product = {
    ...input,
    schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
    id: productId,
    name: requiredString(input.name, "product master name"),
    defaultVariantId,
    preserveFeatures: Array.isArray(input.preserveFeatures)
      ? input.preserveFeatures.map((feature, index) => requiredString(feature, `preserveFeatures[${index}]`))
      : [],
    variants,
  };
  if (input.createdAt !== undefined) {
    product.createdAt = optionalString(input.createdAt, "product master createdAt");
  }
  if (input.updatedAt !== undefined) {
    product.updatedAt = optionalString(input.updatedAt, "product master updatedAt");
  }
  return product;
}

function validateStoredProductMaster(input) {
  const product = validateProductMaster(input);
  return {
    ...product,
    createdAt: requiredString(product.createdAt, "stored product master createdAt"),
    updatedAt: requiredString(product.updatedAt, "stored product master updatedAt"),
  };
}

function mergeReferences(existingReferences = [], incomingReferences = []) {
  return incomingReferences.map((incomingReference) => ({
    ...(existingReferences.find((reference) => reference?.id === incomingReference.id) || {}),
    ...incomingReference,
  }));
}

function mergeVariants(existingVariants = [], incomingVariants = []) {
  return incomingVariants.map((incomingVariant) => {
    const existingVariant = existingVariants.find((variant) => variant?.id === incomingVariant.id);
    return {
      ...(existingVariant || {}),
      ...incomingVariant,
      references: mergeReferences(existingVariant?.references, incomingVariant.references),
    };
  });
}

function mergeProductMaster(existingProduct, rawInput, normalizedInput) {
  const merged = {
    ...(existingProduct || {}),
    ...normalizedInput,
    variants: mergeVariants(existingProduct?.variants, normalizedInput.variants),
  };
  if (
    existingProduct &&
    !Object.prototype.hasOwnProperty.call(rawInput, "preserveFeatures")
  ) {
    merged.preserveFeatures = existingProduct.preserveFeatures;
  }
  return validateProductMaster(merged);
}

function defaultProjectLibrary() {
  return {
    schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
    productMasters: [],
  };
}

function validateProjectLibrary(library) {
  if (!library || typeof library !== "object" || Array.isArray(library)) {
    throw new Error("project library must be an object.");
  }
  if (library.schemaVersion > PROJECT_LIBRARY_SCHEMA_VERSION) {
    throw new Error(
      `project library schema version ${library.schemaVersion} is newer than supported version ${PROJECT_LIBRARY_SCHEMA_VERSION}.`,
    );
  }
  if (library.schemaVersion !== PROJECT_LIBRARY_SCHEMA_VERSION) {
    throw new Error(`project library schema version must be ${PROJECT_LIBRARY_SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(library.productMasters)) {
    throw new Error("project library productMasters must be an array.");
  }
  const productMasters = library.productMasters.map((entry, index) => {
    if (!Number.isSafeInteger(entry?.variantCount) || entry.variantCount <= 0) {
      throw new Error(`productMasters[${index}].variantCount must be a positive integer.`);
    }
    return {
      ...entry,
      id: safeId(entry.id, `productMasters[${index}].id`),
      name: requiredString(entry.name, `productMasters[${index}].name`),
      defaultVariantId: safeId(entry.defaultVariantId, `productMasters[${index}].defaultVariantId`),
      updatedAt: requiredString(entry.updatedAt, `productMasters[${index}].updatedAt`),
    };
  });
  const ids = productMasters.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error("product master index ids must be unique.");
  }
  return { ...library, productMasters };
}

export function resolveProjectLibraryPath(args = {}) {
  return join(resolveCowartScope(args).canvasDir, "project.json");
}

function productMasterIndexEntry(product) {
  return {
    id: product.id,
    name: product.name,
    defaultVariantId: product.defaultVariantId,
    variantCount: product.variants.length,
    updatedAt: product.updatedAt,
  };
}

async function recoverProductMasterIndex(canvasDir, library) {
  const mastersDir = join(canvasDir, "product-masters");
  let fileNames;
  try {
    fileNames = (await readdir(mastersDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (error?.code === "ENOENT") return { library, recovered: false };
    throw error;
  }

  const productMasters = [...library.productMasters];
  let recovered = false;
  for (const fileName of fileNames) {
    const product = validateStoredProductMaster(
      JSON.parse(await readFile(join(mastersDir, fileName), "utf8")),
    );
    if (fileName !== `${product.id}.json`) {
      throw new Error(`product master file name must match its id: ${fileName}`);
    }
    const entry = productMasterIndexEntry(product);
    const existingIndex = productMasters.findIndex((candidate) => candidate?.id === product.id);
    if (existingIndex === -1) {
      productMasters.push(entry);
      recovered = true;
    } else if (
      Object.entries(entry).some(
        ([key, value]) => productMasters[existingIndex]?.[key] !== value,
      )
    ) {
      productMasters[existingIndex] = {
        ...productMasters[existingIndex],
        ...entry,
      };
      recovered = true;
    }
  }

  return {
    library: recovered ? { ...library, productMasters } : library,
    recovered,
  };
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export async function readProjectLibrary(args = {}) {
  const path = resolveProjectLibraryPath(args);

  try {
    const library = validateProjectLibrary(JSON.parse(await readFile(path, "utf8")));
    const recovered = await recoverProductMasterIndex(dirname(path), library);
    return {
      library: validateProjectLibrary(recovered.library),
      path,
      storage: recovered.recovered ? "recovered" : "project",
    };
  } catch (error) {
    if (error?.code === "ENOENT") {
      const recovered = await recoverProductMasterIndex(dirname(path), defaultProjectLibrary());
      return {
        library: validateProjectLibrary(recovered.library),
        path,
        storage: recovered.recovered ? "recovered" : "empty",
      };
    }
    throw error;
  }
}

export async function listProductMasters(args = {}) {
  const result = await readProjectLibrary(args);
  return {
    productMasters: result.library.productMasters,
    path: result.path,
    storage: result.storage,
  };
}

export async function getProductMaster(args = {}, productId) {
  const id = safeId(productId, "product master id");
  const canvasDir = dirname(resolveProjectLibraryPath(args));
  const path = join(canvasDir, "product-masters", `${id}.json`);
  try {
    return {
      productMaster: validateStoredProductMaster(JSON.parse(await readFile(path, "utf8"))),
      path,
    };
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`product master not found: ${id}`);
    throw error;
  }
}

function widgetOptionalString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function widgetSafeString(value) {
  const text = widgetOptionalString(value);
  if (
    !text ||
    text.includes("/") ||
    text.includes("\\") ||
    /^file:/i.test(text)
  ) {
    return null;
  }
  return text;
}

function widgetOptionalFileName(value) {
  const text = widgetOptionalString(value);
  return text ? text.replaceAll("\\", "/").split("/").at(-1) || null : null;
}

function productMasterWidgetProjection(product) {
  return {
    schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
    id: product.id,
    name: widgetSafeString(product.name) || product.id,
    defaultVariantId: product.defaultVariantId,
    preserveFeatures: product.preserveFeatures.map(widgetSafeString).filter(Boolean),
    variants: product.variants.map((variant) => ({
      id: variant.id,
      name: widgetSafeString(variant.name) || variant.id,
      references: variant.references.map((reference) => {
        const label = widgetSafeString(reference.label);
        const originalFileName = widgetOptionalFileName(reference.originalFileName);
        return {
          id: reference.id,
          ...(label ? { label } : {}),
          role: reference.role,
          strength: reference.strength,
          ...(originalFileName ? { originalFileName } : {}),
          previewAvailable: PRODUCT_PREVIEW_EXTENSIONS.has(extname(reference.path).toLowerCase()),
        };
      }),
    })),
    createdAt: widgetSafeString(product.createdAt),
    updatedAt: widgetSafeString(product.updatedAt),
  };
}

function productWidgetReadFailure() {
  return new CowartStorageError(
    PRODUCT_WIDGET_READ_ERROR_CODE,
    "Product data is unavailable.",
    { httpStatus: 500, retryable: false },
  );
}

function safeProductScopeFailure(error, scopeLabel) {
  const messages = {
    [COWART_STORAGE_ERROR_CODES.PROJECT_SCOPE_REQUIRED]: `${scopeLabel} scope is required.`,
    [COWART_STORAGE_ERROR_CODES.SCOPE_MISMATCH]: `${scopeLabel} scope is invalid.`,
    [COWART_STORAGE_ERROR_CODES.INVALID_ACCESS_MODE]: `${scopeLabel} access mode is invalid.`,
  };
  const message = messages[error?.code];
  if (!message) return null;
  return new CowartStorageError(error.code, message, {
    httpStatus: error.httpStatus,
    retryable: error.retryable,
  });
}

function isSafeProductMasterNotFoundError(error) {
  const prefix = "product master not found: ";
  return (
    typeof error?.message === "string" &&
    error.message.startsWith(prefix) &&
    SAFE_ID_PATTERN.test(error.message.slice(prefix.length))
  );
}

function isSafeProductWidgetBusinessError(error) {
  if (isSafeProductMasterNotFoundError(error)) return true;
  if (
    error?.message === "Product reference preview format is not supported." ||
    error?.message === "Product reference preview is too large."
  ) {
    return true;
  }
  for (const prefix of ["product variant not found: ", "product reference not found: "]) {
    if (
      typeof error?.message === "string" &&
      error.message.startsWith(prefix) &&
      SAFE_ID_PATTERN.test(error.message.slice(prefix.length))
    ) {
      return true;
    }
  }
  return false;
}

async function withSafeProductWidgetRead(args, operation, scopeLabel) {
  try {
    return await operation();
  } catch (error) {
    const scopeFailure = safeProductScopeFailure(error, scopeLabel);
    if (scopeFailure) throw scopeFailure;
    if (error?.code === PRODUCT_WIDGET_READ_ERROR_CODE || isSafeProductWidgetBusinessError(error)) {
      throw error;
    }
    throw productWidgetReadFailure();
  }
}

function sameFileIdentity(first, second) {
  return first.dev === second.dev && first.ino === second.ino;
}

function sameFileSnapshot(first, second) {
  return (
    sameFileIdentity(first, second) &&
    first.size === second.size &&
    first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs
  );
}

async function openTrustedWidgetDirectory(logicalPath, expectedCanonicalPath) {
  const pathInfo = await lstat(logicalPath);
  if (pathInfo.isSymbolicLink() || !pathInfo.isDirectory()) throw productWidgetReadFailure();
  const canonicalPath = await realpath(logicalPath);
  if (canonicalPath !== expectedCanonicalPath) throw productWidgetReadFailure();
  const flags = fsConstants.O_RDONLY |
    (fsConstants.O_DIRECTORY || 0) |
    (fsConstants.O_NOFOLLOW || 0);
  const handle = await open(logicalPath, flags);
  try {
    const identity = await handle.stat({ bigint: true });
    const pathIdentity = await stat(logicalPath, { bigint: true });
    if (!identity.isDirectory() || !sameFileIdentity(identity, pathIdentity)) {
      throw productWidgetReadFailure();
    }
    return { logicalPath, canonicalPath, handle, identity };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

async function verifyTrustedWidgetDirectory(directory) {
  const pathInfo = await lstat(directory.logicalPath);
  if (pathInfo.isSymbolicLink() || !pathInfo.isDirectory()) throw productWidgetReadFailure();
  const [canonicalPath, pathIdentity, handleIdentity] = await Promise.all([
    realpath(directory.logicalPath),
    stat(directory.logicalPath, { bigint: true }),
    directory.handle.stat({ bigint: true }),
  ]);
  if (
    canonicalPath !== directory.canonicalPath ||
    !sameFileIdentity(directory.identity, pathIdentity) ||
    !sameFileIdentity(directory.identity, handleIdentity)
  ) {
    throw productWidgetReadFailure();
  }
}

async function openProductWidgetRoot(args) {
  const canvasDir = dirname(resolveProjectLibraryPath(args));
  let canonicalCanvasDir;
  try {
    canonicalCanvasDir = await realpath(canvasDir);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const directories = [];
  try {
    directories.push(await openTrustedWidgetDirectory(canonicalCanvasDir, canonicalCanvasDir));
    const productMastersDir = join(canvasDir, "product-masters");
    let productMastersInfo;
    try {
      productMastersInfo = await lstat(productMastersDir);
    } catch (error) {
      if (error?.code === "ENOENT") {
        await Promise.allSettled(directories.map(({ handle }) => handle.close()));
        return null;
      }
      throw error;
    }
    if (productMastersInfo.isSymbolicLink() || !productMastersInfo.isDirectory()) {
      throw productWidgetReadFailure();
    }
    let canonicalProductMastersDir;
    canonicalProductMastersDir = await realpath(productMastersDir);
    if (canonicalProductMastersDir !== join(canonicalCanvasDir, "product-masters")) {
      throw productWidgetReadFailure();
    }
    directories.push(
      await openTrustedWidgetDirectory(productMastersDir, canonicalProductMastersDir),
    );
    return {
      canvasDir,
      canonicalCanvasDir,
      productMastersDir,
      canonicalProductMastersDir,
      directories,
    };
  } catch (error) {
    await Promise.allSettled(directories.map(({ handle }) => handle.close()));
    throw error;
  }
}

async function closeProductWidgetRoot(root) {
  if (!root) return;
  await Promise.allSettled([...root.directories].reverse().map(({ handle }) => handle.close()));
}

async function verifyProductWidgetRoot(root) {
  if (await realpath(root.canvasDir) !== root.canonicalCanvasDir) {
    throw productWidgetReadFailure();
  }
  for (const directory of root.directories) {
    await verifyTrustedWidgetDirectory(directory);
  }
}

async function addTrustedProductWidgetDirectory(root, logicalPath, expectedCanonicalPath) {
  const directory = await openTrustedWidgetDirectory(logicalPath, expectedCanonicalPath);
  root.directories.push(directory);
  return directory;
}

async function readBoundedFileHandle(handle, maxBytes) {
  const chunks = [];
  let total = 0;
  let position = 0;
  const limit = maxBytes + 1;
  while (total < limit) {
    const buffer = Buffer.allocUnsafe(
      Math.min(PRODUCT_WIDGET_READ_CHUNK_BYTES, limit - total),
    );
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    chunks.push(buffer.subarray(0, bytesRead));
    total += bytesRead;
    position += bytesRead;
  }
  return Buffer.concat(chunks, total);
}

async function verifyTrustedWidgetFilePath({
  filePath,
  canonicalFilePath,
  canonicalParentDir,
  fileIdentity,
}) {
  const pathInfo = await lstat(filePath);
  if (pathInfo.isSymbolicLink() || !pathInfo.isFile()) throw productWidgetReadFailure();
  const [currentCanonicalPath, pathIdentity] = await Promise.all([
    realpath(filePath),
    stat(filePath, { bigint: true }),
  ]);
  if (
    currentCanonicalPath !== canonicalFilePath ||
    dirname(currentCanonicalPath) !== canonicalParentDir ||
    !sameFileIdentity(fileIdentity, pathIdentity)
  ) {
    throw productWidgetReadFailure();
  }
}

async function readTrustedProductWidgetFile({
  root,
  filePath,
  canonicalParentDir,
  maxBytes,
  checkpoint,
  kind,
  notFoundError,
  tooLargeError,
}) {
  let pathInfo;
  try {
    pathInfo = await lstat(filePath);
  } catch (error) {
    if (error?.code === "ENOENT" && notFoundError) throw notFoundError;
    throw error;
  }
  if (pathInfo.isSymbolicLink() || !pathInfo.isFile()) throw productWidgetReadFailure();
  const canonicalFilePath = await realpath(filePath);
  if (dirname(canonicalFilePath) !== canonicalParentDir) throw productWidgetReadFailure();
  const beforePathIdentity = await stat(filePath, { bigint: true });
  const fileHandle = await open(
    filePath,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0),
  );
  try {
    const beforeFdIdentity = await fileHandle.stat({ bigint: true });
    if (!beforeFdIdentity.isFile() || !sameFileIdentity(beforePathIdentity, beforeFdIdentity)) {
      throw productWidgetReadFailure();
    }
    await checkpoint(`${kind}:after-open`);
    await verifyProductWidgetRoot(root);
    await verifyTrustedWidgetFilePath({
      filePath,
      canonicalFilePath,
      canonicalParentDir,
      fileIdentity: beforeFdIdentity,
    });
    const stableBeforeRead = await fileHandle.stat({ bigint: true });
    if (stableBeforeRead.size > BigInt(maxBytes)) throw tooLargeError();
    await checkpoint(`${kind}:after-stat`);
    const bytes = await readBoundedFileHandle(fileHandle, maxBytes);
    if (bytes.byteLength > maxBytes) throw tooLargeError();
    await checkpoint(`${kind}:after-read`);
    const afterFdIdentity = await fileHandle.stat({ bigint: true });
    if (
      !sameFileSnapshot(stableBeforeRead, afterFdIdentity) ||
      BigInt(bytes.byteLength) !== afterFdIdentity.size
    ) {
      throw productWidgetReadFailure();
    }
    await verifyProductWidgetRoot(root);
    await verifyTrustedWidgetFilePath({
      filePath,
      canonicalFilePath,
      canonicalParentDir,
      fileIdentity: afterFdIdentity,
    });
    return bytes;
  } finally {
    await fileHandle.close().catch(() => {});
  }
}

async function readStoredProductMasterForWidget(context, args, productId, { catalog = false } = {}) {
  const id = safeId(productId, "product master id");
  const root = await openProductWidgetRoot(args);
  if (!root) throw new Error(`product master not found: ${id}`);
  try {
    const bytes = await readTrustedProductWidgetFile({
      root,
      filePath: join(root.productMastersDir, `${id}.json`),
      canonicalParentDir: root.canonicalProductMastersDir,
      maxBytes: PRODUCT_MASTER_WIDGET_MAX_BYTES,
      checkpoint: context.checkpoint,
      kind: "master",
      notFoundError: catalog ? null : new Error(`product master not found: ${id}`),
      tooLargeError: productWidgetReadFailure,
    });
    const productMaster = validateStoredProductMaster(JSON.parse(bytes.toString("utf8")));
    if (productMaster.id !== id) throw productWidgetReadFailure();
    return productMaster;
  } finally {
    await closeProductWidgetRoot(root);
  }
}

async function getProductMasterForWidgetInternal(context, args = {}, productId) {
  return withSafeProductWidgetRead(args, async () => ({
    schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
    product: productMasterWidgetProjection(
      await readStoredProductMasterForWidget(context, args, productId),
    ),
  }), "Product workspace");
}

async function listProductMasterCatalogInternal(context, args = {}) {
  return withSafeProductWidgetRead(args, async () => {
    const root = await openProductWidgetRoot(args);
    if (!root) {
      return { schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION, storage: "empty", products: [] };
    }
    let ids;
    try {
      const entries = await readdir(root.productMastersDir, { withFileTypes: true });
      await context.checkpoint("catalog:after-enumerate");
      await verifyProductWidgetRoot(root);
      ids = entries
        .filter(({ name }) => name.endsWith(".json"))
        .map((entry) => {
          if (!entry.isFile()) throw productWidgetReadFailure();
          return safeId(entry.name.slice(0, -5), "product master file name");
        })
        .sort((first, second) => first.localeCompare(second));
    } finally {
      await closeProductWidgetRoot(root);
    }
    const products = [];
    for (const id of ids) {
      products.push(productMasterWidgetProjection(
        await readStoredProductMasterForWidget(context, args, id, { catalog: true }),
      ));
    }
    return {
      schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
      storage: products.length ? "project" : "empty",
      products,
    };
  }, "Product workspace");
}

function bytesStartWith(bytes, signature) {
  return (
    bytes.byteLength >= signature.length &&
    signature.every((value, index) => bytes[index] === value)
  );
}

function detectPngPreviewMimeType(bytes) {
  if (!bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return null;
  }
  let offset = 8;
  let sawHeader = false;
  let sawImageData = false;
  let sawAnimationControl = false;
  while (offset + 12 <= bytes.byteLength) {
    const dataLength = bytes.readUInt32BE(offset);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > bytes.byteLength) return null;
    const chunkType = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    if (!sawHeader) {
      if (chunkType !== "IHDR" || dataLength !== 13) return null;
      sawHeader = true;
    } else if (chunkType === "IHDR") {
      return null;
    }
    if (chunkType === "acTL") {
      if (sawImageData || sawAnimationControl || dataLength !== 8) return null;
      sawAnimationControl = true;
    }
    if (chunkType === "IDAT") sawImageData = true;
    if (chunkType === "IEND") {
      if (dataLength !== 0 || !sawImageData || chunkEnd !== bytes.byteLength) return null;
      return sawAnimationControl ? "image/apng" : "image/png";
    }
    offset = chunkEnd;
  }
  return null;
}

function detectProductPreviewMimeType(bytes) {
  const pngMimeType = detectPngPreviewMimeType(bytes);
  if (pngMimeType) return pngMimeType;
  if (
    bytes.byteLength >= 4 &&
    bytesStartWith(bytes, [0xff, 0xd8]) &&
    bytes[bytes.byteLength - 2] === 0xff &&
    bytes[bytes.byteLength - 1] === 0xd9
  ) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytesStartWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP" &&
    bytes.readUInt32LE(4) + 8 === bytes.byteLength
  ) {
    return "image/webp";
  }
  if (bytes.byteLength >= 16 && bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    const boxSize = bytes.readUInt32BE(0);
    if (boxSize < 16 || boxSize > bytes.byteLength) return null;
    const majorBrand = bytes.subarray(8, 12).toString("ascii");
    if (["avif", "avis"].includes(majorBrand)) return "image/avif";
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      if (["avif", "avis"].includes(bytes.subarray(offset, offset + 4).toString("ascii"))) {
        return "image/avif";
      }
    }
  }
  if (
    bytes.byteLength >= 7 &&
    (
      bytesStartWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
      bytesStartWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    ) &&
    bytes[bytes.byteLength - 1] === 0x3b
  ) {
    return "image/gif";
  }
  return null;
}

function updateOpaquePreviewHash(hash, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(bytes.byteLength);
  hash.update(length);
  hash.update(bytes);
}

function productPreviewCacheKey({ bytes, productMaster, productMasterId, variantId, referenceId }) {
  const hash = createHash("sha256");
  for (const value of [
    "cowart-product-preview-v1",
    PROJECT_LIBRARY_SCHEMA_VERSION,
    productMasterId,
    variantId,
    referenceId,
    productMaster.updatedAt,
    bytes,
  ]) {
    updateOpaquePreviewHash(hash, value);
  }
  return `sha256:${hash.digest("hex")}`;
}

async function readProductReferencePreviewInternal(context, args = {}, selection = {}) {
  const productMasterId = safeId(selection.productMasterId, "product master id");
  const variantId = safeId(selection.variantId, "variant id");
  const referenceId = safeId(selection.referenceId, "reference id");
  return withSafeProductWidgetRead(args, async () => {
    const productMaster = await readStoredProductMasterForWidget(context, args, productMasterId);
    const variant = productMaster.variants.find((candidate) => candidate.id === variantId);
    if (!variant) throw new Error(`product variant not found: ${variantId}`);
    const reference = variant.references.find((candidate) => candidate.id === referenceId);
    if (!reference) throw new Error(`product reference not found: ${referenceId}`);
    const extension = extname(reference.path).toLowerCase();
    const expectedMimeType = PRODUCT_PREVIEW_MIME_TYPES.get(extension);
    if (!expectedMimeType) throw new Error("Product reference preview format is not supported.");
    const root = await openProductWidgetRoot(args);
    if (!root) throw productWidgetReadFailure();
    let bytes;
    try {
      const productDir = join(root.productMastersDir, productMasterId);
      const canonicalProductDir = join(root.canonicalProductMastersDir, productMasterId);
      await addTrustedProductWidgetDirectory(root, productDir, canonicalProductDir);
      const productAssetsDir = join(productDir, "assets");
      const canonicalProductAssetsDir = join(canonicalProductDir, "assets");
      await addTrustedProductWidgetDirectory(
        root,
        productAssetsDir,
        canonicalProductAssetsDir,
      );
      bytes = await readTrustedProductWidgetFile({
        root,
        filePath: join(root.canvasDir, reference.path),
        canonicalParentDir: canonicalProductAssetsDir,
        maxBytes: PRODUCT_PREVIEW_MAX_BYTES,
        checkpoint: context.checkpoint,
        kind: "preview",
        tooLargeError: () => new Error("Product reference preview is too large."),
      });
    } finally {
      await closeProductWidgetRoot(root);
    }
    const mimeType = detectProductPreviewMimeType(bytes);
    if (!mimeType || mimeType !== expectedMimeType) {
      throw new Error("Product reference preview format is not supported.");
    }
    return {
      schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
      productMasterId,
      variantId,
      referenceId,
      mimeType,
      fileSize: bytes.byteLength,
      dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
      cacheKey: productPreviewCacheKey({
        bytes,
        productMaster,
        productMasterId,
        variantId,
        referenceId,
      }),
    };
  }, "Product reference preview");
}

export function createProductWidgetReader({ checkpoint = async () => {} } = {}) {
  if (typeof checkpoint !== "function") throw new TypeError("checkpoint must be a function.");
  const context = { checkpoint };
  return Object.freeze({
    getProductMasterForWidget: (args, productId) => (
      getProductMasterForWidgetInternal(context, args, productId)
    ),
    listProductMasterCatalog: (args) => listProductMasterCatalogInternal(context, args),
    readProductReferencePreview: (args, selection) => (
      readProductReferencePreviewInternal(context, args, selection)
    ),
  });
}

const defaultProductWidgetReader = createProductWidgetReader();

export async function getProductMasterForWidget(args = {}, productId) {
  return defaultProductWidgetReader.getProductMasterForWidget(args, productId);
}

export async function listProductMasterCatalog(args = {}) {
  return defaultProductWidgetReader.listProductMasterCatalog(args);
}

export async function readProductReferencePreview(args = {}, selection = {}) {
  return defaultProductWidgetReader.readProductReferencePreview(args, selection);
}

async function saveProductMasterUnlocked(args = {}, input) {
  const product = validateProductMaster(input);
  const now = args.now === undefined
    ? new Date().toISOString()
    : optionalString(args.now, "now");
  const libraryPath = resolveProjectLibraryPath(args);
  const canvasDir = dirname(libraryPath);
  const libraryResult = await readProjectLibrary(args);
  const masterPath = join(canvasDir, "product-masters", `${product.id}.json`);
  let existingProduct = null;
  try {
    existingProduct = validateStoredProductMaster(JSON.parse(await readFile(masterPath, "utf8")));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const mergedProduct = mergeProductMaster(existingProduct, input, product);
  const savedProduct = validateStoredProductMaster({
    ...mergedProduct,
    createdAt: existingProduct?.createdAt || product.createdAt || now,
    updatedAt: now,
  });
  const indexEntry = productMasterIndexEntry(savedProduct);
  const existingIndex = libraryResult.library.productMasters.findIndex(
    (entry) => entry?.id === savedProduct.id,
  );
  const productMasters = existingIndex === -1
    ? [...libraryResult.library.productMasters, indexEntry]
    : libraryResult.library.productMasters.map((entry, index) => (
      index === existingIndex ? { ...entry, ...indexEntry } : entry
    ));

  await writeJsonAtomic(masterPath, savedProduct);
  await writeJsonAtomic(libraryResult.path, {
    ...libraryResult.library,
    schemaVersion: PROJECT_LIBRARY_SCHEMA_VERSION,
    productMasters,
  });

  return {
    libraryPath: libraryResult.path,
    masterPath,
    productMaster: savedProduct,
  };
}

export async function saveProductMaster(args = {}, input) {
  return withCowartCanvasTransaction(
    args,
    () => saveProductMasterUnlocked(args, input),
  );
}

async function saveProductMasterWithAssetsUnlocked(args = {}, input) {
  const productId = safeId(input?.id, "product master id");
  if (!Array.isArray(input?.variants) || input.variants.length === 0) {
    throw new Error("product master must include at least one variant.");
  }

  const copies = [];
  const variants = await Promise.all(input.variants.map(async (variant, variantIndex) => {
    const variantId = safeId(variant?.id, `variants[${variantIndex}].id`);
    if (!Array.isArray(variant?.references) || variant.references.length === 0) {
      throw new Error(`variants[${variantIndex}] must include at least one reference.`);
    }
    const references = await Promise.all(variant.references.map(async (reference, referenceIndex) => {
      if (reference?.sourcePath === undefined) return reference;
      const sourcePath = resolve(requiredString(
        reference.sourcePath,
        `variants[${variantIndex}].references[${referenceIndex}].sourcePath`,
      ));
      const referenceId = safeId(
        reference.id,
        `variants[${variantIndex}].references[${referenceIndex}].id`,
      );
      const extension = extname(sourcePath).toLowerCase();
      if (!PRODUCT_IMAGE_EXTENSIONS.has(extension)) {
        throw new Error(`reference source must be a supported image file: ${sourcePath}`);
      }
      let sourceStats;
      try {
        sourceStats = await stat(sourcePath);
      } catch (error) {
        if (error?.code === "ENOENT") throw new Error(`reference source image does not exist: ${sourcePath}`);
        throw error;
      }
      if (!sourceStats.isFile()) throw new Error(`reference source must be a file: ${sourcePath}`);

      const relativePath = `product-masters/${productId}/assets/${variantId}-${referenceId}-${randomUUID()}${extension}`;
      const { sourcePath: _sourcePath, ...storedReference } = reference;
      copies.push({ sourcePath, relativePath });
      return {
        ...storedReference,
        path: relativePath,
        originalFileName: storedReference.originalFileName || basename(sourcePath),
      };
    }));
    return { ...variant, references };
  }));
  const normalizedInput = { ...input, id: productId, variants };
  validateProductMaster(normalizedInput);

  const canvasDir = dirname(resolveProjectLibraryPath(args));
  const copiedPaths = [];
  try {
    for (const copy of copies) {
      const targetPath = join(canvasDir, copy.relativePath);
      await mkdir(dirname(targetPath), { recursive: true });
      await copyFile(copy.sourcePath, targetPath);
      copiedPaths.push(targetPath);
    }
    return await saveProductMasterUnlocked(args, normalizedInput);
  } catch (error) {
    await Promise.all(copiedPaths.map((path) => rm(path, { force: true })));
    throw error;
  }
}

export async function saveProductMasterWithAssets(args = {}, input) {
  return withCowartCanvasTransaction(
    args,
    () => saveProductMasterWithAssetsUnlocked(args, input),
  );
}
