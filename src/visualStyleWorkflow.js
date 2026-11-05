function normalizedSearchText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function styleSearchText(style) {
  return normalizedSearchText([
    style?.id,
    style?.name,
    style?.summary,
    style?.family?.id,
    style?.family?.label,
    ...(style?.mechanisms || []).flatMap((item) => [item.id, item.label]),
    ...(style?.clusters || []).flatMap((item) => [item.id, item.label])
  ].filter(Boolean).join(' '))
}

export function filterVisualStyles(styles, {
  query = '',
  family = '',
  mechanism = '',
  favoritesOnly = false,
  favoriteIds = new Set()
} = {}) {
  const tokens = String(query || '').trim().split(/\s+/u).map(normalizedSearchText).filter(Boolean)
  const favorites = favoriteIds instanceof Set ? favoriteIds : new Set(favoriteIds || [])

  return (Array.isArray(styles) ? styles : []).filter((style) => {
    if (family && style?.family?.id !== family) return false
    if (mechanism && !(style?.mechanisms || []).some((item) => item.id === mechanism)) return false
    if (favoritesOnly && !favorites.has(style?.id)) return false
    const haystack = styleSearchText(style)
    return tokens.every((token) => haystack.includes(token))
  })
}

function line(label, value) {
  return value ? `- ${label}：${value}` : ''
}

export function buildVisualStyleFollowUpMessage({
  style,
  view = 'portrait',
  strength = 'production',
  batchSize = 4
} = {}) {
  if (!style?.id || !style?.name) throw new Error('需要先选择一个视觉风格。')

  const primaryMechanism = style.mechanisms?.[0]
  const aspectRatio = view === 'landscape' ? '16:9' : '9:16'
  const safeBatchSize = Math.min(12, Math.max(1, Number.parseInt(batchSize, 10) || 4))

  return [
    '请使用 $visual-prompt-library 继续当前创作，并把下面这套已选风格真正应用到当前任务。',
    '',
    '已选视觉配方：',
    line('风格 ID', style.id),
    line('名称', style.name),
    line('任务族', style.family?.id),
    line('主机制', primaryMechanism?.id),
    line('辅助机制', style.mechanisms?.[1]?.id),
    line('强化档位', strength),
    line('画面比例', aspectRatio),
    line('来源', style.sourceUrl || style.source),
    line('许可与署名', [style.license, style.attribution].filter(Boolean).join(' / ')),
    '',
    `请先按该 Skill 的许可和编译规则读取风格 ID，再产出 ${safeBatchSize} 张同系列但构图有变化的方案。`,
    '复用当前对话中已经确认的产品主档、产品变体、参考素材、文章或创作目标；产品任务必须保持主体轮廓、材质、按键、Logo 与型号等身份特征。',
    '如果当前对话已经有生成工具或模型选择，沿用它；否则按 Skill 的工具适配规则选择，不要在画布前端复制第三方长提示词。',
    '生成完成后调用 insert_local_creative_image_batch，一次性把整组结果、visualRecipe 和 generation 元数据铺到当前 Cowart 画布，并让画布自动聚焦到新批次。',
  ].filter((item) => item !== '').join('\n')
}
