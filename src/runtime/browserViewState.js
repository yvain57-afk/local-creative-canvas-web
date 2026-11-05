// The shared file is the fallback for a newly opened window. Reloading an
// existing tab must restore that tab's page, not another window's last page.
const keyFor = canvasDir => `lcc:view:${canvasDir}`

export function retainBrowserViewState(storage, canvasDir, viewState) {
  if (!canvasDir) return
  try { storage?.setItem(keyFor(canvasDir), JSON.stringify(viewState)) } catch { /* Storage may be unavailable. */ }
}

export function restoreBrowserViewState(storage, canvasDir, fallback, snapshot) {
  if (!canvasDir) return fallback
  try {
    const view = JSON.parse(storage?.getItem(keyFor(canvasDir)) ?? 'null')
    if (view?.version === 1 && snapshot?.store?.[view.currentPageId]?.typeName === 'page'
      && ['x','y','z'].every(key=>Number.isFinite(view.camera?.[key])) && view.camera.z > 0) return view
  } catch { /* Fall back to the shared file if the local value is invalid. */ }
  return fallback
}
