/**
 * The lidar layer: a session's measured depth maps fused into one point cloud, `<base>.lidar.glb`, in the scan frame.
 * The worker behind the `depth-reconstruct` job.
 *
 * Inputs are the two depth formats a keyframe can carry, both recorded on its keyframes.jsonl line as `depth`:
 *
 *  - The phone's grid, `kf-NNNNN.depth` (server/keyframe_depth.ts): uint16 millimetres, 0 for none, with the colour
 *    camera's pinhole in JPEG pixels. Under `registration: 'color-frame'` the grid covers the JPEG exactly, so a sample's
 *    ray is the colour camera's and its colour is the JPEG pixel under it. Under `'unverified'` (ARCore) the grid's
 *    relation to the picture is not known, so its samples cannot be placed and the frame is left out.
 *  - A device's measured depth, `kf-NNNNN.sensor-depth.png` (server/keyframe_sensor_depth.ts): 16-bit millimetres along
 *    its own camera's -Z, with that camera's own pose and pinhole. Its colour is the keyframe JPEG's pixel where the
 *    point projects into the colour camera, when the frame says what that camera's pinhole is.
 *
 * Both poses are camera-to-world in the scan frame, looking down -Z with +Y up (docs/pipelines/keyframe-depth.md), so
 * back-projection is u, v, d → (d·(u−cx)/fx, −d·(v−cy)/fy, −d) and then the pose. Frames are taken from the session's
 * majority tracking epoch only: frames of two epochs are not in one coordinate frame (src/shared/keyframe-epoch.ts).
 *
 * Samples are merged in cubic cells of `voxelM` (1.5 cm by default): a point is the mean of its cell's samples, its
 * colour the mean of the coloured ones (linear light), `_KEYFRAME` the index of the first keyframe that saw it, and
 * `_CONFIDENCE` how many keyframes saw it over FULL_CONFIDENCE_VIEWS, capped at 1. No depth format here carries a
 * per-sample confidence (neither ARKit's confidence map nor any other is uploaded), so support across views is the
 * measure there is; the manifest says which one this is.
 */
import { Document, NodeIO, Primitive, VertexLayout } from '@gltf-transform/core'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import { inflateDepth } from '../keyframe_depth.ts'
import { deriveIntrinsics, poseToMatrix, readKeyframes, type KeyframeRecord } from '../splat/splat_train_dataset.ts'
import { writeRunnerManifest } from '../run_with_deadline.ts'
import { majorityEpoch, recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { LAYERS_HIDDEN_BY_DEFAULT } from '../../src/world/layers.ts'
import {
  DEPTH_RECONSTRUCT_MANIFEST_SUFFIX,
  LAYER_NODE_NAMES,
  layerFileName,
  scanFileBase,
  type ScanLayerRecord,
} from '../../src/shared/scan-layers.ts'
import type { DepthReconstructManifest } from '../../src/world/types.ts'
import { scanGlbOnDisk, upsertScanLayer, writeFileAtomically } from './scan_layers.ts'
import { srgbToLinear } from './splat_layer.ts'

export const DEFAULT_LIDAR_VOXEL_M = 0.015
export const DEFAULT_LIDAR_MIN_RANGE_M = 0.1
/** Beyond this a phone's LiDAR is noise, and a headset's depth is coarse. */
export const DEFAULT_LIDAR_MAX_RANGE_M = 6
/** The number of keyframes that must see a cell for `_CONFIDENCE` to read 1. */
export const FULL_CONFIDENCE_VIEWS = 3
/** Cells the layer keeps at most. A room at 1.5 cm is a few hundred thousand; this is a cap on a runaway, not a budget. */
export const MAX_LIDAR_CELLS = 4_000_000
/** Linear mid grey, for a point no keyframe image coloured. */
const UNCOLOURED = srgbToLinear(0.5)

/** An RGBA image, row 0 at the top. */
export interface DecodedImage {
  width: number
  height: number
  data: Uint8Array | Uint8ClampedArray
}

export interface LidarLayerOptions {
  sessionDir: string
  /** The directory the scan is in: the layer, its index and the manifest go beside it. */
  scansDir: string
  /** The scan's file name, `<base>.glb`. */
  scanFile: string
  voxelM?: number
  minRangeM?: number
  maxRangeM?: number
  provenance?: { sessionId?: string; scanId?: string }
  signal?: AbortSignal
  /** For tests: decodes a keyframe JPEG. Defaults to jimp, which the server already uses to read frames. */
  _decodeImage?: (bytes: Uint8Array) => Promise<DecodedImage | null>
}

export interface LidarLayerResult {
  status: 'ok' | 'skipped' | 'error'
  manifest: DepthReconstructManifest
  /** The layer file's name, when status is 'ok'. */
  layerFile?: string
  record?: ScanLayerRecord
}

/** One depth map, ready to back-project: samples in millimetres, row 0 at the top. */
interface DepthFrame {
  keyframeIndex: number
  width: number
  height: number
  samplesMm: Uint16Array
  /** The depth camera's pinhole, in depth pixels. */
  fx: number
  fy: number
  cx: number
  cy: number
  /** Camera-to-world, row-major. */
  pose: number[][]
  nearM?: number
  farM?: number
  /** How a sample finds its colour. */
  colour: { kind: 'registered' } | { kind: 'project'; worldToCamera: number[][]; fx: number; fy: number; cx: number; cy: number } | null
}

/** The fused cloud, ready to write. */
export interface FusedCloud {
  positions: Float32Array<ArrayBuffer>
  colors: Float32Array<ArrayBuffer>
  confidence: Uint8Array<ArrayBuffer>
  keyframes: Uint16Array<ArrayBuffer> | Float32Array<ArrayBuffer>
  coloured: number
  truncated: boolean
}

/** Shared by the layer writer and the room worker, including captures that
 * have measurements and photos but do not yet have a standalone GLB. */
export async function fuseRegisteredDepth(
  opts: Pick<LidarLayerOptions, 'sessionDir' | 'signal' | '_decodeImage'>,
  records: KeyframeRecord[],
  params: { voxelM: number; minRangeM: number; maxRangeM: number },
) {
  const withDepth = records.filter((record) => depthRecordOf(record) !== null)
  const skipped: Record<string, number> = {}
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  const epoch = majorityEpoch(withDepth.filter(hasUsablePose).map(recordEpoch))
  const fusion = new CellFusion(params.voxelM)
  const sources = new Set<string>()
  let used = 0
  for (const record of withDepth) {
    if (opts.signal?.aborted) throw new Error('depth-reconstruct was stopped')
    if (!hasUsablePose(record)) { skip('no-pose'); continue }
    if (recordEpoch(record) !== epoch) { skip('other-tracking-epoch'); continue }
    const frame = await loadDepthFrame(opts.sessionDir, record, skip)
    if (!frame) continue
    const image = frame.colour ? await loadImage(opts.sessionDir, record, opts._decodeImage) : null
    if (frame.colour?.kind === 'project' && image) {
      const intrinsics = colourPinhole(record, image)
      if (intrinsics) Object.assign(frame.colour, intrinsics)
      else frame.colour = null
    }
    const before = fusion.samples
    fuseFrame(fusion, frame, frame.colour ? image : null, params)
    if (fusion.samples === before) { skip('no-depth-in-range'); continue }
    used += 1
    const source = depthRecordOf(record)!['source']
    if (typeof source === 'string' && source) sources.add(source)
  }
  const keyframes = { withDepth: withDepth.length, used, skipped }
  return { cloud: fusion.finish(), keyframes, sources, used }
}

export async function runLidarLayer(opts: LidarLayerOptions): Promise<LidarLayerResult> {
  const started = Date.now()
  const params = {
    voxelM: clampNumber(opts.voxelM, DEFAULT_LIDAR_VOXEL_M, 0.005, 0.1),
    minRangeM: clampNumber(opts.minRangeM, DEFAULT_LIDAR_MIN_RANGE_M, 0, 10),
    maxRangeM: clampNumber(opts.maxRangeM, DEFAULT_LIDAR_MAX_RANGE_M, 0.2, 50),
  }
  const manifestPath = `${opts.scansDir}/${scanFileBase(opts.scanFile)}${DEPTH_RECONSTRUCT_MANIFEST_SUFFIX}`
  const base: DepthReconstructManifest = {
    schemaVersion: 1,
    tool: 'depth-fusion',
    status: 'error',
    createdAt: new Date().toISOString(),
    params,
    sessionId: opts.provenance?.sessionId,
    scanId: opts.provenance?.scanId,
    confidence: { source: 'multi-view-support', fullConfidenceViews: FULL_CONFIDENCE_VIEWS },
  }
  const finish = async (manifest: DepthReconstructManifest, extra: Omit<LidarLayerResult, 'status' | 'manifest'> = {}): Promise<LidarLayerResult> => {
    manifest.timing = { elapsedMs: Date.now() - started }
    await writeRunnerManifest(manifestPath, manifest, 'depth-reconstruct')
    return { status: manifest.status, manifest, ...extra }
  }

  try {
    if (!(await scanGlbOnDisk(opts.scansDir, opts.scanFile))) {
      return await finish({
        ...base,
        status: 'skipped',
        skippedReason: 'this scan has no GLB yet, and a layer is kept beside it',
        remediation: 'Run depth-reconstruct again once a reconstruction has written the scan\'s GLB.',
      })
    }
    const records = await readKeyframes(opts.sessionDir)
    const withDepth = records.filter((record) => depthRecordOf(record) !== null)
    if (withDepth.length === 0) {
      return await finish({
        ...base,
        status: 'skipped',
        keyframes: { withDepth: 0, used: 0, skipped: {} },
        skippedReason: 'this capture session has no depth maps',
        remediation: 'Capture on a phone with a LiDAR scanner, or a headset that records its depth, and run depth-reconstruct again.',
      })
    }

    const { cloud, keyframes, sources, used } = await fuseRegisteredDepth(opts, withDepth, params)
    if (cloud.positions.length === 0) {
      return await finish({
        ...base,
        status: 'skipped',
        keyframes,
        skippedReason: 'no depth sample could be placed in the scan frame',
        remediation: 'See `keyframes.skipped` for why each depth map was left out. A depth map needs its keyframe\'s pose, and a phone\'s depth needs `registration: color-frame`.',
      })
    }

    const file = layerFileName(opts.scanFile, 'lidar-points')
    const record = lidarLayerRecord({
      file,
      count: cloud.positions.length / 3,
      createdAt: base.createdAt,
      source: {
        job: 'depth-reconstruct',
        sessionId: opts.provenance?.sessionId ?? null,
        keyframes: used,
        depthSources: [...sources].sort(),
        voxelM: params.voxelM,
        confidence: 'multi-view-support',
      },
    })
    const bytes = await writeLidarLayerGlb(cloud, record)
    await writeFileAtomically(`${opts.scansDir}/${file}`, bytes)
    await upsertScanLayer(opts.scansDir, opts.scanFile, record)
    return await finish({
      ...base,
      status: 'ok',
      layerPath: file,
      pointCount: record.count,
      colouredPoints: cloud.coloured,
      ...(cloud.truncated ? { truncated: true } : {}),
      keyframes,
      depthSources: [...sources].sort(),
    }, { layerFile: file, record })
  } catch (err) {
    return await finish({ ...base, status: 'error', error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Whether a session holds a depth map this layer can place: a phone grid registered to its picture, or a device's
 * measured depth with its own camera. A finalize asks before it queues a run.
 */
export async function sessionHasFusableDepth(sessionDir: string): Promise<boolean> {
  return (await readKeyframes(sessionDir)).some((record) => {
    const depth = depthRecordOf(record)
    return depth !== null && (depth['kind'] === 'z' || depth['registration'] === 'color-frame')
  })
}

/** The record a lidar layer carries, in its file and in the index. */
export function lidarLayerRecord(input: { file: string; count: number; createdAt: string; source: ScanLayerRecord['source'] }): ScanLayerRecord {
  const name = LAYER_NODE_NAMES['lidar-points']
  return {
    id: name,
    type: 'lidar-points',
    layerType: 'depth',
    label: 'LiDAR points',
    visibleByDefault: !LAYERS_HIDDEN_BY_DEFAULT.has('depth'),
    encodedInGlb: false,
    file: input.file,
    node: name,
    encoding: 'gltf-points',
    frame: 'scan',
    units: 'm',
    producer: 'companion-scan depth-reconstruct',
    count: input.count,
    createdAt: input.createdAt,
    source: input.source,
  }
}

/**
 * The layer GLB: one node named `lidar-points` at the scene root with no transform (the points are in the scan frame
 * already), one POINTS primitive. POSITION float32, COLOR_0 linear float32 RGB, `_CONFIDENCE` normalized ubyte, and
 * `_KEYFRAME` as unsigned shorts (unsigned int is not a vertex attribute type glTF wants), floats past 65535.
 */
export async function writeLidarLayerGlb(cloud: FusedCloud, record: ScanLayerRecord): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const prim = doc.createPrimitive()
    .setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', doc.createAccessor('POSITION').setType('VEC3').setArray(cloud.positions).setBuffer(buffer))
    .setAttribute('COLOR_0', doc.createAccessor('COLOR_0').setType('VEC3').setArray(cloud.colors).setBuffer(buffer))
    .setAttribute('_CONFIDENCE', doc.createAccessor('_CONFIDENCE').setType('SCALAR').setArray(cloud.confidence).setNormalized(true).setBuffer(buffer))
    .setAttribute('_KEYFRAME', doc.createAccessor('_KEYFRAME').setType('SCALAR').setArray(cloud.keyframes).setBuffer(buffer))
  const mesh = doc.createMesh(record.node).addPrimitive(prim)
  const node = doc.createNode(record.node).setMesh(mesh).setExtras({ layer: record })
  doc.getRoot().setDefaultScene(doc.createScene(record.node).addChild(node))
  return new NodeIO().setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)
}

// ── Reading one depth map ────────────────────────────────────────────────────────────────────

export function depthRecordOf(record: KeyframeRecord): Record<string, unknown> | null {
  const depth = (record as unknown as Record<string, unknown>)['depth']
  if (!depth || typeof depth !== 'object' || Array.isArray(depth)) return null
  return typeof (depth as Record<string, unknown>)['file'] === 'string' ? depth as Record<string, unknown> : null
}

export function hasUsablePose(record: KeyframeRecord): boolean {
  const p = record.pose?.position
  const q = record.pose?.rotation
  return !!p && !!q && [p.x, p.y, p.z, q.x, q.y, q.z, q.w].every((v) => typeof v === 'number' && Number.isFinite(v))
    && Math.hypot(q.x!, q.y!, q.z!, q.w!) > 0.5
}

function keyframeIndexOf(record: KeyframeRecord): number {
  if (typeof record.index === 'number' && Number.isInteger(record.index) && record.index >= 0) return record.index
  const match = /^kf-(\d{5})\.jpg$/.exec(record.file ?? '')
  return match ? Number(match[1]) : 0
}

export async function loadDepthFrame(sessionDir: string, record: KeyframeRecord, skip: (reason: string) => void): Promise<DepthFrame | null> {
  const depth = depthRecordOf(record)!
  const file = depth['file'] as string
  if (!/^kf-\d{5}\.(depth|sensor-depth\.png)$/.test(file)) { skip('unknown-depth-file'); return null }
  let bytes: Uint8Array
  try {
    bytes = await fs.readFile(`${sessionDir}/${file}`)
  } catch {
    skip('depth-file-missing')
    return null
  }
  if ('depthSha256' in record && record.depthSha256 != null && createHash('sha256').update(bytes).digest('hex') !== record.depthSha256) {
    skip('depth-hash-mismatch')
    return null
  }
  const keyframeIndex = keyframeIndexOf(record)

  if (depth['kind'] === 'z') {
    // A device's measured depth: its own camera, pose and pinhole.
    const pose = depth['pose'] as KeyframeRecord['pose']
    const k = depth['intrinsics'] as Record<string, unknown> | undefined
    const pinhole = k && [k['fx'], k['fy'], k['cx'], k['cy']].every((v) => typeof v === 'number' && Number.isFinite(v)) && (k['fx'] as number) > 0 && (k['fy'] as number) > 0
    if (!pose || !hasUsablePose({ pose }) || !pinhole) { skip('sensor-depth-without-pose-or-pinhole'); return null }
    let png: { width: number; height: number; data: Uint16Array }
    try {
      png = decodeGray16Png(bytes)
    } catch {
      skip('sensor-depth-unreadable')
      return null
    }
    if ((depth.width != null && depth.width !== png.width) || (depth.height != null && depth.height !== png.height)) {
      skip('depth-size-mismatch')
      return null
    }
    return {
      keyframeIndex,
      width: png.width,
      height: png.height,
      samplesMm: png.data,
      fx: k!['fx'] as number,
      fy: k!['fy'] as number,
      cx: k!['cx'] as number,
      cy: k!['cy'] as number,
      pose: poseToMatrix(pose),
      nearM: typeof depth['nearM'] === 'number' ? depth['nearM'] : undefined,
      farM: typeof depth['farM'] === 'number' ? depth['farM'] : undefined,
      colour: hasUsablePose(record) ? { kind: 'project', worldToCamera: invertRigid(poseToMatrix(record.pose!)), fx: 0, fy: 0, cx: 0, cy: 0 } : null,
    }
  }

  // The phone's grid.
  if (depth['registration'] !== 'color-frame') { skip('depth-not-registered-to-colour'); return null }
  const width = depth['width']
  const height = depth['height']
  const k = depth['intrinsics'] as Record<string, unknown> | undefined
  const encoding = depth['encoding']
  if (typeof width !== 'number' || typeof height !== 'number' || !k || (encoding !== 'deflate' && encoding !== 'raw')) {
    skip('depth-record-incomplete')
    return null
  }
  const [fx, fy, cx, cy, imageW, imageH] = ['fx', 'fy', 'cx', 'cy', 'width', 'height'].map((key) => k[key])
  if (![fx, fy, cx, cy, imageW, imageH].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
    skip('depth-record-incomplete')
    return null
  }
  let raw: Uint8Array
  try {
    raw = await inflateDepth(bytes, encoding, width * height * 2)
  } catch {
    skip('depth-file-unreadable')
    return null
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const samplesMm = new Uint16Array(width * height)
  for (let i = 0; i < samplesMm.length; i++) samplesMm[i] = view.getUint16(i * 2, true)
  // Under color-frame the grid spans the picture, so its pinhole is the picture's scaled by the ratio of the two grids.
  const sx = width / (imageW as number)
  const sy = height / (imageH as number)
  return {
    keyframeIndex,
    width,
    height,
    samplesMm,
    fx: (fx as number) * sx,
    fy: (fy as number) * sy,
    cx: (cx as number) * sx,
    cy: (cy as number) * sy,
    pose: poseToMatrix(record.pose!),
    colour: { kind: 'registered' },
  }
}

async function loadImage(
  sessionDir: string,
  record: KeyframeRecord,
  decode: ((bytes: Uint8Array) => Promise<DecodedImage | null>) | undefined,
): Promise<DecodedImage | null> {
  if (!record.file || !/^kf-\d{5}\.jpg$/.test(record.file)) return null
  try {
    const bytes = await fs.readFile(`${sessionDir}/${record.file}`)
    return await (decode ?? decodeJpeg)(bytes)
  } catch {
    return null
  }
}

/** The colour camera's pinhole in the decoded image's pixels, when the keyframe says what it is. */
function colourPinhole(record: KeyframeRecord, image: DecodedImage): { fx: number; fy: number; cx: number; cy: number } | null {
  const k = record.intrinsics
  // A guessed field of view would colour points from the wrong pixels; leave them grey instead.
  if (!k || !((typeof k.fx === 'number' && k.fx > 0) || (typeof k.fovYDeg === 'number' && k.fovYDeg > 0))) return null
  const derived = deriveIntrinsics(k, image.width, image.height)
  return { fx: derived.flX, fy: derived.flY, cx: derived.cx, cy: derived.cy }
}

type JimpModule = { fromBuffer(input: Buffer): Promise<{ bitmap: DecodedImage }> }
let jimpCache: JimpModule | null | undefined

async function decodeJpeg(bytes: Uint8Array): Promise<DecodedImage | null> {
  if (jimpCache === undefined) {
    try {
      jimpCache = (await import('jimp') as unknown as { Jimp: JimpModule }).Jimp ?? null
    } catch {
      jimpCache = null
    }
  }
  if (!jimpCache) return null
  const image = await jimpCache.fromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  return { width: image.bitmap.width, height: image.bitmap.height, data: image.bitmap.data }
}

/**
 * The samples of a 16-bit greyscale PNG (the sensor-depth format: big-endian, row 0 at the top). Only that kind is
 * read; anything else throws. No library: node's zlib and the five PNG row filters are all it takes.
 */
export function decodeGray16Png(bytes: Uint8Array): { width: number; height: number; data: Uint16Array } {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < 8 || signature.some((b, i) => bytes[i] !== b)) throw new Error('not a PNG')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0, height = 0, bitDepth = 0, colourType = -1, interlace = 0
  const idat: Uint8Array[] = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const start = offset + 8
    if (start + length > bytes.length) throw new Error('truncated PNG chunk')
    if (type === 'IHDR') {
      width = view.getUint32(start)
      height = view.getUint32(start + 4)
      bitDepth = bytes[start + 8]
      colourType = bytes[start + 9]
      interlace = bytes[start + 12]
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(start, start + length))
    } else if (type === 'IEND') {
      break
    }
    offset = start + length + 4
  }
  if (bitDepth !== 16 || colourType !== 0 || interlace !== 0 || width === 0 || height === 0) {
    throw new Error('not a 16-bit greyscale, non-interlaced PNG')
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 2
  if (raw.length < height * (stride + 1)) throw new Error('PNG image data is short')
  const out = new Uint16Array(width * height)
  let previous = new Uint8Array(stride)
  let current = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    for (let x = 0; x < stride; x++) {
      const value = raw[rowStart + 1 + x]
      const left = x >= 2 ? current[x - 2] : 0
      const up = previous[x]
      const upLeft = x >= 2 ? previous[x - 2] : 0
      let predicted: number
      switch (filter) {
        case 0: predicted = 0; break
        case 1: predicted = left; break
        case 2: predicted = up; break
        case 3: predicted = (left + up) >> 1; break
        case 4: {
          const p = left + up - upLeft
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft)
          predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
          break
        }
        default: throw new Error(`unknown PNG filter ${filter}`)
      }
      current[x] = (value + predicted) & 0xff
    }
    for (let x = 0; x < width; x++) out[y * width + x] = (current[x * 2] << 8) | current[x * 2 + 1]
    ;[previous, current] = [current, previous]
  }
  return { width, height, data: out }
}

// ── Fusing ───────────────────────────────────────────────────────────────────────────────────

/** sRGB byte → linear, once. */
const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255))

/** Cells are keyed by three 17-bit signed indices in one safe integer: ±65536 cells, ±980 m at 1.5 cm. */
const CELL_SPAN = 131072
const CELL_HALF = 65536

/**
 * The cells, as columns of typed arrays indexed by a slot per cell, so a few million cells do not each cost an object.
 * Frames are fused one after another, so "a new keyframe sees this cell" is `lastFrame[slot] !== frame`.
 */
export class CellFusion {
  readonly voxelM: number
  samples = 0
  truncated = false
  private slots = new Map<number, number>()
  private size = 0
  private sum = new Float64Array(0)
  private colourSum = new Float32Array(0)
  private colourCount = new Uint32Array(0)
  private count = new Uint32Array(0)
  private views = new Uint16Array(0)
  private lastFrame = new Int32Array(0)
  private firstKeyframe = new Int32Array(0)
  private frame = -1

  constructor(voxelM: number) {
    this.voxelM = voxelM
    this.grow(1024)
  }

  beginFrame(): void {
    this.frame += 1
  }

  add(x: number, y: number, z: number, colour: [number, number, number] | null, keyframeIndex: number): void {
    const ix = Math.floor(x / this.voxelM), iy = Math.floor(y / this.voxelM), iz = Math.floor(z / this.voxelM)
    if (Math.abs(ix) >= CELL_HALF || Math.abs(iy) >= CELL_HALF || Math.abs(iz) >= CELL_HALF) return
    const key = ((ix + CELL_HALF) * CELL_SPAN + (iy + CELL_HALF)) * CELL_SPAN + (iz + CELL_HALF)
    let slot = this.slots.get(key)
    if (slot === undefined) {
      if (this.size >= MAX_LIDAR_CELLS) {
        this.truncated = true
        return
      }
      if (this.size >= this.count.length) this.grow(this.count.length * 2)
      slot = this.size++
      this.slots.set(key, slot)
      this.lastFrame[slot] = -1
      this.firstKeyframe[slot] = keyframeIndex
    }
    this.samples += 1
    this.sum[slot * 3] += x
    this.sum[slot * 3 + 1] += y
    this.sum[slot * 3 + 2] += z
    this.count[slot] += 1
    if (this.lastFrame[slot] !== this.frame) {
      this.lastFrame[slot] = this.frame
      if (this.views[slot] < 0xffff) this.views[slot] += 1
    }
    if (colour) {
      this.colourSum[slot * 3] += colour[0]
      this.colourSum[slot * 3 + 1] += colour[1]
      this.colourSum[slot * 3 + 2] += colour[2]
      this.colourCount[slot] += 1
    }
  }

  finish(): FusedCloud {
    const n = this.size
    const positions = new Float32Array(n * 3)
    const colors = new Float32Array(n * 3)
    const confidence = new Uint8Array(n)
    let maxKeyframe = 0
    for (let i = 0; i < n; i++) maxKeyframe = Math.max(maxKeyframe, this.firstKeyframe[i])
    const keyframes = maxKeyframe <= 0xffff ? new Uint16Array(n) : new Float32Array(n)
    let coloured = 0
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        positions[i * 3 + c] = this.sum[i * 3 + c] / this.count[i]
        colors[i * 3 + c] = this.colourCount[i] > 0 ? Math.min(1, this.colourSum[i * 3 + c] / this.colourCount[i]) : UNCOLOURED
      }
      if (this.colourCount[i] > 0) coloured += 1
      confidence[i] = Math.round(Math.min(1, this.views[i] / FULL_CONFIDENCE_VIEWS) * 255)
      keyframes[i] = this.firstKeyframe[i]
    }
    return { positions, colors, confidence, keyframes, coloured, truncated: this.truncated }
  }

  private grow(capacity: number): void {
    const grown = <T extends Float64Array | Float32Array | Uint32Array | Uint16Array | Int32Array>(old: T, width: number, make: (n: number) => T): T => {
      const next = make(capacity * width)
      next.set(old)
      return next
    }
    this.sum = grown(this.sum, 3, (n) => new Float64Array(n))
    this.colourSum = grown(this.colourSum, 3, (n) => new Float32Array(n))
    this.colourCount = grown(this.colourCount, 1, (n) => new Uint32Array(n))
    this.count = grown(this.count, 1, (n) => new Uint32Array(n))
    this.views = grown(this.views, 1, (n) => new Uint16Array(n))
    this.lastFrame = grown(this.lastFrame, 1, (n) => new Int32Array(n))
    this.firstKeyframe = grown(this.firstKeyframe, 1, (n) => new Int32Array(n))
  }
}

/** Back-projects one depth map into the cells. */
export function fuseFrame(
  fusion: CellFusion,
  frame: DepthFrame,
  image: DecodedImage | null,
  params: { minRangeM: number; maxRangeM: number },
): void {
  fusion.beginFrame()
  const m = frame.pose
  const near = Math.max(params.minRangeM, frame.nearM ?? 0)
  const far = Math.min(params.maxRangeM, frame.farM ?? Infinity)
  const colour: [number, number, number] = [0, 0, 0]
  for (let j = 0; j < frame.height; j++) {
    for (let i = 0; i < frame.width; i++) {
      const mm = frame.samplesMm[j * frame.width + i]
      if (mm === 0) continue
      const d = mm / 1000
      if (d < near || d > far) continue
      // The camera looks down -Z with +Y up; v grows downward in the image.
      const cx = ((i + 0.5 - frame.cx) / frame.fx) * d
      const cy = -((j + 0.5 - frame.cy) / frame.fy) * d
      const cz = -d
      const x = m[0][0] * cx + m[0][1] * cy + m[0][2] * cz + m[0][3]
      const y = m[1][0] * cx + m[1][1] * cy + m[1][2] * cz + m[1][3]
      const z = m[2][0] * cx + m[2][1] * cy + m[2][2] * cz + m[2][3]
      let hasColour = false
      if (image && frame.colour?.kind === 'registered') {
        hasColour = samplePixel(image, ((i + 0.5) / frame.width) * image.width, ((j + 0.5) / frame.height) * image.height, colour)
      } else if (image && frame.colour?.kind === 'project') {
        const w = frame.colour.worldToCamera
        const px = w[0][0] * x + w[0][1] * y + w[0][2] * z + w[0][3]
        const py = w[1][0] * x + w[1][1] * y + w[1][2] * z + w[1][3]
        const pz = w[2][0] * x + w[2][1] * y + w[2][2] * z + w[2][3]
        if (pz < -1e-6) {
          const u = frame.colour.fx * (px / -pz) + frame.colour.cx
          const v = frame.colour.fy * (-py / -pz) + frame.colour.cy
          hasColour = samplePixel(image, u, v, colour)
        }
      }
      fusion.add(x, y, z, hasColour ? colour : null, frame.keyframeIndex)
    }
  }
}

function samplePixel(image: DecodedImage, u: number, v: number, out: [number, number, number]): boolean {
  const px = Math.floor(u)
  const py = Math.floor(v)
  if (px < 0 || py < 0 || px >= image.width || py >= image.height) return false
  const at = (py * image.width + px) * 4
  out[0] = SRGB_TO_LINEAR[image.data[at]]
  out[1] = SRGB_TO_LINEAR[image.data[at + 1]]
  out[2] = SRGB_TO_LINEAR[image.data[at + 2]]
  return true
}

/** World-to-camera from a rigid camera-to-world (poseToMatrix normalizes its quaternion, so R⁻¹ = Rᵀ). */
function invertRigid(m: number[][]): number[][] {
  const r = [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]]
  const t = [m[0][3], m[1][3], m[2][3]]
  return [
    [r[0][0], r[0][1], r[0][2], -(r[0][0] * t[0] + r[0][1] * t[1] + r[0][2] * t[2])],
    [r[1][0], r[1][1], r[1][2], -(r[1][0] * t[0] + r[1][1] * t[1] + r[1][2] * t[2])],
    [r[2][0], r[2][1], r[2][2], -(r[2][0] * t[0] + r[2][1] * t[1] + r[2][2] * t[2])],
    [0, 0, 0, 1],
  ]
}

function clampNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}
