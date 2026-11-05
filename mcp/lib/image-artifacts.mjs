import { createHash } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { extname } from 'node:path';

export const contentHash = buffer => createHash('sha256').update(buffer).digest('hex');
export async function inspectImageFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024 * 1024) throw new Error('Image must be a regular local file under 128 MB.');
  const buffer = await readFile(path), extension = extname(path).toLowerCase();
  let image, decodeState = 'verified';
  if (extension === '.png') {
    if (buffer.length < 33 || buffer.readUInt32BE(16) * buffer.readUInt32BE(20) > 64_000_000) throw new Error('PNG is corrupt or oversized.');
    image = PNG.sync.read(buffer);
  }
  else if (extension === '.jpg' || extension === '.jpeg') image = jpeg.decode(buffer, { useTArray: true, maxResolutionInMP: 64, maxMemoryUsageInMB: 256 });
  else if (extension === '.webp' && buffer.length >= 30 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buffer.toString('ascii', 12, 16);
    if (kind === 'VP8X') image = { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
    else if (kind === 'VP8L' && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21); image = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else if (kind === 'VP8 ' && buffer[23] === 0x9d && buffer[24] === 1 && buffer[25] === 0x2a) image = { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    decodeState = 'renderer_required';
  }
  if (!image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1 || image.height < 1 || image.width * image.height > 64_000_000) throw new Error('Unsupported, corrupt or oversized image.');
  return { path: await realpath(path), width: image.width, height: image.height, bytes: info.size, sha256: contentHash(buffer), decodeState };
}
