const INITIAL_SHELL_STATE = Object.freeze({
  dockExpanded: false,
  activeDrawer: null,
  activePopover: null
})

export function createInitialShellState() {
  return { ...INITIAL_SHELL_STATE }
}

export function isCreativeDockSubmitShortcut(event, { enabled = true, textarea = null } = {}) {
  const isComposing = event?.isComposing || event?.nativeEvent?.isComposing
  return (
    enabled &&
    event?.key === 'Enter' &&
    Boolean(event.metaKey || event.ctrlKey) &&
    !isComposing &&
    event?.repeat !== true &&
    textarea !== null &&
    event?.target === textarea
  )
}

export function handleCreativeDockSubmitShortcut(event, submit, options) {
  if (!isCreativeDockSubmitShortcut(event, options)) return false
  event.preventDefault()
  submit()
  return true
}

export function createCreativeDockSendLock() {
  let locked = false
  return Object.freeze({
    run(task) {
      if (locked) return null
      locked = true
      return (async () => {
        try {
          return await task()
        } finally {
          locked = false
        }
      })()
    }
  })
}

function resolvedSendErrorMessage(result) {
  if (result?.isError !== true || !Array.isArray(result.content)) return ''
  const textItem = result.content.find(
    (item) => item?.type === 'text' && typeof item.text === 'string' && item.text.trim()
  )
  return textItem?.text.trim() || ''
}

export async function submitCreativeDockPrompt({ draft, send, preparePrompt = (prompt) => prompt }) {
  const prompt = draft.trim()
  try {
    const response = await send(preparePrompt(prompt))
    if (response?.isError === true) {
      return {
        status: 'error',
        draft,
        message: resolvedSendErrorMessage(response) || '发送失败，请稍后重试。'
      }
    }
    return {
      status: 'sent',
      draft: '',
      message: '已发送到当前 Codex 对话。'
    }
  } catch (error) {
    return {
      status: 'error',
      draft,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export function reduceShellState(state, action) {
  if (action?.type === 'escape' && action.isComposing) return state
  switch (action?.type) {
    case 'toggle-dock':
      return reduceShellState(state, { type: 'toggle-drawer', drawer: 'create' })
    case 'open-drawer':
      return {
        dockExpanded: action.drawer === 'create',
        activeDrawer: action.drawer,
        activePopover: null
      }
    case 'toggle-drawer':
      return state.activeDrawer === action.drawer ? createInitialShellState()
        : reduceShellState(state, { type: 'open-drawer', drawer: action.drawer })
    case 'open-popover':
      return action.owner === state.activeDrawer ? { ...state, activePopover: action.popover } : state
    case 'close-all':
      return createInitialShellState()
    case 'escape':
      if (state.activePopover) return { ...state, activePopover: null }
      if (state.activeDrawer || state.dockExpanded) return createInitialShellState()
      return state
    default:
      return state
  }
}

export function workspaceLayout(width, height) {
  if (width < 760 || height < 520) return { mode: 'task', panelWidth: width, railWidth: 48, headerHeight: 48 }
  if (width >= 1100) return { mode: 'wide', panelWidth: 336, railWidth: 56, headerHeight: 52 }
  return { mode: 'compact', panelWidth: 304, railWidth: 48, headerHeight: 48 }
}
