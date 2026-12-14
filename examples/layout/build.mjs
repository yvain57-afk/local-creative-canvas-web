import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
export function render() {
  const layout = read('../../mcp/lib/web-image-layout.mjs').replace(
    'export function',
    'function',
  )
  const credits = [read('../../LICENSE'), read('../../NOTICE.md')]
    .join('\n')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const template = read('template.html')
  return template
    .replace('/* insert layout */', () => layout)
    .replace('@@credits@@', () => credits)
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (!process.argv[2]) throw new Error('Pass an output HTML path')
  writeFileSync(process.argv[2], render())
}
