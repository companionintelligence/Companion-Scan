/**
 * Export in the phone apps: their web view writes no file for a blob download, so a refused upload must not say the
 * phone kept a copy. exportToGLB then answers savedLocally false, and the page words and labels the result by it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-native-export-copy.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { exportToGLB } from '../../../src/export/gltf.ts'
import { packOfflineScan } from '../../../src/export/offline-glb.ts'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { Scene, Mesh, BoxGeometry, MeshBasicMaterial } from 'three'
import type { DetectionStore } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then(
      (buf) => {
        this.result = buf
        this.onloadend?.()
      },
      (err) => this.onerror?.(err),
    )
  }
}

let clicks = 0
const globals = globalThis as unknown as { FileReader: unknown; fetch: unknown; document: unknown; Capacitor?: unknown }
globals.FileReader = NodeFileReader

test('offline GLB matches the normal exporter byte for byte even when local FileReader is unavailable', async () => {
  const scene = new Scene()
  for (const name of ['Empty', 'Kitchen · 橱柜', 'Shelf']) {
    if (name !== 'Empty') {
      const part = new Mesh(new BoxGeometry(), new MeshBasicMaterial())
      part.userData = { label: name, dimensionsEstimated: true }
      scene.add(part)
    }
    const before = await new GLTFExporter().parseAsync(scene, { binary: true })
    try {
      globals.FileReader = class { constructor() { throw new Error('Offline') } }
      assert.deepEqual(await packOfflineScan(scene), before)
    } finally { globals.FileReader = NodeFileReader }
  }
})
globals.fetch = async () => new Response('refused', { status: 500 })
globals.document = {
  createElement: () => ({ click: () => { clicks += 1 }, remove: () => {} }),
  body: { appendChild: () => {} },
}
// The download revokes its blob URL ten seconds later, which must not hold the test run open.
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = ((handler: () => void, ms?: number) => realSetTimeout(handler, ms).unref()) as unknown as typeof setTimeout

const store = { sessionId: 'sess-native-copy', detections: new Map(), currentRunDetections: () => new Map(), serverSessionOfThisRun: null } as unknown as DetectionStore
const pointCloud = {
  count: 24,
  toFloat32Array: () => Float32Array.from({ length: 72 }, (_, i) => (i % 3 === 1 ? 0 : 0.1 * Math.floor(i / 3))),
  boundingBox: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 2.3, y: 1, z: 1 } }),
  estimateFloorY: () => 0,
} as unknown as PointCloud

const exportOnce = () => exportToGLB({ store, pointCloud, poseHistory: [] }, { download: true, upload: true })

test('an interrupted or truncated final read never downloads or sends a broken model', async () => {
  const fetch = globals.fetch
  let sends = 0
  globals.fetch = async () => { sends++; return new Response(null, { status: 500 }) }
  clicks = 0
  try {
    for (const broken of ['aborted', 'truncated'] as const) {
      let reads = 0
      globals.FileReader = class extends NodeFileReader {
        override readAsArrayBuffer(blob: Blob): void {
          if (++reads === 1) return super.readAsArrayBuffer(blob)
          // FileReader fires loadend on abort too. Three forwards the final result to onDone.
          void blob.arrayBuffer().then(bytes => {
            this.result = broken === 'aborted' ? null : bytes.slice(0, -4)
            this.onloadend?.()
          })
        }
      }
      await assert.rejects(exportOnce(), /incomplete GLB/i, broken)
      assert.equal(reads, 2)
      assert.equal(clicks, 0)
      assert.equal(sends, 0)
    }
  } finally {
    globals.FileReader = NodeFileReader
    globals.fetch = fetch
  }
})

test('a stalled export releases the walk for retry and ignores late completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let resume!: () => void
  let started!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  const fetch = globals.fetch
  let sends = 0
  globals.fetch = async () => { sends++; return new Response(null, { status: 500 }) }
  clicks = 0
  globals.FileReader = class extends NodeFileReader {
    override readAsArrayBuffer(blob: Blob): void {
      resume = () => super.readAsArrayBuffer(blob)
      started()
    }
  }
  try {
    const pending = exportOnce()
    await waiting
    t.mock.timers.tick(60_000)
    await assert.rejects(pending, /timed out preparing the GLB/i)
    globals.FileReader = NodeFileReader
    resume()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clicks, 0)
    assert.equal(sends, 0)
  } finally {
    globals.FileReader = NodeFileReader
    globals.fetch = fetch
  }
})

test('the phone apps write no download, and a refused upload says no copy was saved there', async () => {
  for (const platform of ['ios', 'android']) {
    globals.Capacitor = { isNativePlatform: () => true, getPlatform: () => platform }
    clicks = 0
    const result = await exportOnce()
    assert.equal(result.upload, 'failed', platform)
    assert.equal(result.savedLocally, false, platform)
    assert.equal(clicks, 0, `${platform}: nothing is clicked`)
  }
  delete globals.Capacitor
  clicks = 0
  const browser = await exportOnce()
  assert.equal(browser.savedLocally, true, 'control: a browser downloads the file')
  assert.equal(clicks, 1)
})

test('the scanner labels a refused export "Saved on device" only when the device has the copy', () => {
  const page = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(page, /const msg = result\.keptOnDevice\s+\? \(fromHeadset \? 'Saved here · Server refused upload' : 'Server did not take the scan — it is kept on this phone'\)\s+: result\.savedLocally\s+\? 'Scan saved locally — server sync failed'\s+: 'Export failed — server rejected it and no local copy was saved'/)
  assert.match(page, /return \{ outcome: result\.savedLocally \|\| result\.keptOnDevice \? 'local-only' : 'failed' \}/)
})
