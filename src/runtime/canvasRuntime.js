const initialState = {
  status: "loading",
  dirty: false,
  error: null,
  operation: "load",
  lastSavedAt: null,
  canRetry: false,
};
let state = Object.freeze(initialState);
let actions = null;
const listeners = new Set();
let recoverySnapshot = null;

export function retainCanvasRecovery(snapshot) { recoverySnapshot = snapshot; }
export function getCanvasRecovery() { return recoverySnapshot; }

export function getCanvasRuntime() {
  return state;
}

export function subscribeCanvasRuntime(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateCanvasRuntime(patch) {
  state = Object.freeze({ ...state, ...patch });
  for (const listener of listeners) listener();
}

export function registerCanvasRuntimeActions(nextActions) {
  actions = nextActions;
  return () => {
    if (actions === nextActions) actions = null;
  };
}

export function requestCanvasSave(options) {
  return actions?.save?.(options) ?? Promise.resolve(false);
}

export function requestCanvasRefresh() {
  return actions?.refresh?.() ?? Promise.resolve(false);
}
export function requestCanvasLocate() {
  return actions?.locate?.() ?? Promise.resolve(false);
}
