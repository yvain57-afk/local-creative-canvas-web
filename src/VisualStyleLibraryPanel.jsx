import { Check, Search, Star, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  readCowartVisualStylePreview,
  searchCowartVisualStyles,
  sendCowartFollowUpMessage
} from './cowartClient.js'
import {
  buildVisualStyleFollowUpMessage,
  filterVisualStyles
} from './visualStyleWorkflow.js'

const FAVORITES_KEY = 'local-creative-canvas.visual-style-favorites'
const INITIAL_VISIBLE_COUNT = 24
const VISIBLE_COUNT_STEP = 24
export const OPEN_VISUAL_STYLE_LIBRARY_EVENT = 'cowart:open-visual-style-library'

function readFavoriteIds() {
  try {
    const value = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) || '[]')
    return new Set(Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function persistFavoriteIds(favoriteIds) {
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favoriteIds]))
  } catch {
    // The style library remains usable when host storage is unavailable.
  }
}

function stopCanvasPointer(event) {
  event.stopPropagation()
}

function focusVisualStyleEntry(triggerRef) {
  window.setTimeout(() => {
    const shellEntry = document.querySelector('.cowart-shell-rail-button--styles')
    const focusTarget = shellEntry || triggerRef.current
    focusTarget?.focus()
  }, 0)
}

function StyleLibraryEmpty({ title, description }) {
  return (
    <div className="cowart-visual-library-empty">
      <span aria-hidden="true">✦</span>
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  )
}

function StyleCard({ style, selected, favorite, onSelect, onToggleFavorite }) {
  return (
    <article className="cowart-visual-style-card" data-selected={selected ? 'true' : 'false'}>
      <button
        type="button"
        className="cowart-visual-style-card-main"
        onClick={() => onSelect(style)}
        aria-pressed={selected}
      >
        <span className="cowart-visual-style-card-index">{style.id.split(':').at(-1)?.slice(0, 2).toUpperCase()}</span>
        <span className="cowart-visual-style-card-copy">
          <strong>{style.name}</strong>
          <span>{style.summary || '已收录的许可风格配方'}</span>
        </span>
        {selected ? <Check size={15} strokeWidth={2.2} aria-hidden="true" /> : null}
      </button>
      <div className="cowart-visual-style-card-footer">
        <span>{style.family.label}</span>
        <span>{style.mechanisms[0]?.label || '待编译机制'}</span>
        <button
          type="button"
          className="cowart-visual-style-favorite"
          data-active={favorite ? 'true' : 'false'}
          aria-label={favorite ? `取消收藏 ${style.name}` : `收藏 ${style.name}`}
          aria-pressed={favorite}
          onClick={() => onToggleFavorite(style.id)}
        >
          <Star size={14} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
      </div>
    </article>
  )
}

export default function VisualStyleLibraryPanel() {
  const triggerRef = useRef(null)
  const searchRef = useRef(null)
  const didRequestLibraryRef = useRef(false)
  const [isOpen, setIsOpen] = useState(false)
  const [library, setLibrary] = useState(null)
  const [loadState, setLoadState] = useState('idle')
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [family, setFamily] = useState('')
  const [mechanism, setMechanism] = useState('')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [favoriteIds, setFavoriteIds] = useState(readFavoriteIds)
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT)
  const [selectedStyle, setSelectedStyle] = useState(null)
  const [previewView, setPreviewView] = useState('portrait')
  const [previewCache, setPreviewCache] = useState({})
  const [previewState, setPreviewState] = useState('idle')
  const [previewError, setPreviewError] = useState('')
  const [strength, setStrength] = useState('production')
  const [sendState, setSendState] = useState('idle')
  const [sendMessage, setSendMessage] = useState('')

  const styles = library?.styles || []
  const filteredStyles = useMemo(
    () => filterVisualStyles(styles, { query, family, mechanism, favoritesOnly, favoriteIds }),
    [styles, query, family, mechanism, favoritesOnly, favoriteIds]
  )
  const visibleStyles = filteredStyles.slice(0, visibleCount)
  const previewKey = selectedStyle ? `${selectedStyle.id}:${previewView}` : ''
  const preview = previewKey ? previewCache[previewKey] : null

  useEffect(() => {
    const handleOpenRequest = () => setIsOpen(true)
    window.addEventListener(OPEN_VISUAL_STYLE_LIBRARY_EVENT, handleOpenRequest)
    return () => window.removeEventListener(OPEN_VISUAL_STYLE_LIBRARY_EVENT, handleOpenRequest)
  }, [])

  useEffect(() => {
    if (!isOpen || library || didRequestLibraryRef.current) return undefined
    didRequestLibraryRef.current = true
    const controller = new AbortController()
    let active = true
    setLoadState('loading')
    setLoadError('')
    searchCowartVisualStyles({ limit: 200 }, { signal: controller.signal })
      .then((result) => {
        if (!active) return
        setLibrary(result)
        setLoadState(result.available === false ? 'unavailable' : 'ready')
      })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return
        didRequestLibraryRef.current = false
        setLoadState('error')
        setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      active = false
      controller.abort()
      if (!library) didRequestLibraryRef.current = false
    }
  }, [isOpen, library])

  useEffect(() => {
    if (!isOpen) return undefined
    const timer = window.setTimeout(() => searchRef.current?.focus(), 120)
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return
      setIsOpen(false)
      focusVisualStyleEntry(triggerRef)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_COUNT)
  }, [query, family, mechanism, favoritesOnly])

  useEffect(() => {
    if (!selectedStyle || preview) return undefined
    if (!selectedStyle.previewViews.includes(previewView)) {
      const fallbackView = selectedStyle.previewViews[0]
      if (fallbackView && fallbackView !== previewView) setPreviewView(fallbackView)
      return undefined
    }

    const controller = new AbortController()
    let active = true
    setPreviewState('loading')
    setPreviewError('')
    readCowartVisualStylePreview(
      { styleId: selectedStyle.id, view: previewView },
      { signal: controller.signal }
    )
      .then((result) => {
        if (!active) return
        setPreviewCache((current) => ({ ...current, [previewKey]: result }))
        setPreviewState('ready')
      })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return
        setPreviewState('error')
        setPreviewError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [selectedStyle, previewView, preview, previewKey])

  function toggleFavorite(styleId) {
    setFavoriteIds((current) => {
      const next = new Set(current)
      if (next.has(styleId)) next.delete(styleId)
      else next.add(styleId)
      persistFavoriteIds(next)
      return next
    })
  }

  function selectStyle(style) {
    setSelectedStyle(style)
    setSendState('idle')
    setSendMessage('')
    const desiredView = style.previewViews.includes(previewView)
      ? previewView
      : style.previewViews[0] || 'portrait'
    setPreviewView(desiredView)
    const key = `${style.id}:${desiredView}`
    setPreviewState(previewCache[key] ? 'ready' : 'idle')
    setPreviewError('')
  }

  async function applySelectedStyle() {
    if (!selectedStyle || sendState === 'sending') return
    setSendState('sending')
    setSendMessage('正在交给 Codex…')
    try {
      const prompt = buildVisualStyleFollowUpMessage({
        style: selectedStyle,
        view: previewView,
        strength,
        batchSize: strength === 'campaign' ? 4 : 2
      })
      await sendCowartFollowUpMessage(prompt)
      setSendState('sent')
      setSendMessage('已发送，Codex 会继续策划、生成并铺入画布。')
    } catch (error) {
      setSendState('error')
      setSendMessage(error instanceof Error ? error.message : String(error))
    }
  }

  return createPortal(
    <>
      <button
        ref={triggerRef}
        type="button"
        className="cowart-visual-library-trigger"
        data-open={isOpen ? 'true' : 'false'}
        aria-label="打开视觉风格库"
        aria-expanded={isOpen}
        onPointerDown={stopCanvasPointer}
        onClick={() => setIsOpen((value) => !value)}
      >
        <span className="cowart-visual-library-trigger-mark" aria-hidden="true">✦</span>
        <span>视觉风格</span>
        <span className="cowart-visual-library-trigger-count">{library?.total || 'LIB'}</span>
      </button>

      {isOpen ? (
        <aside
          className="cowart-visual-library"
          role="dialog"
          aria-modal="false"
          aria-labelledby="cowart-visual-library-title"
          onPointerDown={stopCanvasPointer}
        >
          <header className="cowart-visual-library-header">
            <div>
              <span className="cowart-visual-library-kicker">LOCAL VISUAL INDEX / 02</span>
              <h2 id="cowart-visual-library-title">视觉风格库</h2>
              <p>挑一个方向，再让 Codex 结合当前素材生成。</p>
            </div>
            <button
              type="button"
              className="cowart-visual-library-close"
              aria-label="关闭视觉风格库"
              onClick={() => setIsOpen(false)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </header>

          <div className="cowart-visual-library-controls">
            <label className="cowart-visual-library-search">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">搜索视觉风格</span>
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索产品、聚焦、拼贴…"
              />
              {query ? (
                <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </label>
            <div className="cowart-visual-library-filter-row">
              <label>
                <span>任务族</span>
                <select value={family} onChange={(event) => setFamily(event.target.value)}>
                  <option value="">全部</option>
                  {(library?.facets?.families || []).map((item) => (
                    <option key={item.id} value={item.id}>{item.label} · {item.count}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>视觉机制</span>
                <select value={mechanism} onChange={(event) => setMechanism(event.target.value)}>
                  <option value="">全部</option>
                  {(library?.facets?.mechanisms || []).map((item) => (
                    <option key={item.id} value={item.id}>{item.label} · {item.count}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="cowart-visual-library-favorites-toggle"
                data-active={favoritesOnly ? 'true' : 'false'}
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly((value) => !value)}
              >
                <Star size={14} fill={favoritesOnly ? 'currentColor' : 'none'} aria-hidden="true" />
                {favoriteIds.size}
              </button>
            </div>
          </div>

          <div className="cowart-visual-library-body">
            {selectedStyle ? (
              <section className="cowart-visual-style-detail" aria-label={`已选风格：${selectedStyle.name}`}>
                <div className="cowart-visual-style-preview" data-view={previewView}>
                  {preview?.dataUrl ? (
                    <img src={preview.dataUrl} alt={`${selectedStyle.name} ${previewView === 'portrait' ? '竖版' : '横版'}预览`} />
                  ) : previewState === 'error' ? (
                    <StyleLibraryEmpty title="预览暂时不可用" description={previewError} />
                  ) : (
                    <div className="cowart-visual-style-preview-loading" aria-live="polite">
                      <span aria-hidden="true">✦</span>
                      <p>{previewState === 'loading' ? '正在读取来源预览…' : '准备预览…'}</p>
                    </div>
                  )}
                  <div className="cowart-visual-style-view-switch" aria-label="预览比例">
                    {[
                      ['portrait', '9:16'],
                      ['landscape', '16:9']
                    ].map(([view, label]) => (
                      <button
                        key={view}
                        type="button"
                        data-active={previewView === view ? 'true' : 'false'}
                        disabled={!selectedStyle.previewViews.includes(view)}
                        onClick={() => setPreviewView(view)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="cowart-visual-style-detail-copy">
                  <div>
                    <span>{selectedStyle.family.label}</span>
                    <h3>{selectedStyle.name}</h3>
                    <p>{selectedStyle.summary}</p>
                  </div>
                  <div className="cowart-visual-style-tags">
                    {selectedStyle.mechanisms.slice(0, 3).map((item) => (
                      <span key={item.id}>{item.label}</span>
                    ))}
                  </div>
                  <div className="cowart-visual-style-source">
                    <span>{selectedStyle.license}</span>
                    <span>{selectedStyle.attribution || selectedStyle.source}</span>
                  </div>
                  <div className="cowart-visual-style-apply-row">
                    <label>
                      <span>强化</span>
                      <select value={strength} onChange={(event) => setStrength(event.target.value)}>
                        <option value="draft">草案 · 2 张</option>
                        <option value="production">生产 · 2 张</option>
                        <option value="campaign">系列 · 4 张</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      className="cowart-visual-style-apply"
                      disabled={sendState === 'sending'}
                      onClick={applySelectedStyle}
                    >
                      {sendState === 'sending' ? '发送中…' : '套用到当前任务'}
                      <span aria-hidden="true">↗</span>
                    </button>
                  </div>
                  {sendMessage ? (
                    <p className="cowart-visual-style-send-status" data-state={sendState} aria-live="polite">
                      {sendMessage}
                    </p>
                  ) : null}
                </div>
              </section>
            ) : (
              <div className="cowart-visual-style-detail-placeholder">
                <span>SELECT A VISUAL SYSTEM</span>
                <strong>先选风格，再生成。</strong>
                <p>预览只在点选后加载；长提示词始终留在本机 Skill 中。</p>
              </div>
            )}

            <div className="cowart-visual-library-list-heading">
              <div>
                <span>INDEX</span>
                <strong>{filteredStyles.length} 个可用方向</strong>
              </div>
              <span>{library?.generatedAt ? `更新 ${library.generatedAt.slice(0, 10)}` : '本机索引'}</span>
            </div>

            {loadState === 'loading' ? (
              <StyleLibraryEmpty title="正在整理风格索引" description="只读取本机元数据，不会扫描你的项目素材。" />
            ) : loadState === 'unavailable' ? (
              <StyleLibraryEmpty title="尚未安装视觉提示词库" description={library?.message || '请先安装 $visual-prompt-library。'} />
            ) : loadState === 'error' ? (
              <StyleLibraryEmpty title="风格库读取失败" description={loadError} />
            ) : filteredStyles.length === 0 ? (
              <StyleLibraryEmpty title="没有匹配的方向" description="换一个关键词，或清除任务族与机制筛选。" />
            ) : (
              <div className="cowart-visual-style-grid">
                {visibleStyles.map((style) => (
                  <StyleCard
                    key={style.id}
                    style={style}
                    selected={selectedStyle?.id === style.id}
                    favorite={favoriteIds.has(style.id)}
                    onSelect={selectStyle}
                    onToggleFavorite={toggleFavorite}
                  />
                ))}
              </div>
            )}

            {visibleCount < filteredStyles.length ? (
              <button
                type="button"
                className="cowart-visual-library-more"
                onClick={() => setVisibleCount((count) => count + VISIBLE_COUNT_STEP)}
              >
                再显示 {Math.min(VISIBLE_COUNT_STEP, filteredStyles.length - visibleCount)} 个
              </button>
            ) : null}
          </div>
        </aside>
      ) : null}
    </>,
    document.body
  )
}
