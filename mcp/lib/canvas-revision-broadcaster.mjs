export function createCanvasRevisionBroadcaster({
  readRevision,
  onError = () => {},
  timer = globalThis,
  intervalMs = 1_400,
}) {
  if (typeof readRevision !== "function") {
    throw new TypeError("readRevision must be a function.");
  }

  const subscribers = new Set();
  let disposed = false;
  let intervalHandle = null;
  let inFlight = null;
  let publicationGeneration = 0;

  const reportError = (error) => {
    try {
      onError(error);
    } catch {
      // A diagnostic callback must never stop revision delivery.
    }
  };

  const normalizeRevision = (value) => {
    if (!value || typeof value !== "object") {
      throw new TypeError("Canvas revision must be an object.");
    }
    if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
      throw new TypeError("Canvas revision must be a non-negative safe integer.");
    }
    if (value.state !== "clean" && value.state !== "updating") {
      throw new TypeError("Canvas revision state must be clean or updating.");
    }
    return value;
  };

  const publish = (revision, metadata = {}) => {
    let published = false;
    const payload = {
      ...metadata,
      version: revision,
      revision,
    };
    for (const subscriber of subscribers) {
      if (
        subscriber.knownRevision !== null
        && revision <= subscriber.knownRevision
      ) {
        continue;
      }
      const previousKnownRevision = subscriber.knownRevision;
      subscriber.knownRevision = revision;
      try {
        subscriber.onRevision(payload);
        published = true;
      } catch (error) {
        if (subscriber.knownRevision === revision) {
          subscriber.knownRevision = previousKnownRevision;
        }
        reportError(error);
      }
    }
    return published;
  };

  const stopPolling = () => {
    if (intervalHandle === null) return;
    timer.clearInterval(intervalHandle);
    intervalHandle = null;
  };

  const check = () => {
    if (disposed || subscribers.size === 0) return Promise.resolve(false);
    if (inFlight) return inFlight;
    const startedAtGeneration = publicationGeneration;
    const running = Promise.resolve()
      .then(() => readRevision())
      .then((value) => {
        if (
          disposed
          || subscribers.size === 0
          || publicationGeneration !== startedAtGeneration
        ) {
          return false;
        }
        const revision = normalizeRevision(value);
        if (revision.state === "updating") return false;
        return publish(revision.revision, { updatedAt: revision.updatedAt ?? null });
      })
      .catch((error) => {
        reportError(error);
        return false;
      });
    const tracked = running.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };

  return {
    check,
    publishCommitted(revision, metadata = {}) {
      if (!Number.isSafeInteger(revision) || revision < 0) {
        throw new TypeError("Committed revision must be a non-negative safe integer.");
      }
      if (disposed || subscribers.size === 0) return false;
      publicationGeneration += 1;
      return publish(revision, metadata);
    },
    subscribe({ knownRevision = null, onRevision }) {
      if (disposed) throw new Error("Canvas revision broadcaster is disposed.");
      if (typeof onRevision !== "function") {
        throw new TypeError("onRevision must be a function.");
      }
      if (
        knownRevision !== null
        && (!Number.isSafeInteger(knownRevision) || knownRevision < 0)
      ) {
        throw new TypeError("knownRevision must be null or a non-negative safe integer.");
      }
      const subscriber = { knownRevision, onRevision };
      subscribers.add(subscriber);
      if (subscribers.size === 1) {
        intervalHandle = timer.setInterval(() => {
          void check();
        }, intervalMs);
        void check();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        subscribers.delete(subscriber);
        if (subscribers.size === 0) stopPolling();
      };
    },
    dispose() {
      disposed = true;
      subscribers.clear();
      stopPolling();
    },
  };
}
