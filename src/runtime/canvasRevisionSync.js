import { normalizeCanvasRevision } from "./canvasRevision.js";

function revisionNumber(value, label) {
  const number = typeof value === "number" ? value : value?.revision;
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new TypeError(`${label} revision must be a non-negative safe integer.`);
  }
  return number;
}

function cleanRevisionNumber(value, label) {
  const normalized = normalizeCanvasRevision(value);
  if (normalized.state !== "clean") {
    throw new TypeError(`${label} revision must be clean.`);
  }
  return normalized.revision;
}

function isAsyncFunction(value) {
  return value?.constructor?.name === "AsyncFunction";
}

function isThenable(value) {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof value.then === "function"
  );
}

export function createCanvasRevisionSynchronizer({
  readRevision,
  loadFullState,
  applyFullState,
  canApplyRemote,
}) {
  if (typeof readRevision !== "function") throw new TypeError("readRevision must be a function.");
  if (typeof loadFullState !== "function") throw new TypeError("loadFullState must be a function.");
  if (typeof applyFullState !== "function") throw new TypeError("applyFullState must be a function.");
  if (isAsyncFunction(applyFullState)) throw new TypeError("applyFullState must be synchronous.");
  if (typeof canApplyRemote !== "function") throw new TypeError("canApplyRemote must be a function.");

  let disposed = false;
  let inFlight = null;
  let knownRevision = null;
  let pendingRevision = null;
  let stateGeneration = 0;

  const markLoaded = (value) => {
    if (disposed) return false;
    knownRevision = cleanRevisionNumber(value, "loaded");
    pendingRevision = null;
    stateGeneration += 1;
    return true;
  };

  const markLocalSave = (value) => {
    if (disposed) return false;
    knownRevision = revisionNumber(value, "local save");
    stateGeneration += 1;
    return true;
  };

  const runPoll = async () => {
    if (disposed) return false;
    const pollGeneration = stateGeneration;
    const revisionValue = await readRevision();
    if (disposed || pollGeneration !== stateGeneration) return false;
    const observed = normalizeCanvasRevision(revisionValue);
    if (observed.state === "updating") return false;

    if (observed.revision !== knownRevision) pendingRevision = observed.revision;
    if (pendingRevision === null || !canApplyRemote()) return false;

    const fullState = await loadFullState();
    if (
      disposed ||
      pollGeneration !== stateGeneration ||
      !canApplyRemote()
    ) {
      return false;
    }
    const fullRevision = cleanRevisionNumber(fullState?.contentRevision, "full state");

    // Remote mutations must run through this one-shot synchronous capability.
    // It guards coordinator lifecycle, but cannot prevent side effects performed
    // directly by applyFullState outside the capability contract.
    let capabilityActive = true;
    let commitUsed = false;
    let committed = false;
    const commitMutation = (mutation) => {
      if (!capabilityActive || commitUsed) return false;
      commitUsed = true;
      if (typeof mutation !== "function") {
        throw new TypeError("commitMutation requires a synchronous mutation function.");
      }
      if (
        disposed ||
        pollGeneration !== stateGeneration ||
        !canApplyRemote()
      ) {
        return false;
      }

      const mutationResult = mutation();
      if (isThenable(mutationResult)) {
        throw new TypeError(
          "commitMutation mutation must return synchronously, not a Promise or thenable.",
        );
      }
      if (mutationResult === false) return false;
      if (mutationResult !== true) {
        throw new TypeError("commitMutation mutation must return true or false.");
      }
      if (
        disposed ||
        pollGeneration !== stateGeneration ||
        !canApplyRemote()
      ) {
        return false;
      }

      committed = true;
      return true;
    };

    let applyResult;
    try {
      applyResult = applyFullState(fullState, commitMutation);
    } finally {
      capabilityActive = false;
    }
    if (isThenable(applyResult)) {
      throw new TypeError("applyFullState must return synchronously, not a Promise or thenable.");
    }
    if (!committed) return false;
    if (
      disposed ||
      pollGeneration !== stateGeneration ||
      !canApplyRemote()
    ) {
      return false;
    }

    knownRevision = fullRevision;
    pendingRevision = null;
    return true;
  };

  const poll = () => {
    if (disposed) return Promise.resolve(false);
    if (inFlight) return inFlight;
    const running = runPoll();
    const tracked = running.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };

  return {
    dispose() {
      disposed = true;
    },
    getDebugState() {
      return Object.freeze({
        disposed,
        inFlight: inFlight !== null,
        knownRevision,
        pendingRevision,
        stateGeneration,
      });
    },
    markLoaded,
    markLocalSave,
    poll,
    retryPending: poll,
  };
}
