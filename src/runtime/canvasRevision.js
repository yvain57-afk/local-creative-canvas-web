const CANVAS_REVISION_STATES = new Set(["clean", "updating"]);

export function normalizeCanvasRevision(value) {
  if (!value || typeof value !== "object") {
    throw new TypeError("canvas revision must be an object.");
  }
  if (value.version !== 1) {
    throw new TypeError("canvas revision version must be 1.");
  }
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new TypeError("canvas revision must be a non-negative safe integer.");
  }
  if (!CANVAS_REVISION_STATES.has(value.state)) {
    throw new TypeError("canvas revision state must be clean or updating.");
  }
  if (value.updatedAt !== null && typeof value.updatedAt !== "string") {
    throw new TypeError("canvas revision updatedAt must be a string or null.");
  }
  return {
    version: 1,
    revision: value.revision,
    state: value.state,
    updatedAt: value.updatedAt,
  };
}

export function shouldLoadCanvasRevision(currentValue, nextValue) {
  const current = normalizeCanvasRevision(currentValue);
  const next = normalizeCanvasRevision(nextValue);
  if (current.state !== "clean" || next.state !== "clean") return false;
  return current.revision !== next.revision;
}

export async function readStableCanvasRevision({
  readStoredRevision,
  hasDirtyMarker,
  attempts = 3,
  yieldRetry = async () => {},
}) {
  if (typeof readStoredRevision !== "function") {
    throw new TypeError("readStoredRevision must be a function.");
  }
  if (typeof hasDirtyMarker !== "function") {
    throw new TypeError("hasDirtyMarker must be a function.");
  }
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new TypeError("attempts must be a positive integer.");
  }
  if (typeof yieldRetry !== "function") {
    throw new TypeError("yieldRetry must be a function.");
  }

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const before = normalizeCanvasRevision({
      ...await readStoredRevision(),
      state: "clean",
    });
    const dirtyBefore = await hasDirtyMarker();
    const dirtyAfter = await hasDirtyMarker();
    const after = normalizeCanvasRevision({
      ...await readStoredRevision(),
      state: "clean",
    });
    if (typeof dirtyBefore !== "boolean" || typeof dirtyAfter !== "boolean") {
      throw new TypeError("hasDirtyMarker must resolve to a boolean.");
    }
    if (
      before.revision === after.revision &&
      before.updatedAt === after.updatedAt &&
      dirtyBefore === dirtyAfter
    ) {
      return {
        ...after,
        state: dirtyAfter ? "updating" : "clean",
      };
    }
    if (attempt + 1 < attempts) await yieldRetry();
  }

  return null;
}
