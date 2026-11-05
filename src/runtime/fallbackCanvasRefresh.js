function isThenable(value) {
  return (
    value !== null
    && (typeof value === "object" || typeof value === "function")
    && typeof value.then === "function"
  );
}

export function buildCanvasEventsUrl(contentRevision) {
  const revision = typeof contentRevision === "number"
    ? contentRevision
    : contentRevision?.revision;
  if (!Number.isSafeInteger(revision) || revision < 0) return "/api/canvas-events";
  return `/api/canvas-events?knownRevision=${revision}`;
}

export function createFallbackCanvasRefreshController({
  loadFullState,
  applyFullState,
  canApplyRemote,
  onError = () => {},
  timer = globalThis,
  retryDelayMs = 300,
}) {
  if (typeof loadFullState !== "function") {
    throw new TypeError("loadFullState must be a function.");
  }
  if (typeof applyFullState !== "function") {
    throw new TypeError("applyFullState must be a function.");
  }
  if (typeof canApplyRemote !== "function") {
    throw new TypeError("canApplyRemote must be a function.");
  }

  let disposed = false;
  let pending = false;
  let inFlight = null;
  let retryHandle = null;
  let eventGeneration = 0;
  let localChangeGeneration = 0;

  const reportError = (error) => {
    try {
      onError(error);
    } catch {
      // Diagnostics must not consume a pending remote refresh.
    }
  };

  const clearRetry = () => {
    if (retryHandle === null) return;
    timer.clearTimeout(retryHandle);
    retryHandle = null;
  };

  const scheduleRetry = () => {
    if (disposed || !pending || retryHandle !== null) return;
    retryHandle = timer.setTimeout(() => {
      retryHandle = null;
      void attempt();
    }, retryDelayMs);
  };

  const attempt = () => {
    if (disposed || !pending) return Promise.resolve(false);
    if (inFlight) return inFlight;
    if (!canApplyRemote()) {
      scheduleRetry();
      return Promise.resolve(false);
    }

    clearRetry();
    const attemptGeneration = eventGeneration;
    const attemptLocalChangeGeneration = localChangeGeneration;
    const running = Promise.resolve()
      .then(() => loadFullState())
      .then((fullState) => {
        if (
          disposed
          || !pending
          || eventGeneration !== attemptGeneration
          || localChangeGeneration !== attemptLocalChangeGeneration
          || !canApplyRemote()
        ) {
          scheduleRetry();
          return false;
        }
        const result = applyFullState(fullState);
        if (isThenable(result)) {
          throw new TypeError("applyFullState must return synchronously.");
        }
        if (result !== true) {
          scheduleRetry();
          return false;
        }
        pending = false;
        clearRetry();
        return true;
      })
      .catch((error) => {
        reportError(error);
        scheduleRetry();
        return false;
      });
    const tracked = running.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };

  return {
    dispose() {
      disposed = true;
      clearRetry();
    },
    getDebugState() {
      return Object.freeze({
        disposed,
        eventGeneration,
        inFlight: inFlight !== null,
        localChangeGeneration,
        pending,
        retryScheduled: retryHandle !== null,
      });
    },
    markLocalChange() {
      if (disposed) return false;
      localChangeGeneration += 1;
      return true;
    },
    notify() {
      if (disposed) return Promise.resolve(false);
      pending = true;
      eventGeneration += 1;
      return attempt();
    },
    retryPending: attempt,
  };
}
