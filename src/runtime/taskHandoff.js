export function requireTaskSender(sender) {
  if (typeof sender !== 'function') throw new Error('没有可用的 Codex 消息桥；未创建生产任务。')
  return sender
}

// An absent bridge is known not-sent. Once invoked, failures/timeouts are
// unknown unless the bridge explicitly guarantees notSent. Never retry here.
export async function handoffPreparedTask({ sender, message, run, update, timeoutMs = 15000 }) {
  requireTaskSender(sender)
  let timer
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => sender(message)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待交接回执超时')), timeoutMs) }),
    ])
    if (result?.isError) {
      const error = new Error(result.content?.find(item => item.type === 'text')?.text || '交接失败')
      error.notSent = result.notSent === true
      throw error
    }
    await update(run.id, { status: 'submitted', handoffState: 'acknowledged' })
    return result
  } catch (error) {
    const known = error.notSent === true
    await update(run.id, known
      ? { status: 'failed', handoffState: 'not_sent', message: `确定未发送：${error.message}` }
      : { status: 'submitted', handoffState: 'unknown', message: `交接未确认：${error.message}。请先核对 Codex，不自动重发。` }).catch(() => {})
    const failure = new Error(known ? `确定未发送，任务已结束：${error.message}` : `交接未确认，保留任务 ${run.id}；请先核对 Codex 是否收到，不能自动重发。${error.message}`)
    failure.handoffState = known ? 'not_sent' : 'unknown'
    throw failure
  } finally { clearTimeout(timer) }
}
