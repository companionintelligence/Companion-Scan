import type { Scene } from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'

// WebKit under network loss can fail even local Blob reads. Three's binary
// writer reads two Blobs via FileReader.onloadend and can hang on a null result.
// Scans without embedded textures already have every byte in memory. Use
// Three's JSON path and collect those buffers before it converts them to URIs.
export async function packOfflineScan(scene: Scene): Promise<ArrayBuffer> {
  const exporter = new GLTFExporter()
  let chunks: ArrayBuffer[] | undefined
  let bufferDefs: { byteLength: number }[] | undefined
  exporter.register(writer => ({
    afterParse() {
      // Only this exporter's writer is adapted. Check the pinned Three layout
      // before touching it, and reject deferred image bytes instead of dropping them.
      const output = writer as typeof writer & {
        buffers: ArrayBuffer[]
        json: { buffers?: { byteLength: number }[], images?: unknown[] }
        pending: unknown[]
      }
      if (!Array.isArray(output.buffers) || !Array.isArray(output.pending) || output.pending.length ||
          !output.json || output.json.images?.length || (output.json.buffers?.length ?? 0) !== Number(!!output.buffers.length) ||
          output.buffers.some(buffer => !(buffer instanceof ArrayBuffer))) throw Error('Unsupported offline GLB layout')
      chunks = output.buffers
      bufferDefs = output.json.buffers
      output.buffers = []
      if (bufferDefs) output.json.buffers = []
    },
  }))
  const json = await exporter.parseAsync(scene, { binary: false, includeCustomExtensions: false })
  if (json instanceof ArrayBuffer || !chunks) throw Error('Missing offline GLB data')
  const bytes = chunks.reduce((size, chunk) => size + chunk.byteLength, 0)
  if (bufferDefs) {
    bufferDefs[0]!.byteLength = bytes
    json['buffers'] = bufferDefs
  }
  const encoded = new TextEncoder().encode(JSON.stringify(json))
  const padded = (n: number) => Math.ceil(n / 4) * 4
  const binStart = 20 + padded(encoded.length)
  const size = binStart + 8 + padded(bytes)
  if (!Number.isSafeInteger(size) || size > 0xffffffff) throw Error('GLB too large')
  const glb = new ArrayBuffer(size)
  const view = new DataView(glb)
  const dst = new Uint8Array(glb)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, size, true)
  view.setUint32(12, padded(encoded.length), true)
  view.setUint32(16, 0x4e4f534a, true)
  dst.set(encoded, 20)
  dst.fill(0x20, 20 + encoded.length, binStart)
  view.setUint32(binStart, padded(bytes), true)
  view.setUint32(binStart + 4, 0x004e4942, true)
  let offset = binStart + 8
  for (const chunk of chunks) {
    dst.set(new Uint8Array(chunk), offset)
    offset += chunk.byteLength
  }
  return glb
}
