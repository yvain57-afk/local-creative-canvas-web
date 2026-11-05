import { readCowartCanvasState, readCowartPageAsset } from './canvas-storage.mjs';
import { inspectImageFile } from './image-artifacts.mjs';
import { pageIdForRecord } from './canvas-geometry.mjs';

export async function bindEditSource(args, sourceShapeId, expectedAssetId, snapshot) {
  const state = snapshot ? { snapshot } : await readCowartCanvasState(args, { hydrateAssets: false });
  const shape = state.snapshot?.store?.[sourceShapeId];
  if (shape?.type !== 'image' || shape.typeName !== 'shape') throw new Error('请明确绑定一张已有原图，不能把图片框当作原图。');
  if (expectedAssetId && expectedAssetId !== shape.props.assetId) throw new Error('源图 asset 已更换，请重新绑定。');
  const asset = state.snapshot.store[shape.props.assetId];
  if (asset?.type !== 'image') throw new Error('原图资源已删除。');
  const file = await readCowartPageAsset(args, { assetUrl: asset.props.src });
  const image = await inspectImageFile(file.assetPath);
  return { source: { sourceShapeId, sourceAssetId: asset.id, parentVersionId: sourceShapeId, baselineVersionId: shape.meta?.localCreative?.delivery?.source?.baselineVersionId || sourceShapeId, contentSha256: image.sha256, originalWidth: image.width, originalHeight: image.height }, pageId: pageIdForRecord(state.snapshot.store, sourceShapeId), assetPath: image.path, assetUrl: asset.props.src, mimeType: file.mimeType, dataBase64: file.dataBase64, transform: { x: shape.x, y: shape.y, rotation: shape.rotation, parentId: shape.parentId, width: shape.props.w, height: shape.props.h, crop: shape.props.crop, flipX: shape.props.flipX, flipY: shape.props.flipY } };
}

export async function assertEditSource(args, source, snapshot) {
  if (!source?.sourceShapeId || !source.sourceAssetId || !source.contentSha256 || !source.parentVersionId) throw new Error('edit_image 需要固定 sourceShapeId、sourceAssetId、parentVersionId 和 contentSha256；请先绑定干净原图。');
  const bound = await bindEditSource(args, source.sourceShapeId, source.sourceAssetId, snapshot);
  if (source.parentVersionId !== source.sourceShapeId || (source.baselineVersionId && source.baselineVersionId !== bound.source.baselineVersionId)) throw new Error('父版本或基准版本不匹配，请重新绑定。');
  if (bound.source.contentSha256 !== source.contentSha256 || bound.source.originalWidth !== source.originalWidth || bound.source.originalHeight !== source.originalHeight) throw new Error('源图版本/hash/尺寸已变化，请重新绑定后再编辑。');
  return bound;
}
