const IDENTITY_REFERENCE_ROLES = new Set(['subject', 'edit-source'])

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function catalogProducts(response) {
  return Array.isArray(response?.products) ? response.products : []
}

export function preserveExplicitProductSelection(products, currentProductId) {
  const current = trimmedString(currentProductId)
  return current && Array.isArray(products) && products.some((product) => product?.id === current)
    ? current
    : ''
}

export function clearedProductPreviewState() {
  return { status: 'idle', error: '' }
}

export function productContextForCatalogStatus(status, currentContext = null) {
  return status === 'ready' ? currentContext : null
}

export function pickProductPreviewReference(productMaster, variantId) {
  const productMasterId = trimmedString(productMaster?.id)
  const selectedVariantId = trimmedString(variantId)
  if (!productMasterId || !selectedVariantId || !Array.isArray(productMaster?.variants)) {
    return null
  }

  const variant = productMaster.variants.find(
    (candidate) => trimmedString(candidate?.id) === selectedVariantId
  )
  const previewReferences = (Array.isArray(variant?.references) ? variant.references : [])
    .filter((reference) => reference?.previewAvailable === true && trimmedString(reference?.id))
  const reference = previewReferences.find(
    (candidate) => IDENTITY_REFERENCE_ROLES.has(trimmedString(candidate?.role))
  ) || previewReferences[0]
  if (!reference) return null

  return {
    productMasterId,
    variantId: selectedVariantId,
    referenceId: trimmedString(reference.id)
  }
}

export function isProductRequestAbort(error) {
  return error?.name === 'AbortError'
}

export function createProductRequestChannel({ createAbortController = () => new AbortController() } = {}) {
  if (typeof createAbortController !== 'function') {
    throw new TypeError('createAbortController must be a function.')
  }

  let generation = 0
  let controller = null
  let disposed = false

  function invalidate() {
    generation += 1
    controller?.abort()
    controller = null
  }

  return Object.freeze({
    start() {
      if (disposed) return null
      invalidate()
      controller = createAbortController()
      const requestGeneration = generation
      const requestController = controller
      return Object.freeze({
        signal: requestController.signal,
        isCurrent: () => (
          !disposed &&
          generation === requestGeneration &&
          controller === requestController &&
          !requestController.signal.aborted
        )
      })
    },
    invalidate,
    dispose() {
      if (disposed) return
      disposed = true
      invalidate()
    }
  })
}
