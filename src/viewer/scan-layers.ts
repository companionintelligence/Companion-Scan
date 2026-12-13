/**
 * A scan's layers, as the layer contract gives them: the LiDAR points and the Gaussian splat the server keeps beside a
 * scan's GLB, each in its own file, and the records that say what each one is.
 *
 *  - `<base>.lidar.glb`: one node `lidar-points`, one POINTS primitive with POSITION, COLOR_0 (linear RGB), `_CONFIDENCE`
 *    (0 to 1) and, sometimes, `_KEYFRAME`.
 *  - `<base>.splat.glb`: one node `gaussian-splat`, one POINTS primitive carrying `KHR_gaussian_splatting`
 *    (./khr-splat.ts). The node's TRS places the splat in the scan's frame.
 *  - Every layer node carries `extras.layer` = { id, type, file, node, encoding, frame: 'scan', units: 'm', producer,
 *    count, createdAt, source }. GLTFLoader puts a node's extras in `userData`, so the record is `userData.layer`. A layer
 *    the server moved or placed again keeps its id and createdAt and gets `updatedAt`, which tells the editor to draw it
 *    again (./scan-layers-panel.ts).
 *  - The server lists a scan's records at GET /scans/<base>.glb/layers as { scan, layers }, serves each file like the
 *    scan's other derived files (GET /scans/<file>), and the whole scan with its layers at GET /scans/<base>.glb/bundle.glb.
 *
 * The layer types and the records' field names are the contract's own (../shared/scan-layers.ts), which the server writes by.
 *
 * Pure, apart from three.js's object types, so the rules are tested without a page (tests/unit/server/editor_scan_layers.test.ts).
 */
import * as THREE from 'three'
import { isKhrSplatPoints, khrSplatPointsIn, khrSplatShDegreeOf } from './khr-splat.ts'
import { SPLAT_BUDGETS, type SplatDeviceClass } from './splat-budget.ts'
import { formatBytes } from './splat-layer.ts'
import { LAYER_NODE_NAMES, type ScanLayerRecord as ContractRecord, type ScanLayerType } from '../shared/scan-layers.ts'

export type { ScanLayerType }

export const SCAN_LAYER_TYPES = Object.keys(LAYER_NODE_NAMES) as readonly ScanLayerType[]

export const SCAN_LAYER_LABELS: Record<ScanLayerType, string> = {
  'lidar-points': 'LiDAR points',
  'gaussian-splat': 'Gaussian splat',
}

/** A field of the contract's record, by name: a renamed or removed one fails the typecheck here. */
type ContractField<Name extends keyof ContractRecord> = Name

/**
 * One layer record, as this editor reads it: each field is null when the record leaves it out or gives it in a form
 * this editor does not read.
 *  - `file` is the layer's file, a bare name beside the scan's GLB, and `node` the name of its node in that file.
 *  - `producer` and `source` are read to one line each: who made it, and what from.
 *  - `updatedAt` is when the server last moved or placed the layer again (ISO time); null for one it has not.
 */
export type ScanLayerRecord = Pick<ContractRecord, 'id' | 'type'>
  & Record<ContractField<'file' | 'node' | 'encoding' | 'frame' | 'units' | 'producer' | 'createdAt' | 'updatedAt' | 'source'>, string | null>
  & Record<ContractField<'count'>, number | null>

/** A scan's layer list, read: the records this editor knows the type of, and how many it skipped. */
export interface ScanLayerList {
  /** The scan the server says the list is for (`<base>.glb`), or null when it does not say. */
  scan: string | null
  layers: ScanLayerRecord[]
  /** Records of a type this editor does not draw, or with no id: listed nowhere, counted here. */
  skipped: number
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

function producerLine(value: unknown): string | null {
  if (typeof value === 'string') return text(value)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = value as Record<string, unknown>
    return text(fields['name']) ?? text(fields['kind'])
  }
  return null
}

function sourceLine(value: unknown): string | null {
  if (typeof value === 'string') return text(value)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = value as Record<string, unknown>
    return text(fields['file']) ?? text(fields['name']) ?? text(fields['kind'])
  }
  return null
}

/** True for a layer type this editor draws. */
export function isScanLayerType(value: unknown): value is ScanLayerType {
  return typeof value === 'string' && (SCAN_LAYER_TYPES as readonly string[]).includes(value)
}

/** A layer record, or null for anything that is not one this editor can use: no id, or a type it does not draw. */
export function readLayerRecord(value: unknown): ScanLayerRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const fields = value as Record<string, unknown>
  const id = text(fields['id'])
  const type = fields['type']
  if (!id || !isScanLayerType(type)) return null
  const count = fields['count']
  return {
    id,
    type,
    file: text(fields['file']),
    node: text(fields['node']),
    encoding: text(fields['encoding']),
    frame: text(fields['frame']),
    units: text(fields['units']),
    producer: producerLine(fields['producer']),
    count: typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : null,
    createdAt: text(fields['createdAt']),
    updatedAt: text(fields['updatedAt']),
    source: sourceLine(fields['source']),
  }
}

/** The body of GET /scans/<base>.glb/layers, read, or null when it is not a layer list at all. Duplicate ids keep the first. */
export function readScanLayerList(value: unknown): ScanLayerList | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const fields = value as Record<string, unknown>
  const entries = fields['layers']
  if (!Array.isArray(entries)) return null
  const layers: ScanLayerRecord[] = []
  let skipped = 0
  for (const entry of entries) {
    const record = readLayerRecord(entry)
    if (!record || layers.some((kept) => kept.id === record.id)) skipped += 1
    else layers.push(record)
  }
  return { scan: text(fields['scan']), layers, skipped }
}

/**
 * Why a layer cannot be placed on its scan, or null when it can. The scan's root places the scan's frame in the Place,
 * so a layer goes under it only when it is in that frame and in metres. A record that leaves either out is read as the
 * contract's: 'scan' and 'm'.
 */
export function layerPlacementProblem(record: Pick<ScanLayerRecord, 'frame' | 'units'>): string | null {
  if (record.frame !== null && record.frame !== 'scan') return `It is in the frame "${record.frame}", not the scan's, so it is not placed.`
  if (record.units !== null && record.units !== 'm') return `It is in "${record.units}", not metres, so it is not placed.`
  return null
}

/**
 * The bytes of a splat layer of `count` gaussians as the server writes it: every attribute float32 (POSITION 12,
 * ROTATION 16, SCALE 12, OPACITY 4, the SH DC 12, and 12 for each coefficient of degrees 1 to `shDegree`) and the float32
 * VEC4 COLOR_0 fallback (16). It is also about what each copy the editor makes on the way to Spark takes. A degree that
 * is not known is taken as 3, the largest, as estimateRawPlyBytes (./splat-budget.ts) takes it.
 */
export function estimateSplatLayerBytes(count: number, shDegree?: number | null): number {
  const degree = shDegree === 0 || shDegree === 1 || shDegree === 2 ? shDegree : 3
  return count * (72 + 12 * ((degree + 1) ** 2 - 1))
}

/** Where a limit holds: the 'phone' class is every coarse primary pointer, tablets included (as describeSplatRefusal says it). */
function budgetWhere(deviceClass: SplatDeviceClass): string {
  return deviceClass === 'phone' ? 'on phones and tablets' : 'on desktops'
}

/**
 * Why `count` gaussians are not drawn on this class of device, or null when they may be (or the count is not known): the
 * trained splat's gaussian limit (./splat-budget.ts). `where` says where the limit holds, for a page that applies a class
 * other than its own pointer's (the headset editor, ./xr-scan-layers.ts).
 */
export function splatCountProblem(count: number | null, deviceClass: SplatDeviceClass, where = budgetWhere(deviceClass)): string | null {
  const { maxSplats } = SPLAT_BUDGETS[deviceClass]
  if (count === null || count <= maxSplats) return null
  return `Not drawn here: ${count.toLocaleString()} gaussians, over the ${maxSplats.toLocaleString()} limit ${where}.`
}

/**
 * Why a splat layer of `count` gaussians is not drawn on this class of device, or null when it may be. The trained
 * splat's limits (./splat-budget.ts) hold for a splat layer too, both of them, as checkSplatBudget applies them: the
 * gaussian count, and the bytes, worked out here from the count ({@link estimateSplatLayerBytes}). The editor reads the
 * whole layer into memory before Spark draws it. Without `shDegree` the bytes are the most the count could take; with
 * it (the file's own), about what they take, and the reason names the degree. A count that is not known is not refused
 * here; the caller checks the file's own count once read. A listed record is checked by {@link splatRecordProblem}.
 */
export function splatBudgetProblem(
  count: number | null,
  deviceClass: SplatDeviceClass,
  shDegree?: number | null,
  where = budgetWhere(deviceClass),
): string | null {
  const { maxBytes } = SPLAT_BUDGETS[deviceClass]
  if (count === null) return null
  const over = splatCountProblem(count, deviceClass, where)
  if (over) return over
  const bytes = estimateSplatLayerBytes(count, shDegree)
  if (bytes <= maxBytes) return null
  const size = shDegree === undefined || shDegree === null
    ? `up to ${formatBytes(bytes)} for ${count.toLocaleString()} gaussians`
    : `about ${formatBytes(bytes)} for ${count.toLocaleString()} gaussians at SH degree ${shDegree}`
  return `Not drawn here: ${size}, over the ${formatBytes(maxBytes)} limit ${where}.`
}

/**
 * Why a listed splat layer of `count` gaussians cannot be drawn on this class of device at any SH degree, or null when it
 * may fit: over the gaussian limit, or over the byte limit even at degree 0, 72 bytes a gaussian. A record does not say
 * its degree, and the trainer's default is 2 (BRUSH_SH_DEGREE, server/splat/splat_train.ts), so a switch that assumed 3
 * would refuse layers a phone can draw. One that may fit is read: its file is held to the byte limit as it is read
 * ({@link readBodyWithin}), and its own count and degree are checked before it is converted ({@link splatBudgetProblem}).
 */
export function splatRecordProblem(count: number | null, deviceClass: SplatDeviceClass, where = budgetWhere(deviceClass)): string | null {
  const { maxBytes } = SPLAT_BUDGETS[deviceClass]
  if (count === null) return null
  const over = splatCountProblem(count, deviceClass, where)
  if (over) return over
  const least = estimateSplatLayerBytes(count, 0)
  if (least <= maxBytes) return null
  return `Not drawn here: ${count.toLocaleString()} gaussians take at least ${formatBytes(least)}, over the ${formatBytes(maxBytes)} limit ${where}.`
}

/** Why a splat file of `bytes` bytes is not read on this class of device, or null when it may be (or its size is not known). */
export function splatBytesProblem(bytes: number | null, deviceClass: SplatDeviceClass, where = budgetWhere(deviceClass)): string | null {
  const { maxBytes } = SPLAT_BUDGETS[deviceClass]
  if (bytes === null || bytes <= maxBytes) return null
  return `Not drawn here: the file is ${formatBytes(bytes)}, over the ${formatBytes(maxBytes)} limit ${where}.`
}

/**
 * Why the splats of a loaded glTF scene, together, are not drawn on this class of device, or null: their count and their
 * bytes at each one's SH degree, checked before any of them is read for Spark. The limit is per file, as it is per
 * artifact for the trained splat.
 */
export function gltfSplatBudgetProblem(root: THREE.Object3D, deviceClass: SplatDeviceClass): string | null {
  let count = 0
  let degree = 0
  for (const points of khrSplatPointsIn(root)) {
    const position = points.geometry.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
    count += position?.count ?? 0
    degree = Math.max(degree, khrSplatShDegreeOf(points))
  }
  return splatBudgetProblem(count, deviceClass, degree)
}

/** The size a response says its body is (Content-Length), or null when it does not say. */
export function declaredLength(headers: { get(name: string): string | null }): number | null {
  const value = headers.get('content-length')?.trim()
  if (!value || !/^\d+$/.test(value)) return null
  const length = Number(value)
  return Number.isSafeInteger(length) ? length : null
}

/**
 * A file this device's limits refuse, or one the editor cannot draw, as its file says: the message says why in full, for
 * a row or a status line to show as it is. Asking for the same file again would be refused again; a load that fails for
 * any other reason throws a plain Error.
 */
export class RefusedHere extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefusedHere'
  }
}

/** Whether a body is sent encoded: its Content-Length is then the encoded size, not what the body holds. */
function encodedBody(headers: { get(name: string): string | null }): boolean {
  const encoding = headers.get('content-encoding')?.trim().toLowerCase()
  return !!encoding && encoding !== 'identity'
}

/**
 * A response's body, read only while it stays within this class of device's byte limit (./splat-budget.ts), else
 * {@link RefusedHere}. A Content-Length over the limit is refused before anything is read. Without one, or when the body
 * is encoded (a compressed body's Content-Length is its size on the wire, and fetch hands over what it decodes to), the
 * body is read a chunk at a time and refused as soon as it runs past the limit. Either way, what is left of it is
 * cancelled, so it is not downloaded. `where` says where the limit holds, as {@link splatCountProblem}'s does.
 *
 * Every layer file and external splat GLB is read through this: the desktop editor's (./scan-layers-panel.ts, and
 * loadGlbSplats in ./viewer.ts) and the headset editor's (./xr-scan-layers.ts).
 */
export async function readBodyWithin(response: Response, deviceClass: SplatDeviceClass, where = budgetWhere(deviceClass)): Promise<ArrayBuffer> {
  const { maxBytes } = SPLAT_BUDGETS[deviceClass]
  const declared = declaredLength(response.headers)
  const over = splatBytesProblem(declared, deviceClass, where)
  if (over) {
    await response.body?.cancel().catch(() => undefined)
    throw new RefusedHere(over)
  }
  const reader = declared !== null && !encodedBody(response.headers) ? null : response.body?.getReader()
  if (!reader) return await response.arrayBuffer()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new RefusedHere(`Not drawn here: the file runs past the ${formatBytes(maxBytes)} limit ${where}.`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes.buffer
}

/** GET path of a scan's layer list. `filename` is the scan's GLB, `<base>.glb`. */
export function scanLayersPath(filename: string): string {
  return `/scans/${encodeURIComponent(filename)}/layers`
}

/** GET path of a scan's layered GLB: the scan with every layer in one file. */
export function scanBundlePath(filename: string): string {
  return `/scans/${encodeURIComponent(filename)}/bundle.glb`
}

/**
 * The file name a download of the layered GLB is saved under: the name the bundle route gives it in its
 * Content-Disposition, which a browser takes over the link's own, so the two say the same.
 */
export function scanBundleDownloadName(filename: string): string {
  return `${filename.replace(/\.glb$/i, '')}.bundle.glb`
}

/**
 * GET path of a layer's file, or null when the record names none this editor will fetch. The contract names a bare file
 * beside the scan's GLB, and `/scans/<name>` names the same file. Only a plain name is fetched: no `/` or `\` (another
 * folder), not `.` or `..` and no other name that starts with a dot. A `/scans/` path may not hold a `%` either: it would
 * already be encoded, and `%2e%2e` is `..` once the server decodes it. Anything else (another folder, another server) is
 * not fetched: the headset sends its access token with the request. The name is encoded once, here.
 */
export function scanLayerFilePath(record: Pick<ScanLayerRecord, 'file'>): string | null {
  const file = record.file
  if (!file) return null
  const underScans = file.startsWith('/scans/')
  const name = underScans ? file.slice('/scans/'.length) : file
  if (name === '' || name.includes('/') || name.includes('\\') || name.startsWith('.')) return null
  if (underScans && name.includes('%')) return null
  return `/scans/${encodeURIComponent(name)}`
}

/** The layer record GLTFLoader kept from a node's extras (`userData.layer`), or null. */
export function layerRecordOf(obj: THREE.Object3D): ScanLayerRecord | null {
  return readLayerRecord((obj.userData as { layer?: unknown }).layer)
}

/** The transform from `root` down to `node`, as one matrix: where a layer file's node puts its points in the scan frame. */
export function layerTransformFrom(node: THREE.Object3D, root: THREE.Object3D): THREE.Matrix4 {
  const chain: THREE.Object3D[] = []
  for (let current: THREE.Object3D | null = node; current && current !== root; current = current.parent) chain.push(current)
  const matrix = new THREE.Matrix4()
  for (let i = chain.length - 1; i >= 0; i--) {
    chain[i]!.updateMatrix()
    matrix.multiply(chain[i]!.matrix)
  }
  return matrix
}

/** True when `obj` or a node above it inside `root` has the glTF name `name` (GLTFLoader keeps it in userData.name). */
function underNodeNamed(obj: THREE.Object3D, root: THREE.Object3D, name: string): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node === root ? null : node.parent) {
    if ((node.userData as { name?: unknown }).name === name || node.name === name) return true
  }
  return false
}

/**
 * The points of a loaded layer file that draw `record`: by its id, else by its node's name, else the first of its type.
 * Both editors read a layer file by this rule (./scan-layers-panel.ts, ./xr-scan-layers.ts).
 */
export function layerPointsIn(root: THREE.Object3D, record: ScanLayerRecord): THREE.Points | null {
  let byId: THREE.Points | null = null
  let byNode: THREE.Points | null = null
  let byType: THREE.Points | null = null
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Points)) return
    const filed = scanLayerOf(obj, root)
    if (filed?.record?.id === record.id) byId ??= obj
    if (record.node && underNodeNamed(obj, root, record.node)) byNode ??= obj
    if (filed?.type === record.type) byType ??= obj
  })
  return byId ?? byNode ?? byType
}

/**
 * Which scan layer a loaded object belongs to, or null for an object that is none of them (it is filed by the editor's
 * other rules). The rule (G4 in the GLB-layers code map): a layer record on the object, or on a node above it inside
 * `root`, files it by its type; and a splat primitive's fallback points are the splat layer even without a record, never
 * the scan's point cloud. Only points are filed here: both layer types are POINTS primitives.
 */
export function scanLayerOf(obj: THREE.Object3D, root: THREE.Object3D): { type: ScanLayerType; record: ScanLayerRecord | null } | null {
  if (!(obj instanceof THREE.Points)) return null
  for (let node: THREE.Object3D | null = obj; node; node = node === root ? null : node.parent) {
    const record = layerRecordOf(node)
    if (record) return { type: record.type, record }
  }
  if (isKhrSplatPoints(obj)) return { type: 'gaussian-splat', record: null }
  return null
}

// ─── The LiDAR layer's look ──────────────────────────────────────────────────

export type LidarColorMode = 'rgb' | 'confidence'

/** The point size control, in metres on screen at the point's distance (sizeAttenuation). */
export const LIDAR_POINT_SIZE = { min: 0.002, max: 0.05, step: 0.001, initial: 0.01 } as const

/** A point size the control may hold: a finite number clamped to its range, else the initial size. */
export function clampPointSize(value: number): number {
  if (!Number.isFinite(value)) return LIDAR_POINT_SIZE.initial
  return Math.min(Math.max(value, LIDAR_POINT_SIZE.min), LIDAR_POINT_SIZE.max)
}

/** The confidence colours, as sRGB: low red, middle amber, high green. */
const CONFIDENCE_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [0.84, 0.27, 0.25],
  [0.94, 0.71, 0.16],
  [0.18, 0.75, 0.44],
]

/** The grey a point with no usable confidence is drawn in, as sRGB. */
const NO_CONFIDENCE: readonly [number, number, number] = [0.5, 0.5, 0.5]

function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
}

/**
 * The colour of one confidence, 0 to 1, as linear RGB (three.js's vertex colours are linear, as glTF's COLOR_0 is). Mixed
 * in sRGB between the stops, so the middle reads as amber. Out of range is clamped; a value that is not a number is grey.
 */
export function confidenceColor(confidence: number): [number, number, number] {
  let srgb: readonly [number, number, number]
  if (!Number.isFinite(confidence)) {
    srgb = NO_CONFIDENCE
  } else {
    const t = Math.min(Math.max(confidence, 0), 1) * (CONFIDENCE_STOPS.length - 1)
    const lower = Math.min(Math.floor(t), CONFIDENCE_STOPS.length - 2)
    const f = t - lower
    const a = CONFIDENCE_STOPS[lower]!
    const b = CONFIDENCE_STOPS[lower + 1]!
    srgb = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
  }
  return [srgbToLinear(srgb[0]), srgbToLinear(srgb[1]), srgbToLinear(srgb[2])]
}

/** One colour per point from a `_CONFIDENCE` attribute: r, g, b per point, linear. */
export function confidenceColors(confidence: { readonly count: number; getX(index: number): number }): Float32Array {
  const colors = new Float32Array(confidence.count * 3)
  for (let i = 0; i < confidence.count; i++) colors.set(confidenceColor(confidence.getX(i)), i * 3)
  return colors
}

/** The meta line of a layer's row: how many it holds, who made it, and where it is kept. */
export function scanLayerMeta(record: Pick<ScanLayerRecord, 'type' | 'count' | 'producer' | 'file'>, inScanGlb = false): string {
  const unit = record.type === 'gaussian-splat' ? ['splat', 'splats'] : ['point', 'points']
  const parts = [
    record.count !== null ? `${record.count.toLocaleString()} ${record.count === 1 ? unit[0] : unit[1]}` : null,
    record.producer,
    inScanGlb ? 'in the scan\'s GLB' : record.file,
  ]
  return parts.filter(Boolean).join(' · ')
}
