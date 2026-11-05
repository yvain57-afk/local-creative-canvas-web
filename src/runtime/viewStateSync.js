function finiteNumber(value, fieldName) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${fieldName} must be a finite number.`);
  }
  return Object.is(value, -0) ? 0 : value;
}

export function viewStateIdentityKey(viewState) {
  if (!viewState || typeof viewState !== "object") {
    throw new TypeError("viewState must be an object.");
  }
  if (typeof viewState.currentPageId !== "string") {
    throw new TypeError("currentPageId must be a string.");
  }
  if (!viewState.camera || typeof viewState.camera !== "object") {
    throw new TypeError("camera must be an object.");
  }
  return JSON.stringify({
    version: finiteNumber(viewState.version, "version"),
    currentPageId: viewState.currentPageId,
    camera: {
      x: finiteNumber(viewState.camera.x, "camera.x"),
      y: finiteNumber(viewState.camera.y, "camera.y"),
      z: finiteNumber(viewState.camera.z, "camera.z"),
    },
  });
}

export function createViewStateSynchronizer({
  readViewState,
  writeViewState,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof readViewState !== "function") {
    throw new TypeError("readViewState must be a function.");
  }
  if (typeof writeViewState !== "function") {
    throw new TypeError("writeViewState must be a function.");
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function.");
  }

  let lastPersistedKey = null;
  let baselineReady = false;
  let pendingViewState = null;
  let activeSyncPromise = null;

  async function drainPendingViewState() {
    let wroteViewState = false;
    while (pendingViewState) {
      const candidate = pendingViewState;
      pendingViewState = null;
      if (candidate.key === lastPersistedKey) continue;
      await writeViewState({ ...candidate.viewState, updatedAt: now() });
      lastPersistedKey = candidate.key;
      wroteViewState = true;
    }
    return wroteViewState;
  }

  return {
    markPersisted(viewState) {
      lastPersistedKey = viewStateIdentityKey(viewState);
      baselineReady = true;
    },
    sync() {
      if (!baselineReady) return Promise.resolve(false);
      const nextViewState = readViewState();
      const nextKey = viewStateIdentityKey(nextViewState);
      if (nextKey === lastPersistedKey && !activeSyncPromise) {
        return Promise.resolve(false);
      }
      pendingViewState = { key: nextKey, viewState: nextViewState };
      if (!activeSyncPromise) {
        const syncPromise = drainPendingViewState();
        activeSyncPromise = syncPromise;
        syncPromise.then(
          () => {
            if (activeSyncPromise === syncPromise) activeSyncPromise = null;
          },
          () => {
            if (activeSyncPromise === syncPromise) activeSyncPromise = null;
          },
        );
      }
      return activeSyncPromise;
    },
  };
}
