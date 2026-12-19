// Operator-only staging. Do not fetch models on page load or send camera pixels to a third party.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { SLIM_FILES, SLIM_REV, validGraph } from '../src/inference/slimsam.ts'

const target = new URL('../public/models/slimsam/', import.meta.url)
await mkdir(target, { recursive: true })
await rm(new URL('ready.json', target), { force: true })
for (const name of Object.keys(SLIM_FILES)) {
  const path = new URL(name + '.onnx', target)
  const cached = await readFile(path).catch(() => null)
  if (cached && await validGraph(name, Uint8Array.from(cached).buffer)) continue
  const url = 'https://huggingface.co/Xenova/slimsam-77-uniform/resolve/' + SLIM_REV + '/onnx/' + name + '.onnx'
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!res.ok) throw new Error('Could not download ' + name + ' (' + res.status + ')')
  const bytes = await res.arrayBuffer()
  if (!await validGraph(name, bytes)) throw new Error('SlimSAM checksum mismatch for ' + name)
  const tmp = new URL(name + '.' + process.pid + '.tmp', target)
  try {
    await writeFile(tmp, new Uint8Array(bytes), { flag: 'wx' })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}
// The graphs are optional build assets. Keep their license and source with the served files.
const apache = await readFile(new URL('../node_modules/@huggingface/transformers/LICENSE', import.meta.url), 'utf8')
if (!apache.includes('Apache License') || !apache.includes('Version 2.0, January 2004')) {
  throw new Error('Apache 2.0 license text is missing. Check the installed dependencies.')
}
await writeFile(new URL('LICENSE.txt', target), [
  'SlimSAM by Chen et al. https://github.com/czg1225/SlimSAM',
  'ONNX export https://huggingface.co/Xenova/slimsam-77-uniform/tree/' + SLIM_REV,
  'Unmodified vision encoder and prompt encoder / mask decoder.', apache,
].join('\n'))
await writeFile(new URL('ready.json', target), JSON.stringify({ revision: SLIM_REV }))
console.log('Verified both SlimSAM graphs. Rebuild the editor to ship local mask previews.')
