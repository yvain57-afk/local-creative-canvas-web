import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const SOURCE_INDEX_PATH = join("references", "source-index.json");
const TRUSTED_PREVIEW_HOSTS = new Set(["raw.githubusercontent.com"]);
const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
const PREVIEW_TIMEOUT_MS = 15_000;

const FAMILY_LABELS = {
  "editorial-poster": "编辑海报",
  "product-commercial": "商品与商业",
  "brand-identity": "品牌识别",
  "avatar-portrait": "头像与纪念",
  "portrait-fashion": "人物与时尚",
  "motion-video": "动态与视频",
  "eastern-character": "东方角色",
  "knowledge-workflow": "知识工作流",
  "image-transformation": "图像转绘",
  other: "其他实验",
};

const FAMILY_ALIASES = {
  "editorial-poster": "编辑海报 活动视觉 文化视觉",
  "product-commercial": "商品商业 产品广告 电商",
  "brand-identity": "品牌标识 品牌世界 吉祥物",
  "avatar-portrait": "头像宠物纪念",
  "portrait-fashion": "人像人物时尚",
  "motion-video": "动态视频分镜",
  "eastern-character": "东方角色神话工笔",
  "knowledge-workflow": "知识信息图数据",
  "image-transformation": "图片图像转绘风格化",
  other: "其他实验",
};

const MECHANISM_LABELS = {
  "core-focus": "视觉聚核",
  "type-as-space": "文字即空间",
  "paper-letter-depth": "纸张字形纵深",
  "force-lines": "力量流线",
  "editorial-collage": "编辑拼贴",
  "proposal-board": "系列提案板",
  "reference-motion": "参考图动态锁定",
  "low-angle-gaze": "低机位凝视",
  "material-contrast": "材质反差",
  "sequential-action": "连续动作",
  "information-architecture": "信息架构",
  "parameterized-template": "参数化模板",
  "doodle-overlay": "涂鸦覆盖",
  "print-grain": "印刷颗粒",
  "fisheye-impact": "鱼眼冲击",
  "modular-grid": "模块网格",
  "cutout-layering": "剪贴叠层",
  "color-blocking": "色块构图",
  "dossier-density": "档案密度",
  "three-dimensional-stage": "三维舞台",
  "photo-illustration-hybrid": "摄影插画混合",
  "perspective-depth": "透视纵深",
  "frame-breaking-scale": "破框尺度",
  "semantic-metaphor": "语义隐喻",
  "identity-lock": "身份锁定",
};

const MECHANISM_ALIASES = {
  "core-focus": "聚焦向心核心中心",
  "type-as-space": "大字排版字形空间",
  "force-lines": "速度轨迹流线功能可视化",
  "editorial-collage": "拼贴剪贴杂志编辑",
  "proposal-board": "提案方案系列",
  "reference-motion": "参考图图生视频动作",
  "material-contrast": "材质纹理反差",
  "information-architecture": "信息图结构阅读路径",
  "identity-lock": "主体保真人物一致产品保真",
};

const previewCache = new Map();

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(text).filter(Boolean))];
}

function labeledValue(id, labels) {
  return { id, label: labels[id] || id };
}

function normalizedSearchText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function normalizeRecord(record) {
  const id = text(record?.id);
  const name = text(record?.style_name) || text(record?.style_slug) || id;
  const familyId = text(record?.primary_family) || "other";
  const mechanisms = uniqueStrings(record?.mechanisms);
  const clusters = uniqueStrings(record?.style_clusters);
  const previewViews = ["landscape", "portrait"].filter((view) => text(record?.preview_urls?.[view]));
  const license = text(record?.source_license);

  if (!id || !license || previewViews.length === 0) return null;

  return {
    id,
    name,
    slug: text(record?.style_slug),
    summary: text(record?.summary),
    family: labeledValue(familyId, FAMILY_LABELS),
    mechanisms: mechanisms.map((mechanism) => labeledValue(mechanism, MECHANISM_LABELS)),
    clusters: clusters.map((cluster) => ({ id: cluster, label: cluster })),
    aspectRatios: uniqueStrings(record?.aspect_ratios),
    previewViews,
    source: text(record?.source),
    sourceUrl: text(record?.url),
    license,
    attribution: text(record?.attribution),
    searchText: normalizedSearchText([
      id,
      name,
      record?.style_slug,
      record?.summary,
      familyId,
      FAMILY_LABELS[familyId],
      FAMILY_ALIASES[familyId],
      ...mechanisms,
      ...mechanisms.map((mechanism) => MECHANISM_LABELS[mechanism]),
      ...mechanisms.map((mechanism) => MECHANISM_ALIASES[mechanism]),
      ...clusters,
    ].filter(Boolean).join(" ")),
  };
}

function publicRecord(record) {
  const { searchText: _searchText, ...result } = record;
  return result;
}

function countFacets(records, accessor, labels = {}) {
  const counts = new Map();
  for (const record of records) {
    for (const id of accessor(record)) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, label: labels[id] || id, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, "zh-CN"));
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function resolveVisualLibraryDir(libraryDir) {
  const candidates = [
    libraryDir,
    process.env.LOCAL_CREATIVE_VISUAL_LIBRARY_DIR,
    process.env.CODEX_HOME && join(process.env.CODEX_HOME, "skills", "visual-prompt-library"),
    join(homedir(), ".codex", "skills", "visual-prompt-library"),
    join(homedir(), ".agents", "skills", "visual-prompt-library"),
  ].filter(Boolean).map((candidate) => resolve(candidate));

  for (const candidate of [...new Set(candidates)]) {
    if (await pathExists(join(candidate, SOURCE_INDEX_PATH))) return candidate;
  }

  throw new Error(
    "Visual Prompt Library was not found. Install $visual-prompt-library or set LOCAL_CREATIVE_VISUAL_LIBRARY_DIR.",
  );
}

async function readSourceIndex(libraryDir) {
  const resolvedLibraryDir = await resolveVisualLibraryDir(libraryDir);
  const indexPath = join(resolvedLibraryDir, SOURCE_INDEX_PATH);
  const source = JSON.parse(await readFile(indexPath, "utf8"));
  const records = (Array.isArray(source.records) ? source.records : [])
    .map(normalizeRecord)
    .filter(Boolean);
  return { source, records, resolvedLibraryDir };
}

export async function searchVisualStyles({
  libraryDir,
  query = "",
  family = "",
  mechanism = "",
  cluster = "",
  offset = 0,
  limit = 40,
} = {}) {
  const { source, records } = await readSourceIndex(libraryDir);
  const tokens = String(query || "").trim().split(/\s+/u).map(normalizedSearchText).filter(Boolean);
  const safeOffset = Math.max(0, Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0);
  const safeLimit = Math.min(200, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 40));

  const matches = records.filter((record) => {
    if (family && record.family.id !== family) return false;
    if (mechanism && !record.mechanisms.some((item) => item.id === mechanism)) return false;
    if (cluster && !record.clusters.some((item) => item.id === cluster)) return false;
    return tokens.every((token) => record.searchText.includes(token));
  });

  return {
    generatedAt: text(source.generated_at),
    total: records.length,
    matched: matches.length,
    offset: safeOffset,
    limit: safeLimit,
    styles: matches.slice(safeOffset, safeOffset + safeLimit).map(publicRecord),
    facets: {
      families: countFacets(records, (record) => [record.family.id], FAMILY_LABELS),
      mechanisms: countFacets(
        records,
        (record) => record.mechanisms.map((item) => item.id),
        MECHANISM_LABELS,
      ),
      clusters: countFacets(records, (record) => record.clusters.map((item) => item.id)),
    },
  };
}

function trustedPreviewUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The selected style does not have a valid preview URL.");
  }
  if (url.protocol !== "https:" || !TRUSTED_PREVIEW_HOSTS.has(url.hostname)) {
    throw new Error("The selected style preview does not use a trusted preview host.");
  }
  return url.href;
}

export async function readVisualStylePreview({
  libraryDir,
  styleId,
  view = "portrait",
  fetchImpl = globalThis.fetch,
} = {}) {
  if (view !== "portrait" && view !== "landscape") {
    throw new Error("Visual style preview view must be portrait or landscape.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Visual style preview loading is unavailable in this runtime.");
  }

  const { source } = await readSourceIndex(libraryDir);
  const sourceRecord = (Array.isArray(source.records) ? source.records : [])
    .find((record) => text(record?.id) === text(styleId));
  if (!sourceRecord) throw new Error(`Visual style not found: ${styleId}`);

  const url = trustedPreviewUrl(sourceRecord.preview_urls?.[view]);
  const cacheKey = `${styleId}:${view}:${url}`;
  if (fetchImpl === globalThis.fetch && previewCache.has(cacheKey)) {
    return previewCache.get(cacheKey);
  }

  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
    headers: { accept: "image/avif,image/webp,image/png,image/jpeg" },
  });
  if (!response?.ok) {
    throw new Error(`Could not load visual style preview (${response?.status || "network error"}).`);
  }

  const mimeType = text(response.headers?.get?.("content-type")).split(";")[0].toLowerCase();
  if (!new Set(["image/avif", "image/webp", "image/png", "image/jpeg"]).has(mimeType)) {
    throw new Error(`Visual style preview returned an unsupported media type: ${mimeType || "unknown"}.`);
  }
  const declaredLength = Number(response.headers?.get?.("content-length") || 0);
  if (declaredLength > MAX_PREVIEW_BYTES) throw new Error("Visual style preview is too large.");

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_PREVIEW_BYTES) throw new Error("Visual style preview is too large.");

  const result = {
    styleId: text(styleId),
    view,
    mimeType,
    dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
    attribution: text(sourceRecord.attribution),
    license: text(sourceRecord.source_license),
    sourceUrl: text(sourceRecord.url),
  };
  if (fetchImpl === globalThis.fetch) previewCache.set(cacheKey, result);
  return result;
}
