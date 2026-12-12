/**
 * The scan the LiDAR layer's GLB tests export, and the readers they read the file back with: shared by
 * tests/unit/node/lidar_layer_glb.test.ts (what `exportToGLB` writes) and lidar_layer_optimize.test.ts (what the server's
 * `optimizeScan` leaves of it), so that both hold the one file shape, made by the real exporter.
 *
 * The scan is the detections-and-cloud-and-path one `wp-c-glb-sizes.test.ts` exports, with a LiDAR cloud on it when a test
 * gives one. Nothing here is a real capture, and no point has a place a person has been: the points are two flat grids.
 */
import assert from 'node:assert/strict'
import { Accessor, Document, NodeIO, Primitive, type Node as GltfNode } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { exportToGLB } from '../../../../src/export/gltf.ts'
import { LidarCloud, type LidarSource } from '../../../../src/scene/lidar-cloud.ts'
import { LIDAR_NODE_TYPE } from '../../../../src/shared/lidar-glb.ts'
import type { DetectionStore } from '../../../../src/scene/store.ts'
import type { PointCloud } from '../../../../src/scene/pointcloud.ts'
import type { Pose } from '../../../../src/ar/provider.ts'
import type { WorldDetection } from '../../../../src/spatial/resolver.ts'

export const SESSION_ID = 'sess-layer-glb'

// ─── Shims: exportToGLB runs in node with a FileReader and an upload fetch, put back when the export is done ───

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

/** Runs `run` with the exporter's progress lines and the glTF tools' notes off, and puts the console back whatever happens. */
export async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const { log, warn } = console
  console.log = () => {}
  console.warn = () => {}
  try {
    return await run()
  } finally {
    console.log = log
    console.warn = warn
  }
}

// ─── The scan the exporter is given ────────────────────────────────────────

function detection(label: string, x: number, captureIndex: number): WorldDetection {
  return {
    label,
    confidence: 0.9,
    description: `a ${label}`,
    bbox: [0.1, 0.1, 0.4, 0.4],
    worldPos: { x, y: 0, z: -1 },
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    captureTimestamp: 1787174311700,
    captureIndex,
  } as WorldDetection
}

function storeStub(): DetectionStore {
  const live = new Map<string, WorldDetection>([['chair:0', detection('chair', 0, 2)], ['lamp:1', detection('lamp', 1.5, 3)]])
  return { sessionId: SESSION_ID, serverSessionOfThisRun: SESSION_ID, detections: live, currentRunDetections: () => live } as unknown as DetectionStore
}

export const FEATURE_POINTS = 24

function pointCloudStub(): PointCloud {
  const positions = new Float32Array(FEATURE_POINTS * 3)
  for (let i = 0; i < FEATURE_POINTS; i++) {
    positions[i * 3] = i * 0.1
    positions[i * 3 + 1] = i * 0.05
    positions[i * 3 + 2] = -i * 0.1
  }
  return {
    count: FEATURE_POINTS,
    toFloat32Array: () => positions,
    boundingBox: () => ({ min: { x: 0, y: 0, z: -2.3 }, max: { x: 2.3, y: 1.15, z: 0 } }),
    estimateFloorY: () => 0,
  } as unknown as PointCloud
}

function pose(z: number): Pose {
  return { position: { x: 0, y: 1.5, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } } as unknown as Pose
}

// ─── The LiDAR points ──────────────────────────────────────────────────────

export const SOURCE: LidarSource = { stride: 4, minConfidence: 1, minDepthM: 0.2, maxDepthM: 5, depthWidth: 256, depthHeight: 192 }

/** The width of the cells a point's confidence and red are decided by (below). */
const CELL_M = 0.5

/**
 * The confidence level (0, 1 or 2) the fixture gives a point, and its red byte: both decided by where the point is, so that after
 * any pass that moves points or drops some, a point's confidence and colour can be rebuilt from its position and compared with
 * what the file says. The fixture's points sit 0.05 m from a cell edge at the nearest, far more than a quantizer's step.
 */
export const levelAt = (x: number): number => Math.floor(x / CELL_M) % 3
export const redAt = (x: number): number => (Math.floor(x / CELL_M) * 37) % 256

/** A grid of points on a plane, 0.1 m apart: `across` of them along x and `along` along the other axis. */
function plane(kind: 'wall' | 'floor', across: number, along: number, green: number) {
  const xyz = new Float32Array(across * along * 3)
  const rgb = new Uint8Array(across * along * 3)
  const confidence = new Uint8Array(across * along)
  let n = 0
  for (let j = 0; j < along; j++) {
    for (let i = 0; i < across; i++) {
      const x = 0.05 + 0.1 * i
      xyz[n * 3] = x
      // A wall stands in z = -2 and rises in y; a floor lies in y = 0 and runs back in z.
      xyz[n * 3 + 1] = kind === 'wall' ? 0.05 + 0.1 * j : 0
      xyz[n * 3 + 2] = kind === 'wall' ? -2 : -0.05 - 0.1 * j
      rgb[n * 3] = redAt(x)
      rgb[n * 3 + 1] = green
      rgb[n * 3 + 2] = 200
      confidence[n] = levelAt(x)
      n++
    }
  }
  return { xyz, rgb, confidence }
}

/** Two epochs of 1,000 points each: a wall in epoch 0 and a floor in epoch 1, the second recorded after a tracking discontinuity. */
export function twoEpochCloud(cloud = new LidarCloud()): LidarCloud {
  cloud.add({ ...plane('wall', 40, 25, 60), source: SOURCE }, 0)
  cloud.add(plane('floor', 40, 25, 180), 1)
  return cloud
}

// ─── Exporting, and reading the file back ──────────────────────────────────

export interface Exported {
  glb: Uint8Array
  /** `scenes[0].extras`: the scene extras of the file. */
  scene: Record<string, unknown>
  /** The text the server stores as the scan's sidecar, parsed. */
  sidecar: Record<string, unknown>
  /** The same text, as it was sent. */
  sidecarText: string
}

export async function exportScan(lidarCloud?: LidarCloud | null): Promise<Exported> {
  let uploadedGlb: Uint8Array | null = null
  let uploadedMetadata: string | null = null
  const globals = globalThis as unknown as Record<string, unknown>
  const before = { FileReader: Object.getOwnPropertyDescriptor(globals, 'FileReader'), fetch: Object.getOwnPropertyDescriptor(globals, 'fetch') }
  Object.defineProperty(globals, 'FileReader', { value: NodeFileReader, configurable: true, writable: true })
  Object.defineProperty(globals, 'fetch', {
    configurable: true,
    writable: true,
    value: async (_url: string, init?: RequestInit) => {
      const body = init?.body as FormData | undefined
      const file = body?.get('file')
      if (file instanceof Blob) uploadedGlb = new Uint8Array(await file.arrayBuffer())
      const metadata = body?.get('metadata')
      if (typeof metadata === 'string') uploadedMetadata = metadata
      return new Response(JSON.stringify({ filename: 'stored.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })
  try {
    await quietly(() =>
      exportToGLB(
        {
          store: storeStub(),
          pointCloud: pointCloudStub(),
          poseHistory: [pose(0), pose(-0.5), pose(-1)],
          ...(lidarCloud === undefined ? {} : { lidarCloud }),
        },
        { download: false, upload: true },
      ),
    )
  } finally {
    for (const [name, descriptor] of Object.entries(before)) {
      if (descriptor) Object.defineProperty(globals, name, descriptor)
      else delete globals[name]
    }
  }
  assert.ok(uploadedGlb, 'no GLB reached the upload path')
  assert.ok(uploadedMetadata, 'no metadata reached the upload path')
  const json = glbJson(uploadedGlb)
  return { glb: uploadedGlb, scene: json.scenes[0]!.extras, sidecar: JSON.parse(uploadedMetadata) as Record<string, unknown>, sidecarText: uploadedMetadata }
}

export interface GlbJson {
  nodes: Array<{ name?: string; mesh?: number; children?: number[] }>
  meshes: unknown[]
  accessors: unknown[]
  materials?: unknown[]
  scenes: Array<{ extras: Record<string, unknown> }>
}

/** A GLB's JSON chunk, without a full glTF parse. */
export function glbJson(glb: Uint8Array): GlbJson {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))))
}

/** How a file's nodes read in order: the name (or none), `*` for a mesh, the number of children. */
export function nodeOutline(glb: Uint8Array): string[] {
  return glbJson(glb).nodes.map((node) => `${node.name ?? '(unnamed)'}${node.mesh !== undefined ? '*' : ''}${node.children ? ` >${node.children.length}` : ''}`)
}

export const exportIo = new NodeIO().registerExtensions(ALL_EXTENSIONS)

export const extrasOf = (node: GltfNode): Record<string, unknown> => node.getExtras() as Record<string, unknown>

/** The node's own extras, or the nearest ancestor's that say what it is: `quantize()` may hoist a mesh into an unnamed child. */
export function typeOf(node: GltfNode | null): unknown {
  for (let at = node; at; at = at.getParentNode() as GltfNode | null) {
    const type = extrasOf(at)['type']
    if (type !== undefined) return type
  }
  return undefined
}

/** The Points nodes of the LiDAR layer in a document, by the type their extras say, and by the epoch their nearest extras say. */
export function lidarPoints(doc: Document): Array<{ node: GltfNode; epoch: number; primitive: Primitive }> {
  const found: Array<{ node: GltfNode; epoch: number; primitive: Primitive }> = []
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh || typeOf(node) !== LIDAR_NODE_TYPE) continue
    let epoch: unknown
    for (let at: GltfNode | null = node; at && epoch === undefined; at = at.getParentNode() as GltfNode | null) epoch = extrasOf(at)['epoch']
    for (const primitive of mesh.listPrimitives()) found.push({ node, epoch: epoch as number, primitive })
  }
  return found.sort((a, b) => a.epoch - b.epoch)
}

/** Every point of an accessor as a world-space [x, y, z], the way a viewer places it: dequantized, then through the node's matrix. */
export function worldPositions(node: GltfNode, accessor: Accessor): number[][] {
  const m = node.getWorldMatrix()
  const out: number[][] = []
  const at = [0, 0, 0]
  for (let i = 0; i < accessor.getCount(); i++) {
    accessor.getElement(i, at)
    const [x, y, z] = at as [number, number, number]
    out.push([m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!])
  }
  return out
}

export const keysOf = (record: Record<string, unknown>): string[] => Object.keys(record).sort()
