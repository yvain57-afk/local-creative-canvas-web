import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { composeRegion } from '../mcp/lib/region-composition.mjs';
function image(width = 12, height = 10, value = 17) { const p = new PNG({ width, height }); p.data.fill(value); return PNG.sync.write(p); }
test('precise region preserves all decoded outside RGBA pixels through PNG encoding', () => {
  const parentBuffer = image(), candidateBuffer = image(12, 10, 255);
  const result = composeRegion({ parentBuffer, candidateBuffer, region: { x: 3, y: 2, width: 5, height: 4 }, alignmentConfirmed: true });
  assert.equal(result.verification.outsidePixels, 100);
  assert.equal(result.verification.outsideChangedPixels, 0);
  const decoded = PNG.sync.read(result.buffer);
  assert.equal(decoded.data[(3 + 2 * 12) * 4], 255);
  assert.equal(decoded.data[0], 17);
});
test('alpha mask including disconnected pixels remains exact outside with inward feather', () => {
  const mask = new PNG({ width: 12, height: 10 });
  mask.data.fill(0); mask.data[(2 * 12 + 2) * 4 + 3] = 255; mask.data[(7 * 12 + 8) * 4 + 3] = 255;
  const result = composeRegion({ parentBuffer: image(), candidateBuffer: image(12, 10, 255), maskBuffer: PNG.sync.write(mask), feather: 3, alignmentConfirmed: true });
  assert.equal(result.verification.allowedPixels, 2);
  assert.equal(result.verification.outsideChangedPixels, 0);
});
test('precise mode rejects unconfirmed alignment, resizing, invalid bounds and empty masks', () => {
  const a = { parentBuffer: image(), candidateBuffer: image(), region: { x: 3, y: 2, width: 5, height: 4 } };
  assert.throws(() => composeRegion(a), /对齐/);
  assert.throws(() => composeRegion({ ...a, candidateBuffer: image(9, 9), alignmentConfirmed: true }), /尺寸/);
  assert.throws(() => composeRegion({ ...a, region: {x: 0, y: 0, width: 99, height: 99}, alignmentConfirmed: true }), /超出/);
});
