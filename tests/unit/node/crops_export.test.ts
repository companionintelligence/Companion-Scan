/**
 * A detection's photo crop leaves the GLB (wave 25, ticket 0008): exportToGLB sends each crop as its own `crop:<objectId>`
 * part of the upload and writes `thumbnailUrl`, a reference relative to the GLB, in the node's extras, never a data URL.
 * The server then points the reference at the name it stores the scan under (server/scan_crops.ts), which is checked
 * here on the bytes the export sent.
 *
 * exportToGLB runs for real, against stand-ins for FileReader, fetch and the store, as in wp-2a-scanner-tags-export.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/crops_export.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { exportToGLB, jpegOfDataUrl } from '../../../src/export/gltf.ts'
import { glbWithCropsAt } from '../../../server/scan_crops.ts'
import type { DetectionStore, StoredDetection } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { Pose } from '../../../src/ar/provider.ts'

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then((buf) => { this.result = buf; this.onloadend?.() }, (err) => this.onerror?.(err))
  }
}
;(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader

interface Upload { glb: Uint8Array; filename: string; parts: Map<string, { bytes: Uint8Array; type: string; name: string }> }
let lastUpload: Upload | null = null
;(globalThis as unknown as { fetch: unknown }).fetch = async (_url: string, init?: RequestInit) => {
  const body = init?.body as FormData | undefined
  const file = body?.get('file')
  if (body && file instanceof File) {
    const parts = new Map<string, { bytes: Uint8Array; type: string; name: string }>()
    for (const [field, value] of body.entries()) {
      if (field.startsWith('crop:') && value instanceof File) parts.set(field, { bytes: new Uint8Array(await value.arrayBuffer()), type: value.type, name: value.name })
    }
    lastUpload = { glb: new Uint8Array(await file.arrayBuffer()), filename: file.name, parts }
  }
  return new Response(JSON.stringify({ filename: 'stored.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

/** A JPEG's signature, then `length` bytes that do not compress away: a crop of about that size. */
function jpegDataUrl(length: number, seed = 1): { url: string; bytes: Uint8Array } {
  let state = seed
  const bytes = Uint8Array.from({ length: length + 3 }, (_, i) => {
    if (i < 3) return [0xff, 0xd8, 0xff][i]!
    state = (state * 1103515245 + 12345) & 0x7fffffff
    return state & 0xff
  })
  return { url: `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`, bytes }
}

function detection(label: string, thumbnailDataUrl?: string): StoredDetection {
  return {
    label, confidence: 0.9, description: `a ${label}`, bbox: [0.1, 0.1, 0.4, 0.4], detectionId: `det-${label}`, observations: [],
    lastSeenAt: 1, worldPos: { x: 0, y: 0.5, z: -2 }, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1_787_174_311_700,
    ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
  } as StoredDetection
}

function storeOf(entries: Array<[string, StoredDetection]>): DetectionStore {
  const detections = new Map(entries)
  return { sessionId: 'sess-x', serverSessionOfThisRun: null, detections, currentRunDetections: () => detections } as unknown as DetectionStore
}

const CLOUD = {
  count: 10,
  toFloat32Array: () => new Float32Array(30),
  boundingBox: () => ({ min: { x: 0, y: 0, z: -1 }, max: { x: 1, y: 1, z: 0 } }),
  estimateFloorY: () => 0,
} as unknown as PointCloud
const POSES: Pose[] = [{ position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }]

async function exported(entries: Array<[string, StoredDetection]>): Promise<Upload> {
  lastUpload = null
  const log = console.log
  console.log = () => {}
  try {
    await exportToGLB({ store: storeOf(entries), pointCloud: CLOUD, poseHistory: POSES }, { download: false, upload: true, filenamePrefix: 'room-scan' })
  } finally {
    console.log = log
  }
  assert.ok(lastUpload, 'the export reached the upload')
  return lastUpload as Upload
}

function gltfJson(glb: Uint8Array): string {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  return new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))
}

function extrasOf(glb: Uint8Array, name: string): Record<string, unknown> {
  const node = (JSON.parse(gltfJson(glb)) as { nodes: Array<{ name?: string; extras?: Record<string, unknown> }> }).nodes.find((n) => n.name === name)
  assert.ok(node?.extras, `node ${name} is in the GLB`)
  return node.extras
}

test('a crop goes as its own part of the upload, and the GLB references it: no data URL anywhere in its JSON', async () => {
  const chair = jpegDataUrl(20_000, 1)
  const upload = await exported([['chair:0', detection('chair', chair.url)], ['lamp:0', detection('lamp')]])
  assert.equal(gltfJson(upload.glb).includes('data:'), false, 'no data URL in the GLB')
  const stem = upload.filename.replace(/\.glb$/, '')
  assert.match(stem, /^room-scan-\d{4}-\d{2}-\d{2}T/)
  const extras = extrasOf(upload.glb, 'chair_001')
  assert.equal(extras['thumbnailUrl'], `${stem}.crops/chair_001.jpg`)
  assert.equal('thumbnailDataUrl' in extras, false)
  assert.equal(extrasOf(upload.glb, 'lamp_002')['thumbnailUrl'], null, 'an object with no crop references none')

  const part = upload.parts.get('crop:chair_001')
  assert.ok(part, 'the crop is a part of the same body')
  assert.equal(part.type, 'image/jpeg')
  assert.equal(part.name, 'chair_001.jpg')
  assert.deepEqual([...part.bytes], [...chair.bytes])
  assert.deepEqual([...upload.parts.keys()], ['crop:chair_001'])

  // What the server makes of it: the reference under the name the scan is stored as.
  const stored = glbWithCropsAt(upload.glb, `1796780829321_${stem}.glb`, new Set(['chair_001']))
  assert.equal(extrasOf(stored, 'chair_001')['thumbnailUrl'], `1796780829321_${stem}.crops/chair_001.jpg`)
})

test('a scan\'s GLB is the size of its geometry: 30 KB of crops add nothing to it', async () => {
  const bare = await exported([['chair:0', detection('chair')], ['lamp:0', detection('lamp')]])
  const withCrops = await exported([
    ['chair:0', detection('chair', jpegDataUrl(15_000, 2).url)],
    ['lamp:0', detection('lamp', jpegDataUrl(15_000, 3).url)],
  ])
  // Two references of about 50 characters each, and nothing else.
  assert.ok(withCrops.glb.length - bare.glb.length < 200, `${bare.glb.length} bytes bare, ${withCrops.glb.length} with crops`)
})

test('only a JPEG data URL is taken: another picture, or a broken one, is no crop', async () => {
  assert.equal(jpegOfDataUrl('data:image/png;base64,iVBORw0KGgo='), null)
  assert.equal(jpegOfDataUrl('data:image/jpeg;base64,AAAA'), null, 'not a JPEG inside')
  assert.equal(jpegOfDataUrl('data:image/jpeg;base64,%%%'), null)
  const upload = await exported([['mug:0', detection('mug', 'data:image/png;base64,iVBORw0KGgo=')]])
  assert.equal(extrasOf(upload.glb, 'mug_001')['thumbnailUrl'], null)
  assert.equal(upload.parts.size, 0)
})
