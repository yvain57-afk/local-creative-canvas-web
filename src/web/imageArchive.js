// ZIP STORE preserves the original compressed image bytes, without recompressing
// pixels or asking the browser to allow a series of separate downloads.
const encoder = new TextEncoder()
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function header(length, signature) {
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer)
  view.setUint32(0, signature, true)
  return { bytes, view }
}
export function archiveFileName(name, index) {
  const clean = String(name || '图片.png').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').slice(0, 180) || '图片.png'
  return `${String(index + 1).padStart(3, '0')}-${clean}`
}
export function createImageArchive(entries) {
  if (!entries.length || entries.length > 65535) throw new Error('所选图片数量超出ZIP支持范围，请分批下载')
  const parts = [], directory = []
  let offset = 0, directorySize = 0
  for (const [index, entry] of entries.entries()) {
    if (!(entry.data instanceof Uint8Array)) throw new Error('图片原始数据不完整，未生成下载包')
    const name = encoder.encode(archiveFileName(entry.name, index)), size = entry.data.byteLength, crc = crc32(entry.data)
    if (size > 0xffffffff || offset + 30 + name.length + size > 0xffffffff) throw new Error('下载包超过4GB，请分批选择图片')
    const local = header(30, 0x04034b50), central = header(46, 0x02014b50)
    local.view.setUint16(4, 20, true); local.view.setUint16(6, 0x0800, true)
    local.view.setUint16(12, 33, true) // 1980-01-01, valid DOS date
    local.view.setUint32(14, crc, true); local.view.setUint32(18, size, true); local.view.setUint32(22, size, true); local.view.setUint16(26, name.length, true)
    central.view.setUint16(4, 20, true); central.view.setUint16(6, 20, true); central.view.setUint16(8, 0x0800, true)
    central.view.setUint16(14, 33, true); central.view.setUint32(16, crc, true); central.view.setUint32(20, size, true); central.view.setUint32(24, size, true)
    central.view.setUint16(28, name.length, true); central.view.setUint32(42, offset, true)
    parts.push(local.bytes, name, entry.data); directory.push(central.bytes, name)
    offset += 30 + name.length + size; directorySize += 46 + name.length
  }
  if (offset + directorySize > 0xffffffff) throw new Error('下载包超过4GB，请分批选择图片')
  const end = header(22, 0x06054b50)
  end.view.setUint16(8, entries.length, true); end.view.setUint16(10, entries.length, true)
  end.view.setUint32(12, directorySize, true); end.view.setUint32(16, offset, true)
  return new Blob([...parts, ...directory, end.bytes], { type: 'application/zip' })
}
export function downloadArchive(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
