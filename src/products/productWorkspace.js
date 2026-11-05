const IDENTITY_REFERENCE_ROLES = new Set(['subject', 'edit-source'])

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function uniqueNonEmptyStrings(values) {
  if (!Array.isArray(values)) return []
  return [...new Set(values.map(trimmedString).filter(Boolean))]
}

function normalizedAspectRatio(value) {
  const ratio = trimmedString(value)
  return /^[1-9]\d{0,2}:[1-9]\d{0,2}$/u.test(ratio) ? ratio : '1:1'
}

function normalizedReference(reference) {
  const id = trimmedString(reference?.id)
  const role = trimmedString(reference?.role)
  const strength = trimmedString(reference?.strength)
  if (!id || !role || !strength) return null
  return { id, role, strength }
}

export function normalizeProductSelection(productMaster, requestedVariantId) {
  const productMasterId = trimmedString(productMaster?.id)
  if (!productMasterId || !Array.isArray(productMaster?.variants)) return null

  const requestedId = trimmedString(requestedVariantId)
  const variant = productMaster.variants.find(
    (candidate) => requestedId && trimmedString(candidate?.id) === requestedId
  ) || productMaster.variants.find(
    (candidate) => trimmedString(candidate?.id) === trimmedString(productMaster.defaultVariantId)
  ) || productMaster.variants.find(
    (candidate) => trimmedString(candidate?.id)
  )
  if (!variant) return null

  const allReferences = (Array.isArray(variant.references) ? variant.references : [])
    .map(normalizedReference)
    .filter(Boolean)
  const identityReferences = allReferences.filter((reference) =>
    IDENTITY_REFERENCE_ROLES.has(reference.role)
  )

  return {
    productMasterId,
    productName: trimmedString(productMaster.name) || productMasterId,
    variantId: trimmedString(variant.id),
    variantName: trimmedString(variant.name) || trimmedString(variant.id),
    preserveFeatures: uniqueNonEmptyStrings(productMaster.preserveFeatures),
    references: identityReferences.length > 0 ? identityReferences : allReferences
  }
}

export function createLatestProductRequestCoordinator({ apply } = {}) {
  if (typeof apply !== 'function') {
    throw new Error('产品请求协调器需要 apply 回调。')
  }

  let generation = 0
  let disposed = false

  return {
    async run(load) {
      if (disposed) return { status: 'disposed', applied: false }
      if (typeof load !== 'function') {
        throw new Error('产品请求协调器需要 load 回调。')
      }
      const requestGeneration = ++generation
      const value = await load()
      if (disposed) {
        return { status: 'disposed', applied: false, value }
      }
      if (requestGeneration !== generation) {
        return { status: 'stale', applied: false, value }
      }
      await apply(value)
      return { status: 'applied', applied: true, value }
    },
    dispose() {
      if (disposed) return
      disposed = true
      generation += 1
    }
  }
}

export function buildProductGenerationMessage({
  productMaster,
  selection,
  instruction,
  batchSize = 4,
  aspectRatio = '1:1'
} = {}) {
  const safeInstruction = trimmedString(instruction)
  if (!safeInstruction) {
    throw new Error('请输入这次想生成什么，再发送给 Agent。')
  }
  const selectedVariantId = trimmedString(selection?.variantId)
  const normalizedSelection = normalizeProductSelection(productMaster, selectedVariantId)
  if (!normalizedSelection) {
    throw new Error('需要先选择一个可用的产品母版。')
  }

  const requestedCount = Number.parseInt(batchSize, 10)
  const safeBatchSize = Math.min(12, Math.max(1, Number.isFinite(requestedCount) ? requestedCount : 4))
  const safeAspectRatio = normalizedAspectRatio(aspectRatio)
  const referenceLines = normalizedSelection.references.length > 0
    ? normalizedSelection.references.map(
      (reference) => `- ${reference.id}｜角色 ${reference.role}｜约束强度 ${reference.strength}`
    )
    : ['- 没有额外参考图，请以产品母版中的身份信息为准。']
  const preserveFeatures = normalizedSelection.preserveFeatures.length > 0
    ? normalizedSelection.preserveFeatures.join('；')
    : '没有额外锁定项，但仍需保持产品身份与结构一致。'

  return [
    '请基于已经保存在当前本地项目里的产品母版完成这次生图任务。',
    '',
    `用户要求：${safeInstruction}`,
    '',
    '本次产品选择：',
    `- 产品：${normalizedSelection.productName}（${normalizedSelection.productMasterId}）`,
    `- 变体：${normalizedSelection.variantName}（${normalizedSelection.variantId}）`,
    `- 必须保持的产品特征：${preserveFeatures}`,
    '- 本次使用的参考图：',
    ...referenceLines,
    '',
    `生成规格：${safeBatchSize} 张，画面比例 ${safeAspectRatio}。`,
    '',
    '执行顺序：',
    `1. 先调用 get_local_creative_product_master，读取产品母版 ${normalizedSelection.productMasterId} 的完整本地记录。`,
    '2. 将上面的创意要求应用到已选变体，同时保持产品轮廓、材质、按键、Logo 与型号等身份特征。',
    '3. 生成完成后调用 insert_local_creative_image_batch，把整组结果一次铺到 Cowart 画布。',
    '4. 写入批次元数据时必须保留：',
    `   - productMasterId：${normalizedSelection.productMasterId}`,
    `   - variantId：${normalizedSelection.variantId}`
  ].join('\n')
}
