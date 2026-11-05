import { createInitialShellState, reduceShellState } from './shellState.js'

// One UI state per mounted widget/project. Panel drafts stay mounted, not in the canvas snapshot.
let state = createInitialShellState()
let geometry = { mode: 'task', stageVisible: true, epoch: 0 }
const listeners = new Set(), geometryListeners = new Set()
export const getWorkspaceState = () => state
export const subscribeWorkspace = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export function dispatchWorkspace(action) {
  const next = reduceShellState(state, action)
  if (next === state) return
  state = next
  for (const listener of listeners) listener()
}
export const getWorkspaceGeometry = () => geometry
export const subscribeWorkspaceGeometry = fn => { geometryListeners.add(fn); return () => geometryListeners.delete(fn) }
export function updateWorkspaceGeometry(patch) {
  if (Object.entries(patch).every(([key,value]) => geometry[key] === value)) return
  geometry = { ...geometry, ...patch, epoch: geometry.epoch + 1 }
  for (const listener of geometryListeners) listener()
}
export function isWorkspaceStageVisible() {
  if (!geometry.stageVisible || (typeof document !== 'undefined' && document.hidden)) return false
  const stage = typeof document !== 'undefined' && document.querySelector('[data-lcc-stage]')
  return !stage || (!stage.inert && stage.getAttribute('aria-hidden') !== 'true' && stage.getBoundingClientRect().width > 0)
}
