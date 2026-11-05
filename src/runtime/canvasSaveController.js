export function createCanvasSaveController({
  readSnapshot,
  writeSnapshot,
  onStateChange = () => {},
  onSaved = () => {},
  timer = globalThis,
  debounceMs = 500,
  now = () => new Date().toISOString(),
}) {
  let state = Object.freeze({ status: "ready", dirty: false, error: null, lastSavedAt: null });
  let generation = 0;
  let disposed = false;
  let timeout = null;
  let inFlight = null;
  const acknowledgedDeletes = new Map();

  function publish(patch) {
    state = Object.freeze({ ...state, ...patch });
    if (!disposed) onStateChange(state);
  }

  function clearTimer() {
    if (timeout !== null) timer.clearTimeout(timeout);
    timeout = null;
  }

  async function drain() {
    while (!disposed && state.dirty) {
      const savingGeneration = generation;
      const savingDeletes = new Map(acknowledgedDeletes);
      publish({ status: state.error ? "retrying" : "saving", error: null });
      let result;
      try {
        result = await writeSnapshot(readSnapshot(), {
          protectImageRecords: true,
          acknowledgedImageShapeDeletes: [...savingDeletes.keys()],
        });
        if (result?.ok === false) throw new Error(result.message || "画布保存被拒绝");
      } catch (error) {
        publish({ status: "error", dirty: true, error: error?.message || "画布保存失败" });
        return false;
      }

      for (const [id, deleteGeneration] of savingDeletes) {
        if (acknowledgedDeletes.get(id) === deleteGeneration) acknowledgedDeletes.delete(id);
      }
      publish({
        status: generation === savingGeneration ? "saved" : "saving",
        dirty: generation !== savingGeneration,
        error: null,
        lastSavedAt: now(),
      });
      onSaved(result);
    }
    return !state.dirty;
  }

  function flush() {
    if (disposed) return Promise.resolve(false);
    clearTimer();
    if (inFlight) return inFlight;
    if (!state.dirty) return Promise.resolve(true);
    const running = Promise.resolve().then(drain);
    const tracked = running.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  }

  return {
    getState: () => state,
    isSaving: () => inFlight !== null,
    markChanged({ acknowledgedImageShapeDeletes = [] } = {}) {
      if (disposed) return;
      generation += 1;
      for (const id of acknowledgedImageShapeDeletes) acknowledgedDeletes.set(id, generation);
      publish({ dirty: true, status: state.error ? "error" : inFlight ? "saving" : "ready" });
      clearTimer();
      // A failed write stays pending until explicit retry; edits must not start a tight failure loop.
      if (state.error || inFlight) return;
      timeout = timer.setTimeout(() => {
        timeout = null;
        void flush();
      }, debounceMs);
    },
    flush,
    dispose() {
      clearTimer();
      disposed = true;
    },
  };
}
