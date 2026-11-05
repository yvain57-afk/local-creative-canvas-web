import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = path.resolve(MODULE_DIR, "..", "..");

export const COWART_STORAGE_ERROR_CODES = Object.freeze({
  PROJECT_SCOPE_REQUIRED: "COWART_PROJECT_SCOPE_REQUIRED",
  READ_ONLY: "COWART_READ_ONLY",
  WRITE_BUSY: "COWART_WRITE_BUSY",
  SCOPE_MISMATCH: "COWART_SCOPE_MISMATCH",
  CROSS_SCOPE_TRANSACTION: "COWART_CROSS_SCOPE_TRANSACTION",
  TRANSACTION_CLOSED: "COWART_TRANSACTION_CLOSED",
  INVALID_ACCESS_MODE: "COWART_INVALID_ACCESS_MODE",
  CONTENT_REVISION_CORRUPT: "COWART_CONTENT_REVISION_CORRUPT",
});

const ERROR_DEFAULTS = Object.freeze({
  [COWART_STORAGE_ERROR_CODES.PROJECT_SCOPE_REQUIRED]: { httpStatus: 428, retryable: false },
  [COWART_STORAGE_ERROR_CODES.READ_ONLY]: { httpStatus: 403, retryable: false },
  [COWART_STORAGE_ERROR_CODES.WRITE_BUSY]: { httpStatus: 423, retryable: true },
  [COWART_STORAGE_ERROR_CODES.SCOPE_MISMATCH]: { httpStatus: 400, retryable: false },
  [COWART_STORAGE_ERROR_CODES.CROSS_SCOPE_TRANSACTION]: { httpStatus: 400, retryable: false },
  [COWART_STORAGE_ERROR_CODES.TRANSACTION_CLOSED]: { httpStatus: 400, retryable: false },
  [COWART_STORAGE_ERROR_CODES.INVALID_ACCESS_MODE]: { httpStatus: 400, retryable: false },
  [COWART_STORAGE_ERROR_CODES.CONTENT_REVISION_CORRUPT]: { httpStatus: 500, retryable: false },
});

export class CowartStorageError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "CowartStorageError";
    this.code = code;
    this.retryable = options.retryable ?? ERROR_DEFAULTS[code]?.retryable ?? false;
    this.httpStatus = options.httpStatus ?? ERROR_DEFAULTS[code]?.httpStatus ?? 500;
  }
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function canonicalizePath(value) {
  const absolutePath = path.resolve(value);
  const unresolvedParts = [];
  let candidate = absolutePath;

  while (true) {
    try {
      return path.join(realpathSync.native(candidate), ...unresolvedParts.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = path.dirname(candidate);
      if (parent === candidate) return absolutePath;
      unresolvedParts.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

function isStrictChildPath(parent, child) {
  const relativePath = path.relative(parent, child);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}

function pathsOverlap(first, second) {
  return first === second || isStrictChildPath(first, second) || isStrictChildPath(second, first);
}

export function resolveCowartScope(args = {}, env = process.env) {
  const argsProjectDir = nonEmptyString(args.projectDir);
  const argsCanvasDir = nonEmptyString(args.canvasDir);
  const envProjectDir = nonEmptyString(env.COWART_PROJECT_DIR);
  const envCanvasDir = nonEmptyString(env.COWART_CANVAS_DIR);
  const source = argsProjectDir || argsCanvasDir
    ? "args"
    : envProjectDir || envCanvasDir
      ? "env"
      : null;

  if (!source) {
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.PROJECT_SCOPE_REQUIRED,
      "Cowart project scope is required. Pass projectDir/canvasDir or set COWART_PROJECT_DIR/COWART_CANVAS_DIR.",
    );
  }

  const rawProjectDir = source === "args" ? argsProjectDir : envProjectDir;
  const rawCanvasDir = source === "args" ? argsCanvasDir : envCanvasDir;
  const projectDir = path.resolve(rawProjectDir || path.dirname(rawCanvasDir));
  const canvasDir = path.resolve(rawCanvasDir || path.join(projectDir, "canvas"));
  const canonicalProjectDir = canonicalizePath(projectDir);
  const canonicalCanvasDir = canonicalizePath(canvasDir);

  if (!isStrictChildPath(canonicalProjectDir, canonicalCanvasDir)) {
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.SCOPE_MISMATCH,
      `Cowart canvas directory must be inside its project directory. Project: ${projectDir}; canvas: ${canvasDir}.`,
    );
  }

  const canonicalPluginRoot = canonicalizePath(env.COWART_PLUGIN_ROOT || DEFAULT_PLUGIN_ROOT);
  if (pathsOverlap(canonicalCanvasDir, canonicalPluginRoot)) {
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.SCOPE_MISMATCH,
      `Cowart canvas directory must not overlap the plugin source or cache root. Canvas: ${canvasDir}; plugin: ${canonicalPluginRoot}.`,
    );
  }

  const requestedAccessMode = nonEmptyString(env.COWART_ACCESS_MODE);
  if (requestedAccessMode && !["readwrite", "readonly"].includes(requestedAccessMode)) {
    throw new CowartStorageError(
      COWART_STORAGE_ERROR_CODES.INVALID_ACCESS_MODE,
      `COWART_ACCESS_MODE must be readwrite or readonly. Received: ${requestedAccessMode}.`,
    );
  }

  return {
    projectDir,
    canvasDir,
    accessMode: requestedAccessMode || "readwrite",
    scopeKey: canonicalCanvasDir,
    source,
  };
}

export function assertCowartScopeWritable(scope) {
  if (scope.accessMode !== "readonly") return;
  throw new CowartStorageError(
    COWART_STORAGE_ERROR_CODES.READ_ONLY,
    `Cowart storage is read-only for ${scope.canvasDir}. Set COWART_ACCESS_MODE=readwrite to allow changes.`,
  );
}

export function pluginRoot() {
  return path.resolve(process.env.COWART_PLUGIN_ROOT || DEFAULT_PLUGIN_ROOT);
}

export function pluginPath(...parts) {
  return path.join(pluginRoot(), ...parts);
}
