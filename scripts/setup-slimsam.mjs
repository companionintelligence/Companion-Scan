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
await writeFile(new URL('ready.json', target), JSON.stringify({ revision: SLIM_REV }))
console.log('Verified both SlimSAM graphs. Rebuild the editor to ship local mask previews.')
