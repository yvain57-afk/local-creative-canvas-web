import { Copy, FileText, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { sendCowartFollowUpMessage } from '../cowartClient.js'
import { getCanvasRuntime, requestCanvasSave } from '../runtime/canvasRuntime.js'
import { buildExternalPromptRequest, canvasImageReferences, promptVariables, PROMPT_RATIOS } from './externalPrompt.js'
import { readPromptDraft, savePromptDraft } from './promptDraft.js'
import { isPromptSubmissionPending, runPromptSubmission, subscribePromptSubmission } from './promptSubmission.js'
import './promptComposer.css'

function scopeKey() {
  const payload = window.openai?.toolOutput || {}
  return getCanvasRuntime().canvasScope || payload.canvasDir || (payload.projectDir ? `${payload.projectDir}/canvas` : window.location.origin + window.location.pathname)
}

function storedDraft() {
  try { return readPromptDraft(window.localStorage, scopeKey()) } catch { return null }
}

export default function ExternalPromptComposer({ productContext, onClose, active = true }) {
  const [draft, setDraft] = useState(() => storedDraft() || { source: '', notes: '', variables: {}, count: 'follow', ratio: 'follow' })
  const [referenceMode, setReferenceMode] = useState(productContext ? 'product' : 'none')
  const [references, setReferences] = useState([])
  const [message, setMessage] = useState('')
  const [status, setStatus] = useState('idle')
  const [preview, setPreview] = useState(false)
  const [draftSaved, setDraftSaved] = useState(true)
  const pending = useSyncExternalStore(subscribePromptSubmission, isPromptSubmissionPending)
  const fileInput = useRef(null)
  const textInput = useRef(null)
  const variables = promptVariables(draft.source)
  const canSend = typeof window.cowartMcp?.sendFollowUpMessage === 'function' || typeof window.openai?.sendFollowUpMessage === 'function'

  useEffect(() => { if (active) textInput.current?.focus() }, [active])
  useEffect(() => {
    try { setDraftSaved(savePromptDraft(window.localStorage, scopeKey(), draft)) } catch { setDraftSaved(false) }
  }, [draft])

  function update(values) {
    setDraft((previous) => ({ ...previous, ...values }))
    setStatus('idle')
    setMessage('')
  }

  function request() {
    if (referenceMode === 'selection') {
      const editor = window.__cowartEditor
      if (references.some((ref) => {
        const shape = editor?.getShape(ref.shapeId)
        return !shape || shape.props?.assetId !== ref.assetId
      })) throw new Error('引用的图片已变化，请重新引用选中图片。')
    }
    return buildExternalPromptRequest({ ...draft, referenceMode, references, productContext })
  }

  function captureSelection() {
    const selected = canvasImageReferences(window.__cowartEditor)
    setReferences(selected)
    setReferenceMode('selection')
    setMessage(selected.length ? `已引用 ${selected.length} 张图片。` : '先在画布选中图片，再点击此按钮。')
  }

  async function loadFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      if (file.size > 200000) throw new Error('请选择小于 200 KB 的 TXT 或 Markdown 文件。')
      const source = await file.text()
      if (source.length > 50000) throw new Error('提示词过长，请控制在 50,000 字符以内。')
      update({ source, variables: {} })
    } catch (error) { setStatus('error'); setMessage(error.message) }
  }

  async function run(action) {
    return runPromptSubmission(async () => {
    setStatus('sending')
    try {
      request()
      if (action !== 'copy') {
        const result = await requestCanvasSave()
        if (result !== true) throw new Error('画布尚未保存成功，请先在顶部重试保存。提示词已保留，也可以复制请求。')
      }
      const text = request()
      if (action === 'copy') {
        await navigator.clipboard.writeText(text)
        setMessage(getCanvasRuntime().dirty ? '完整请求已复制；画布还有未保存修改，使用图片引用前请先保存。' : '完整请求已复制，粘贴到 Codex 对话即可。')
      } else {
        const sent = await sendCowartFollowUpMessage(text)
        if (sent?.isError) throw new Error(sent.content?.find((item) => item.type === 'text')?.text || '发送失败，请重试。')
        setMessage('已发送到当前 Codex 对话，提示词已保留，可修改后再次套用。')
      }
      setStatus('sent')
    } catch (error) {
      setStatus('error')
      setMessage(error.message || '操作失败，提示词已保留。')
    }
    })
  }

  let previewText = ''
  if (preview) {
    try { previewText = request() } catch (error) { previewText = error.message }
  }

  return (
    <section className="cowart-prompt-panel" role="dialog" aria-modal="false" aria-labelledby="external-prompt-title">
      <header>
        <div><span>QUICK APPLY</span><h2 id="external-prompt-title">套用提示词</h2></div>
        <button type="button" aria-label="关闭外部提示词" onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void run(canSend ? 'send' : 'copy') }}>
        <div className="cowart-prompt-body">
          <div className="cowart-prompt-label-row">
            <label htmlFor="external-prompt-source">外部提示词</label>
            <button type="button" onClick={() => fileInput.current?.click()} disabled={status === 'sending'}><FileText size={14} aria-hidden="true" />导入 .md / .txt</button>
          </div>
          <input ref={fileInput} type="file" accept=".md,.txt,text/plain,text/markdown" hidden onChange={loadFile} />
          <textarea ref={textInput} id="external-prompt-source" aria-label="外部提示词" value={draft.source} rows={7} readOnly={status === 'sending'} maxLength={50000}
            placeholder="粘贴你在任何地方找到的提示词…" onChange={(event) => update({ source: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !event.repeat) {
                event.preventDefault(); void run(canSend ? 'send' : 'copy')
              }
            }} />
          <p className="cowart-prompt-tip">原文保留；模板中的 {'{{主题}}'} 等变量会显示为填写项。</p>
          {variables.length > 0 && <fieldset className="cowart-prompt-variables"><legend>填写模板</legend>
            {variables.map((name, index) => <label key={name} htmlFor={`prompt-variable-${index}`}>{name}
              <input id={`prompt-variable-${index}`} value={Object.hasOwn(draft.variables, name) ? draft.variables[name] : ''} disabled={status === 'sending'} onChange={(event) => update({ variables: { ...draft.variables, [name]: event.target.value } })} />
            </label>)}
          </fieldset>}
          <fieldset className="cowart-prompt-reference"><legend>参考对象</legend>
            <label><input type="radio" name="reference-mode" value="none" checked={referenceMode === 'none'} onChange={() => setReferenceMode('none')} disabled={status === 'sending'} />仅用文字</label>
            <label><input type="radio" name="reference-mode" value="product" checked={referenceMode === 'product'} onChange={() => setReferenceMode('product')} disabled={!productContext || status === 'sending'} />{productContext ? `${productContext.selection.productName} · ${productContext.selection.variantName}` : '产品架中选择产品后可用'}</label>
            <button type="button" className="cowart-prompt-reference-button" data-active={referenceMode === 'selection'} onClick={captureSelection} disabled={status === 'sending'}>引用选中图片{references.length > 0 ? ` · ${references.length} 张` : ''}</button>
            {referenceMode === 'selection' && references.length > 0 && <p>{references.map((ref) => ref.name).join('、')}</p>}
          </fieldset>
          <div className="cowart-prompt-settings">
            <label htmlFor="prompt-count">数量<select id="prompt-count" value={draft.count} onChange={(event) => update({ count: event.target.value })} disabled={status === 'sending'}>
              <option value="follow">遵循提示词</option>{[1, 2, 3, 4, 6, 8, 12].map((number) => <option value={String(number)} key={number}>{number} 张</option>)}
            </select></label>
            <label htmlFor="prompt-ratio">比例<select id="prompt-ratio" value={draft.ratio} onChange={(event) => update({ ratio: event.target.value })} disabled={status === 'sending'}>
              {PROMPT_RATIOS.map((ratio) => <option key={ratio} value={ratio}>{ratio === 'follow' ? '遵循提示词' : ratio}</option>)}
            </select></label>
          </div>
          <label className="cowart-prompt-notes" htmlFor="prompt-notes">本次补充要求 <span>选填</span><textarea id="prompt-notes" rows={2} value={draft.notes} readOnly={status === 'sending'} placeholder="例如：替换为我的灰色手表，中文标题改为「果岭之间」" onChange={(event) => update({ notes: event.target.value })} /></label>
          <button type="button" className="cowart-prompt-preview-toggle" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? '收起完整请求' : '预览完整请求'}</button>
          {preview && <pre className="cowart-prompt-preview" tabIndex={0}>{previewText}</pre>}
        </div>
        <footer>
          <p className="cowart-prompt-feedback" role="status" data-state={status}>{message || (draftSaved ? '草稿保存在本机，关闭面板后仍保留。' : '本机草稿存储不可用，请复制保留提示词。')}</p>
          <div className="cowart-prompt-actions">
            <button type="button" onClick={() => void run('copy')} disabled={!draft.source.trim() || pending}><Copy size={15} aria-hidden="true" />复制请求</button>
            <button type="submit" data-lcc-critical="prompt-send" className="cowart-prompt-primary" disabled={!draft.source.trim() || pending}><Send size={15} aria-hidden="true" />{pending ? '正在处理…' : canSend ? '发送到 Codex' : '复制后到 Codex 使用'}</button>
          </div>
        </footer>
      </form>
    </section>
  )
}
