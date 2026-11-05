import { Check, Image as ImageIcon, PackageOpen, RefreshCw, Unlink } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  loadCowartProductCatalog,
  loadCowartProductMaster,
  readCowartProductReferencePreview
} from '../cowartClient.js'
import { normalizeProductSelection } from './productWorkspace.js'
import {
  catalogProducts,
  clearedProductPreviewState,
  createProductRequestChannel,
  isProductRequestAbort,
  pickProductPreviewReference,
  preserveExplicitProductSelection,
  productContextForCatalogStatus
} from './productShelfState.js'
import './productShelf.css'

const INITIAL_RESOURCE_STATE = Object.freeze({ status: 'idle', error: '' })

function requestErrorMessage(error, fallback) {
  const message = error instanceof Error ? error.message.trim() : ''
  return message || fallback
}

export default function ProductShelf({ active, onSelectionChange }) {
  const [catalogState, setCatalogState] = useState(INITIAL_RESOURCE_STATE)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [selectedProductId, setSelectedProductId] = useState('')
  const [detailState, setDetailState] = useState(INITIAL_RESOURCE_STATE)
  const [selectedVariantId, setSelectedVariantId] = useState('')
  const [previewState, setPreviewState] = useState(INITIAL_RESOURCE_STATE)
  const variantByProductRef = useRef(new Map())
  const channelsRef = useRef(null)
  if (!channelsRef.current) {
    channelsRef.current = {
      catalog: createProductRequestChannel(),
      detail: createProductRequestChannel(),
      preview: createProductRequestChannel()
    }
  }

  useEffect(() => {
    if (!channelsRef.current) {
      channelsRef.current = {
        catalog: createProductRequestChannel(),
        detail: createProductRequestChannel(),
        preview: createProductRequestChannel()
      }
    }
    const channels = channelsRef.current
    return () => {
      channels.catalog.dispose()
      channels.detail.dispose()
      channels.preview.dispose()
      if (channelsRef.current === channels) channelsRef.current = null
    }
  }, [])

  const requestCatalog = useCallback(async () => {
    const channels = channelsRef.current
    const request = channels?.catalog.start()
    if (!request) return
    channels.detail.invalidate()
    channels.preview.invalidate()
    onSelectionChange?.(productContextForCatalogStatus('loading'))
    setDetailState(INITIAL_RESOURCE_STATE)
    setPreviewState(INITIAL_RESOURCE_STATE)
    setCatalogState({ status: 'loading', error: '' })

    try {
      const response = await loadCowartProductCatalog({ signal: request.signal })
      if (!request.isCurrent()) return
      const products = catalogProducts(response)
      setCatalogState({
        status: products.length > 0 ? 'ready' : 'empty',
        error: '',
        products
      })
      setCatalogRevision((revision) => revision + 1)
      setSelectedProductId((current) => preserveExplicitProductSelection(products, current))
    } catch (error) {
      if (isProductRequestAbort(error) || !request.isCurrent()) return
      setCatalogState({
        status: 'error',
        error: requestErrorMessage(error, '产品目录暂时不可用。'),
        products: []
      })
      onSelectionChange?.(productContextForCatalogStatus('error'))
    }
  }, [onSelectionChange])

  useEffect(() => {
    if (active && catalogState.status === 'idle') void requestCatalog()
  }, [active, catalogState.status, requestCatalog])

  const requestProduct = useCallback(async (productMasterId) => {
    if (!productMasterId) return
    const channels = channelsRef.current
    const request = channels?.detail.start()
    if (!request) return
    channels.preview.invalidate()
    setDetailState({ status: 'loading', error: '', productMasterId })
    setPreviewState(INITIAL_RESOURCE_STATE)
    onSelectionChange?.(null)

    try {
      const response = await loadCowartProductMaster(productMasterId, {
        signal: request.signal
      })
      if (!request.isCurrent()) return
      const productMaster = response?.product
      const requestedVariantId = variantByProductRef.current.get(productMasterId)
      const selection = normalizeProductSelection(productMaster, requestedVariantId)
      if (!selection) throw new Error('这个产品母版没有可用变体。')
      variantByProductRef.current.set(productMasterId, selection.variantId)
      setSelectedVariantId(selection.variantId)
      setDetailState({ status: 'ready', error: '', productMaster })
      onSelectionChange?.({ productMaster, selection })
    } catch (error) {
      if (isProductRequestAbort(error) || !request.isCurrent()) return
      setDetailState({
        status: 'error',
        error: requestErrorMessage(error, '产品母版暂时不可用。'),
        productMasterId
      })
      onSelectionChange?.(null)
    }
  }, [onSelectionChange])

  useEffect(() => {
    if (selectedProductId) {
      void requestProduct(selectedProductId)
      return
    }
    channelsRef.current?.detail.invalidate()
    channelsRef.current?.preview.invalidate()
    setDetailState(INITIAL_RESOURCE_STATE)
    setPreviewState(INITIAL_RESOURCE_STATE)
    onSelectionChange?.(null)
  }, [catalogRevision, onSelectionChange, requestProduct, selectedProductId])

  const requestPreview = useCallback(async (productMaster, variantId) => {
    const previewSelection = pickProductPreviewReference(productMaster, variantId)
    const request = channelsRef.current?.preview.start()
    if (!request) return
    if (!previewSelection) {
      channelsRef.current?.preview.invalidate()
      setPreviewState({ status: 'empty', error: '' })
      return
    }

    setPreviewState({ status: 'loading', error: '' })
    try {
      const preview = await readCowartProductReferencePreview(previewSelection, {
        signal: request.signal
      })
      if (!request.isCurrent()) return
      const dataUrl = typeof preview?.dataUrl === 'string' && preview.dataUrl.startsWith('data:image/')
        ? preview.dataUrl
        : ''
      if (!dataUrl) throw new Error('产品参考图预览不可用。')
      setPreviewState({
        status: 'ready',
        error: '',
        dataUrl,
        cacheKey: preview.cacheKey || '',
        referenceId: previewSelection.referenceId
      })
    } catch (error) {
      if (isProductRequestAbort(error) || !request.isCurrent()) return
      setPreviewState({
        status: 'error',
        error: requestErrorMessage(error, '产品参考图预览不可用。')
      })
    }
  }, [])

  useLayoutEffect(() => {
    if (!active) {
      channelsRef.current?.preview.invalidate()
      setPreviewState(clearedProductPreviewState())
      return
    }
    if (detailState.status !== 'ready' || !selectedVariantId) return
    void requestPreview(detailState.productMaster, selectedVariantId)
  }, [active, detailState, requestPreview, selectedVariantId])

  function chooseProduct(productMasterId) {
    if (!productMasterId || productMasterId === selectedProductId) return
    onSelectionChange?.(null)
    setSelectedProductId(productMasterId)
  }

  function chooseVariant(variantId) {
    const productMaster = detailState.productMaster
    const selection = normalizeProductSelection(productMaster, variantId)
    if (!selection || selection.variantId === selectedVariantId) return
    variantByProductRef.current.set(selection.productMasterId, selection.variantId)
    setSelectedVariantId(selection.variantId)
    onSelectionChange?.({ productMaster, selection })
  }

  function clearProductSelection() {
    channelsRef.current?.detail.invalidate()
    channelsRef.current?.preview.invalidate()
    setSelectedProductId('')
    setSelectedVariantId('')
    setDetailState(INITIAL_RESOURCE_STATE)
    setPreviewState(INITIAL_RESOURCE_STATE)
    onSelectionChange?.(null)
  }

  if (catalogState.status === 'idle' || catalogState.status === 'loading') {
    return (
      <div className="cowart-product-shelf cowart-product-shelf--center" aria-live="polite">
        <span className="cowart-product-shelf-kicker">PRODUCT SOURCES</span>
        <strong>正在读取本地产品母版…</strong>
        <p>只读取安全目录信息，不上传原始素材。</p>
      </div>
    )
  }

  if (catalogState.status === 'error') {
    return (
      <div className="cowart-product-shelf cowart-product-shelf--center" aria-live="polite">
        <span className="cowart-product-shelf-icon" aria-hidden="true"><PackageOpen size={22} /></span>
        <strong>产品目录没有打开</strong>
        <p role="alert">{catalogState.error}</p>
        <button type="button" onClick={() => void requestCatalog()}>
          <RefreshCw size={16} aria-hidden="true" />
          重试
        </button>
      </div>
    )
  }

  if (catalogState.status === 'empty') {
    return (
      <div className="cowart-product-shelf cowart-product-shelf--center" aria-live="polite">
        <span className="cowart-product-shelf-icon" aria-hidden="true"><PackageOpen size={22} /></span>
        <strong>还没有产品母版</strong>
        <p>在当前 Codex 对话上传产品图并保存为母版，之后就能在这里反复使用。</p>
        <button type="button" onClick={() => void requestCatalog()}>
          <RefreshCw size={16} aria-hidden="true" />
          刷新目录
        </button>
      </div>
    )
  }

  const products = catalogState.products || []
  const productMaster = detailState.productMaster
  const selectedProduct = products.find((product) => product?.id === selectedProductId)

  return (
    <div className="cowart-product-shelf" aria-live="polite">
      <section className="cowart-product-shelf-section" aria-labelledby="cowart-product-list-title">
        <header className="cowart-product-shelf-section-header">
          <span id="cowart-product-list-title">产品</span>
          <span>
            <span data-count>{products.length}</span>
            <button
              type="button"
              aria-label="刷新产品目录"
              title="刷新产品目录"
              onClick={() => void requestCatalog()}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          </span>
        </header>
        <div className="cowart-product-shelf-list" role="group" aria-label="产品母版列表">
          {products.map((product) => (
            <button
              key={product.id}
              type="button"
              aria-pressed={product.id === selectedProductId}
              title={product.name}
              data-product-master-id={product.id}
              data-selected={product.id === selectedProductId ? 'true' : 'false'}
              onClick={() => chooseProduct(product.id)}
            >
              <span aria-hidden="true">{product.name.slice(0, 1).toUpperCase()}</span>
              <span>
                <strong title={product.name}>{product.name}</strong>
                <small>{product.variants?.length || 0} 个变体</small>
              </span>
              {product.id === selectedProductId ? <Check size={16} aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      </section>

      {!selectedProductId && detailState.status === 'idle' ? (
        <section className="cowart-product-shelf-guidance">
          <strong>选择一个产品后再开始创作</strong>
          <p>只有你明确选择的产品，才会作为生成约束发送给 Codex。</p>
        </section>
      ) : null}

      {detailState.status === 'loading' ? (
        <section className="cowart-product-shelf-detail cowart-product-shelf-detail--status">
          <strong>正在读取 {selectedProduct?.name || '产品'}…</strong>
          <p>产品选择会保留在本次画布会话中。</p>
        </section>
      ) : null}

      {detailState.status === 'error' ? (
        <section className="cowart-product-shelf-detail cowart-product-shelf-detail--status">
          <strong>母版读取失败</strong>
          <p role="alert">{detailState.error}</p>
          <button type="button" onClick={() => void requestProduct(selectedProductId)}>
            <RefreshCw size={16} aria-hidden="true" />
            重试
          </button>
        </section>
      ) : null}

      {detailState.status === 'ready' ? (
        <section className="cowart-product-shelf-detail" aria-label="当前产品母版">
          <div
            className="cowart-product-preview"
            data-state={previewState.status}
            data-reference-id={previewState.referenceId || ''}
          >
            {previewState.status === 'ready' ? (
              <img
                key={previewState.cacheKey}
                src={previewState.dataUrl}
                alt={`${productMaster.name} ${selectedVariantId} 产品参考图`}
              />
            ) : (
              <span>
                <ImageIcon size={22} aria-hidden="true" />
                {previewState.status === 'loading' ? '读取预览…' : '暂无预览'}
              </span>
            )}
          </div>
          {previewState.status === 'error' ? (
            <div className="cowart-product-preview-error">
              <p role="alert">{previewState.error}</p>
              <button
                type="button"
                onClick={() => void requestPreview(productMaster, selectedVariantId)}
              >
                重试预览
              </button>
            </div>
          ) : null}

          <div className="cowart-product-shelf-identity">
            <span>SELECTED MASTER</span>
            <strong title={productMaster.name}>{productMaster.name}</strong>
          </div>

          <button
            type="button"
            className="cowart-product-detach"
            aria-label="不使用产品"
            onClick={clearProductSelection}
          >
            <Unlink size={16} aria-hidden="true" />
            不使用产品
          </button>

          <fieldset className="cowart-product-variants">
            <legend>颜色与变体</legend>
            <div role="group" aria-label="产品变体">
              {productMaster.variants.map((variant) => (
                <button
                  key={variant.id}
                  type="button"
                  aria-pressed={variant.id === selectedVariantId}
                  title={variant.name}
                  data-variant-id={variant.id}
                  data-selected={variant.id === selectedVariantId ? 'true' : 'false'}
                  onClick={() => chooseVariant(variant.id)}
                >
                  {variant.name}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="cowart-product-preserve">
            <span>每次都保持</span>
            {productMaster.preserveFeatures.length > 0 ? (
              <ul>
                {productMaster.preserveFeatures.map((feature) => <li key={feature}>{feature}</li>)}
              </ul>
            ) : <p>产品身份、结构与所选变体。</p>}
          </div>
        </section>
      ) : null}
    </div>
  )
}
