export function promptDraftKey(scope) {
  return `local-creative:external-prompt:v1:${encodeURIComponent(scope || 'default')}`
}

export function readPromptDraft(storage, scope) {
  try {
    const value = JSON.parse(storage.getItem(promptDraftKey(scope)))
    if (!value || value.version !== 1 || typeof value.source !== 'string') return null
    return { source: value.source, notes: typeof value.notes === 'string' ? value.notes : '',
      variables: value.variables && typeof value.variables === 'object' ? value.variables : {},
      count: value.count || 'follow', ratio: value.ratio || 'follow' }
  } catch { return null }
}

export function savePromptDraft(storage, scope, draft) {
  try {
    storage.setItem(promptDraftKey(scope), JSON.stringify({ version: 1, ...draft }))
    return true
  } catch { return false }
}
