import { retainBrowserViewState, restoreBrowserViewState } from './runtime/browserViewState.js'

const CANVAS_ENDPOINT = '/api/canvas'
let browserCanvasDir = null
function browserViewStorage() {
  try { return window.sessionStorage } catch { return null }
}
const SELECTION_ENDPOINT = '/api/selection'
const VIEW_STATE_ENDPOINT = '/api/view-state'
const VISUAL_STYLES_ENDPOINT = '/api/visual-styles'
const VISUAL_STYLE_PREVIEW_ENDPOINT = '/api/visual-style-preview'
const PRODUCT_CATALOG_ENDPOINT = '/api/product-catalog'
const PRODUCT_MASTER_ENDPOINT = '/api/product-master'
const PRODUCT_REFERENCE_PREVIEW_ENDPOINT = '/api/product-reference-preview'

const TOOL_GET_CANVAS_STATE = 'get_cowart_canvas_state'
const TOOL_GET_CONTENT_REVISION = 'get_cowart_content_revision'
const TOOL_SAVE_CANVAS_STATE = 'save_cowart_canvas_state'
const TOOL_SAVE_SELECTION_STATE = 'save_cowart_selection_state'
const TOOL_SAVE_VIEW_STATE = 'save_cowart_view_state'
const TOOL_SAVE_REFERENCE_IMAGE = 'save_cowart_reference_image'
const TOOL_READ_PAGE_ASSET = 'read_cowart_page_asset'
const TOOL_DOWNLOAD_FILE = 'download_cowart_file'
const TOOL_COPY_IMAGE_TO_CLIPBOARD = 'copy_cowart_image_to_clipboard'
const TOOL_INSERT_HTML_DRAFT = 'insert_cowart_html_draft'
const TOOL_SEARCH_VISUAL_STYLES = 'search_local_creative_visual_styles'
const TOOL_READ_VISUAL_STYLE_PREVIEW = 'read_local_creative_visual_style_preview'
const TOOL_LIST_PRODUCT_CATALOG = 'list_local_creative_product_catalog'
const TOOL_GET_PRODUCT_MASTER_FOR_WIDGET = 'get_local_creative_product_master_for_widget'
const TOOL_READ_PRODUCT_REFERENCE_PREVIEW = 'read_local_creative_product_reference_preview'
const WIDGET_PAYLOAD_TIMEOUT_MS = 5000
export const canvasSessionId = globalThis.crypto?.randomUUID?.() || `widget-${Date.now()}-${Math.random().toString(36).slice(2)}`

globalThis.__COWART_WIDGET_FETCH_GUARD__ = true

export const IS_COWART_WIDGET_BUILD =
  typeof __COWART_WIDGET_BUILD__ !== 'undefined' && __COWART_WIDGET_BUILD__

export function hasCowartWidgetBridge() {
  return Boolean(window.cowartMcp && typeof window.cowartMcp.callServerTool === 'function')
}

function currentWidgetPayload() {
  return window.openai?.toolOutput && typeof window.openai.toolOutput === 'object'
    ? window.openai.toolOutput
    : {}
}

function hasWidgetStorageTarget() {
  const payload = currentWidgetPayload()
  return Boolean(payload.projectDir || payload.canvasDir)
}

function serverToolArgs(extra = {}) {
  const payload = currentWidgetPayload()
  return removeUndefined({
    projectDir: payload.projectDir,
    canvasDir: payload.canvasDir,
    ...extra
  })
}

function removeUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([_key, item]) => item !== undefined))
}

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError')
}

async function waitForWidgetPayload(signal) {
  if (!hasCowartWidgetBridge()) return
  if (hasWidgetStorageTarget()) return

  await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }

    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Cowart widget storage target was not ready. Refusing to read or write without projectDir/canvasDir.'))
    }, WIDGET_PAYLOAD_TIMEOUT_MS)
    const cleanup = () => {
      window.clearTimeout(timer)
      window.removeEventListener('openai:set_globals', handleGlobals)
      signal?.removeEventListener('abort', handleAbort)
    }
    const finish = () => {
      cleanup()
      resolve()
    }
    const handleGlobals = () => {
      if (hasWidgetStorageTarget()) finish()
    }
    const handleAbort = () => {
      cleanup()
      reject(abortError())
    }

    window.addEventListener('openai:set_globals', handleGlobals, { once: true })
    signal?.addEventListener('abort', handleAbort, { once: true })
  })
}

async function callCowartServerTool(name, args = {}, options = {}) {
  await waitForWidgetPayload(options.signal)
  if (options.signal?.aborted) throw abortError()
  const result = await window.cowartMcp.callServerTool({
    name,
    arguments: serverToolArgs(args)
  }, options)
  if (result?.isError) {
    const message = result.content?.find((item) => item.type === 'text')?.text
    throw new Error(message || `Cowart server tool failed: ${name}`)
  }
  return result.structuredContent ?? result
}

async function fetchJson(url, options = {}) {
  const response = await window.fetch(url, options)
  if (!response.ok) {
    throw new Error(`Cowart request failed: ${response.status} - ${response.statusText}`)
  }
  return response.json()
}

function localApiUrl(endpoint, params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value))
    }
  }
  const serialized = query.toString()
  return serialized ? `${endpoint}?${serialized}` : endpoint
}

export async function loadCowartCanvasState(signal) {
  if (hasCowartWidgetBridge()) {
    const state = await callCowartServerTool(
      TOOL_GET_CANVAS_STATE,
      { hydrateAssets: false },
      { signal }
    )
    return {
      snapshot: state.snapshot,
      canvasDir: state.canvasDir,
      viewState: state.viewState ?? null,
      focusRequest: state.focusRequest ?? null,
      storage: state.storage,
      contentRevision: state.contentRevision ?? null,
      skippedRecords: []
    }
  }

  const [canvasData, viewStateData] = await Promise.all([
    fetchJson(CANVAS_ENDPOINT, { signal }),
    fetchJson(VIEW_STATE_ENDPOINT, { signal })
  ])
  browserCanvasDir = canvasData.canvasDir
  const viewState = restoreBrowserViewState(browserViewStorage(), browserCanvasDir, viewStateData.viewState ?? null, canvasData.snapshot)
  retainBrowserViewState(browserViewStorage(), browserCanvasDir, viewState)
  return {
    snapshot: canvasData.snapshot,
    canvasDir: canvasData.canvasDir,
    viewState,
    focusRequest: canvasData.focusRequest ?? null,
    storage: canvasData.storage,
    contentRevision: canvasData.contentRevision ?? null,
    skippedRecords: []
  }
}

export async function readCowartContentRevision(signal) {
  if (!hasCowartWidgetBridge()) return null
  return callCowartServerTool(TOOL_GET_CONTENT_REVISION, {}, { signal })
}

export async function refreshCowartCanvasState(signal) {
  if (hasCowartWidgetBridge()) {
    const state = await callCowartServerTool(
      TOOL_GET_CANVAS_STATE,
      { hydrateAssets: false },
      { signal }
    )
    return {
      snapshot: state.snapshot,
      focusRequest: state.focusRequest ?? null,
      contentRevision: state.contentRevision ?? null
    }
  }

  const canvasData = await fetchJson(CANVAS_ENDPOINT, { signal })
  return {
    snapshot: canvasData.snapshot,
    focusRequest: canvasData.focusRequest ?? null,
    contentRevision: canvasData.contentRevision ?? null
  }
}

export async function saveCowartCanvasSnapshot(snapshot, options = {}) {
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_SAVE_CANVAS_STATE, {
      snapshot,
      protectImageRecords: options.protectImageRecords,
      acknowledgedImageShapeDeletes: options.acknowledgedImageShapeDeletes
    })
  }

  return fetchJson(CANVAS_ENDPOINT, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      snapshot,
      acknowledgedImageShapeDeletes: options.acknowledgedImageShapeDeletes
    })
  })
}

export async function saveCowartSelectionState(selection) {
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_SAVE_SELECTION_STATE, { selection })
  }

  return fetchJson(SELECTION_ENDPOINT, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(selection)
  })
}

export async function saveCowartViewState(viewState) {
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_SAVE_VIEW_STATE, { viewState })
  }

  retainBrowserViewState(browserViewStorage(), browserCanvasDir, viewState)
  return fetchJson(VIEW_STATE_ENDPOINT, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(viewState)
  })
}

export async function designWorkflowRequest(action, payload = {}) {
  const names = { read: 'read_local_creative_workflow', save: 'save_local_creative_workflow', create: 'create_local_creative_workflow_run', update: 'update_local_creative_workflow_run' }
  if (!names[action]) throw new Error('未知工作流操作。')
  if (hasCowartWidgetBridge()) return callCowartServerTool(names[action], payload)
  const response = await fetch('/api/design-workflow', action === 'read' ? {} : {
    method: action === 'save' ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, action }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || '工作流操作失败。')
  return result
}

export async function creativeDeliveryRequest(action, payload = {}) {
  const names = { bind: 'bind_local_creative_edit_source', focus: 'request_local_creative_delivery_focus', acknowledge: 'acknowledge_local_creative_presentation', compose: 'compose_local_creative_image_region', direct: 'create_local_creative_direct_run', layout: 'save_local_creative_editable_layout', adopt: 'set_local_creative_adoption' }
  if (!names[action]) throw new Error('未知交付操作。')
  const input = { ...payload, originSessionId: canvasSessionId }
  if (hasCowartWidgetBridge()) return callCowartServerTool(names[action], input)
  if (IS_COWART_WIDGET_BUILD) throw new Error('原生交付桥不可用，请重开画布；不会静默转用 localhost。')
  return fetchJson('/api/creative-delivery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...input }) })
}

export async function saveCowartReferenceImage(reference) {
  if (!hasCowartWidgetBridge()) {
    throw new Error('当前 Cowart 画布没有可用的 Codex MCP 文件保存桥。')
  }

  return callCowartServerTool(TOOL_SAVE_REFERENCE_IMAGE, reference)
}

export async function downloadCowartFile(download) {
  if (!hasCowartWidgetBridge()) {
    if (IS_COWART_WIDGET_BUILD) throw new Error('当前 Cowart 画布没有可用的 Codex MCP 文件下载桥。')
    const { dataUrl, fileName } = download
    if (!/^data:(image\/(png|jpeg|webp)|text\/html);base64,/.test(dataUrl || '')) throw new Error('不支持的下载数据')
    const response = await window.fetch(dataUrl), url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url; link.download = String(fileName || 'canvas-export.png').replace(/[/\\]/g, '-')
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000)
    return { ok: true, downloadInitiated: true }
  }

  return callCowartServerTool(TOOL_DOWNLOAD_FILE, download)
}

export async function copyCowartImageToClipboard(image) {
  if (!hasCowartWidgetBridge()) {
    throw new Error('当前 Cowart 画布没有可用的系统剪贴板桥。')
  }

  return callCowartServerTool(TOOL_COPY_IMAGE_TO_CLIPBOARD, image)
}

export async function updateCowartHtmlDraft({ draftShapeId, htmlContent }) {
  if (!hasCowartWidgetBridge()) {
    return fetchJson('/api/html-draft', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ draftShapeId, htmlContent })
    })
  }

  return callCowartServerTool(TOOL_INSERT_HTML_DRAFT, {
    draftShapeId,
    htmlContent,
    updateExistingDraft: true
  })
}

export async function readCowartPageAsset(assetUrl, options = {}) {
  if (!hasCowartWidgetBridge()) {
    if (IS_COWART_WIDGET_BUILD) throw new Error('原生资源桥不可用，请重开画布。')
    return fetchJson(`/api/creative-asset?assetUrl=${encodeURIComponent(assetUrl)}`, { signal: options.signal })
  }

  return callCowartServerTool(TOOL_READ_PAGE_ASSET, { assetUrl }, options)
}

export async function searchCowartVisualStyles(filters = {}, options = {}) {
  if (!hasCowartWidgetBridge()) {
    if (!IS_COWART_WIDGET_BUILD) {
      return fetchJson(localApiUrl(VISUAL_STYLES_ENDPOINT, filters), {
        signal: options.signal
      })
    }

    return {
      available: false,
      reason: 'widget-bridge-unavailable',
      message: '视觉风格库需要在 Codex 插件画布中使用。',
      total: 0,
      matched: 0,
      styles: [],
      facets: { families: [], mechanisms: [], clusters: [] }
    }
  }

  return callCowartServerTool(TOOL_SEARCH_VISUAL_STYLES, filters, options)
}

export async function readCowartVisualStylePreview({ styleId, view }, options = {}) {
  if (!hasCowartWidgetBridge()) {
    if (!IS_COWART_WIDGET_BUILD) {
      return fetchJson(
        localApiUrl(VISUAL_STYLE_PREVIEW_ENDPOINT, { styleId, view }),
        { signal: options.signal }
      )
    }

    throw new Error('视觉风格预览需要在 Codex 插件画布中使用。')
  }

  return callCowartServerTool(
    TOOL_READ_VISUAL_STYLE_PREVIEW,
    { styleId, view },
    options
  )
}

function productBrowserFallbackUnavailable() {
  throw new Error('产品母版需要在 Codex 插件画布中使用。')
}

export async function loadCowartProductCatalog(options = {}) {
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_LIST_PRODUCT_CATALOG, {}, options)
  }
  if (IS_COWART_WIDGET_BUILD) return productBrowserFallbackUnavailable()
  return fetchJson(PRODUCT_CATALOG_ENDPOINT, { signal: options.signal })
}

export async function loadCowartProductMaster(productMasterId, options = {}) {
  const input = { productMasterId }
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_GET_PRODUCT_MASTER_FOR_WIDGET, input, options)
  }
  if (IS_COWART_WIDGET_BUILD) return productBrowserFallbackUnavailable()
  return fetchJson(localApiUrl(PRODUCT_MASTER_ENDPOINT, input), { signal: options.signal })
}

export async function readCowartProductReferencePreview(selection, options = {}) {
  const input = removeUndefined({
    productMasterId: selection?.productMasterId,
    variantId: selection?.variantId,
    referenceId: selection?.referenceId
  })
  if (hasCowartWidgetBridge()) {
    return callCowartServerTool(TOOL_READ_PRODUCT_REFERENCE_PREVIEW, input, options)
  }
  if (IS_COWART_WIDGET_BUILD) return productBrowserFallbackUnavailable()
  return fetchJson(localApiUrl(PRODUCT_REFERENCE_PREVIEW_ENDPOINT, input), {
    signal: options.signal
  })
}

export async function sendCowartFollowUpMessage(prompt) {
  const sender = typeof window.cowartMcp?.sendFollowUpMessage === 'function'
    ? window.cowartMcp.sendFollowUpMessage.bind(window.cowartMcp)
    : typeof window.openai?.sendFollowUpMessage === 'function'
      ? window.openai.sendFollowUpMessage.bind(window.openai)
      : null

  if (!sender) throw new Error('当前页面无法直接发送到 Codex。请使用「提示词」面板复制请求，再粘贴到 Codex 对话。')
  const text = String(prompt || '').trim()
  if (!text) throw new Error('请输入创作要求后再发送。')
  return sender({ prompt: text, content: [{ type: 'text', text }] })
}
