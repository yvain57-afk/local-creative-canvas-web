import { PNG } from 'pngjs';
import { z } from 'zod';

export const regionSchema = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), width: z.number().int().positive(), height: z.number().int().positive() });
function colorChunks(buffer) {
  if (!buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('unsupported: precise composition requires PNG copies of both parent and candidate.');
  const retained = [];
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('ascii', offset + 4, offset + 8);
    if (offset + length + 12 > buffer.length) throw new Error('Corrupt PNG chunk.');
    if (['iCCP', 'cICP', 'mDCv', 'cLLi'].includes(type)) throw new Error('unsupported: embedded ICC/HDR color profile; explicitly convert a copy to 8-bit sRGB first.');
    if (type === 'IHDR' && buffer[offset + 16] !== 8) throw new Error('unsupported: precise composition requires 8-bit PNG.');
    if (['sRGB', 'gAMA', 'cHRM'].includes(type)) retained.push(buffer.subarray(offset, offset + length + 12));
    offset += length + 12;
  }
  return retained;
}

// Mask alpha is the complete allowed region. Feathering only contracts inward.
// Candidate pixels outside it never enter the result.
export function composeRegion({ parentBuffer, candidateBuffer, maskBuffer, region, feather = 0, alignmentConfirmed = false }) {
  if (!alignmentConfirmed) throw new Error('请先确认同尺寸候选与父版本已经对齐，不能隐式缩放或配准。');
  const colors = colorChunks(parentBuffer);
  const candidateColors = colorChunks(candidateBuffer);
  if (!Buffer.concat(colors).equals(Buffer.concat(candidateColors))) throw new Error('unsupported: parent and candidate color metadata differ; explicitly convert aligned copies to a common 8-bit sRGB profile.');
  for (const buffer of [parentBuffer, candidateBuffer, ...(maskBuffer ? [maskBuffer] : [])]) {
    if (buffer.length < 33 || buffer.readUInt32BE(16) * buffer.readUInt32BE(20) > 16_000_000) throw new Error('Precise composition supports at most 16 MP PNG.');
  }
  const parent = PNG.sync.read(parentBuffer), candidate = PNG.sync.read(candidateBuffer);
  const { width, height } = parent;
  if (candidate.width !== width || candidate.height !== height) throw new Error('候选尺寸与父版本不同，精确模式不会拉伸。');
  if (Boolean(region) === Boolean(maskBuffer)) throw new Error('Specify exactly one pixel rectangle or alpha-mask PNG.');
  if (!Number.isInteger(feather) || feather < 0 || feather > 64) throw new Error('Feather must be 0–64 pixels.');
  const weights = new Uint8Array(width * height);
  if (maskBuffer) {
    const mask = PNG.sync.read(maskBuffer);
    if (mask.width !== width || mask.height !== height) throw new Error('掩膜尺寸与父版本不同。');
    for (let p = 0; p < weights.length; p++) weights[p] = mask.data[p * 4 + 3];
  } else {
    const r = regionSchema.parse(region);
    if (r.x + r.width > width || r.y + r.height > height) throw new Error('允许区域超出原图。');
    for (let y = r.y; y < r.y + r.height; y++) weights.fill(255, y * width + r.x, y * width + r.x + r.width);
  }
  if (feather) {
    const distance = new Uint16Array(weights.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const p = y * width + x;
      distance[p] = !weights[p] ? 0 : Math.min(x ? distance[p - 1] : 0, y ? distance[p - width] : 0) + 1;
    }
    for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
      const p = y * width + x;
      if (weights[p]) { distance[p] = Math.min(distance[p], (x + 1 < width ? distance[p + 1] : 0) + 1, (y + 1 < height ? distance[p + width] : 0) + 1); weights[p] = Math.round(weights[p] * Math.min(1, distance[p] / (feather + 1))); }
    }
  }
  const output = new PNG({ width, height });
  output.data = Buffer.from(parent.data);
  let allowedPixels = 0;
  for (let p = 0; p < weights.length; p++) {
    if (!weights[p]) continue;
    allowedPixels++;
    const a = weights[p] / 255;
    for (let c = 0; c < 4; c++) output.data[p * 4 + c] = Math.round(parent.data[p * 4 + c] * (1 - a) + candidate.data[p * 4 + c] * a);
  }
  if (!allowedPixels) throw new Error('允许区域为空，未创建版本。');
  const encoded = PNG.sync.write(output, { colorType: 6 });
  const buffer = Buffer.concat([encoded.subarray(0, 33), ...colors, encoded.subarray(33)]);
  const decoded = PNG.sync.read(buffer);
  let outsidePixels = 0, outsideChangedPixels = 0;
  for (let p = 0; p < weights.length; p++) if (!weights[p]) {
    outsidePixels++;
    if (!decoded.data.subarray(p * 4, p * 4 + 4).equals(parent.data.subarray(p * 4, p * 4 + 4))) outsideChangedPixels++;
  }
  if (outsideChangedPixels) throw new Error('区域外像素不一致，拒绝交付。');
  return { buffer, verification: { width, height, allowedPixels, outsidePixels, outsideChangedPixels, lossless: true, colorMetadataPreserved: true } };
}
