let pending = false
const listeners = new Set()

export const isPromptSubmissionPending = () => pending
export function subscribePromptSubmission(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function runPromptSubmission(task) {
  if (pending) return false
  pending = true
  listeners.forEach((listener) => listener())
  try { await task(); return true }
  finally { pending = false; listeners.forEach((listener) => listener()) }
}
