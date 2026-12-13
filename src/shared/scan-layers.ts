/**
 * A scan's layers: GLB files the server derives from a capture and keeps beside its scan, each in the scan's own frame.
 *
 *   <base>.lidar.glb    the session's measured depth maps fused into one point cloud (server/layers/lidar_layer.ts)
 *   <base>.splat.glb    the trained Gaussian splat as KHR_gaussian_splatting (server/layers/splat_layer.ts)
 *   <base>.layers.json  the index of the two: `{ scan: '<base>.glb', layers: [records] }`
 *
 * Every layer file holds one node, and that node's `extras.layer` is the same record the index holds, so a layer file
 * read on its own still says what it is. The record builds on `LayerManifest` (src/world/types.ts): `id`, `label`,
 * `visibleByDefault`, `encodedInGlb` and `count` mean what they mean there, `layerType` is the `LayerType` the editor
 * files the layer under, and `type` and `source` are this contract's own.
 *
 * Lives in src/shared, not server/, because the editor reads the same records: ADR 0002.
 */
import type { LayerManifest, LayerType } from '../world/types.ts'

export type ScanLayerType = 'lidar-points' | 'gaussian-splat'

/** How the layer's primitive is encoded. */
export type ScanLayerEncoding = 'gltf-points' | 'KHR_gaussian_splatting'

/**
 * Where a layer came from. `job` is the WorldJob type that wrote it, or `device-upload` for a splat made on a device and
 * sent to the server (POST /scans/:filename/splat-layer, server/layers/device_splat_route.ts), which no job writes. The
 * rest is the writer's own account.
 */
export interface ScanLayerSource {
  job: 'depth-reconstruct' | 'splat-finish' | 'device-upload'
  [key: string]: unknown
}

export interface ScanLayerRecord extends Omit<LayerManifest, 'type' | 'source' | 'count'> {
  type: ScanLayerType
  /** The LayerType the editor's layer rows file this layer under. */
  layerType: LayerType
  /** The layer's GLB, a file name beside the scan. */
  file: string
  /** The name of the node in that file that carries the layer. */
  node: string
  encoding: ScanLayerEncoding
  /** The layer's coordinates are the scan's own: the capture's AR session frame, where its keyframe poses are. */
  frame: 'scan'
  units: 'm'
  /** What wrote the file, with its version where one is known. */
  producer: string
  /** Points, or gaussians. */
  count: number
  /** When the layer was made. A run that makes it again gives it a new one. */
  createdAt: string
  /**
   * When the layer was last moved without being made again: a splat-align that lands after splat-finish re-places the
   * splat layer (server/layers/splat_layer.ts `placeSplatLayer`), which keeps its id and createdAt. Absent on a layer
   * never moved. A reader that has the layer loaded loads it again when its id, createdAt or updatedAt differ.
   */
  updatedAt?: string
  source: ScanLayerSource
}

/** `<base>.layers.json`, and what GET /scans/<base>.glb/layers answers. */
export interface ScanLayersFile {
  scan: string
  layers: ScanLayerRecord[]
}

export const LIDAR_LAYER_SUFFIX = '.lidar.glb'
export const SPLAT_LAYER_SUFFIX = '.splat.glb'
export const LAYERS_INDEX_SUFFIX = '.layers.json'
/** The depth-reconstruct job's run record, beside the scan like every runner's manifest. */
export const DEPTH_RECONSTRUCT_MANIFEST_SUFFIX = '.depth-reconstruct.manifest.json'

/** The node names the contract fixes, one per layer type. They double as the layer ids. */
export const LAYER_NODE_NAMES: Readonly<Record<ScanLayerType, string>> = {
  'lidar-points': 'lidar-points',
  'gaussian-splat': 'gaussian-splat',
}

/**
 * Names that end like a GLB made from a scan: the optimizer's `.opt.glb` and `.lodN.glb`, LingBot-Map's `.lingbot.glb`
 * (F-30), and the two layer files. An upload with such a name is stored under another (server/world/scan_store.ts), so
 * no scan stored from now on ends like this. Whether a file with such a name is a scan is {@link isDerivedScanFile}'s
 * question, not this pattern's.
 */
export const DERIVED_SCAN_GLB_RE = /\.(opt|lod\d+|lingbot|lidar|splat)\.glb$/

const LAYER_GLB_RE = /\.(lidar|splat)\.glb$/

/** The scan a layer file sits beside: `<base>.glb` for `<base>.lidar.glb` or `<base>.splat.glb`, null for any other name. */
export function layerOwnerScanFile(name: string): string | null {
  const match = LAYER_GLB_RE.exec(name)
  return match ? `${name.slice(0, match.index)}.glb` : null
}

/**
 * Whether `name` is a GLB made from a scan rather than a scan: never listed, given a world row, optimized or counted as
 * a scan of its own. Every place that lists or names scans asks this one question.
 *
 * `.opt`, `.lodN` and `.lingbot` always are. A `.lidar.glb` or `.splat.glb` is a layer only while its scan is beside
 * it, which `hasFile` answers for a name in the same folder. Until the layers had these names, an upload called
 * `room.splat.glb` was stored as `<ts>_room.splat.glb`: a scan with no `<ts>_room.glb`, and it stays a scan, with its
 * world row, the notes and the comments on it. A layer is written only beside its scan, and deleting the scan removes
 * the layer first (server/scan_deletion.ts `removeScanFiles`), so a layer is not left without one.
 */
export function isDerivedScanFile(name: string, hasFile: (name: string) => boolean): boolean {
  if (!DERIVED_SCAN_GLB_RE.test(name)) return false
  const owner = layerOwnerScanFile(name)
  return owner === null || hasFile(owner)
}

/** `<base>.glb` → `<base>`. */
export function scanFileBase(scanFile: string): string {
  return scanFile.replace(/\.glb$/, '')
}

export function layerFileName(scanFile: string, type: ScanLayerType): string {
  return `${scanFileBase(scanFile)}${type === 'lidar-points' ? LIDAR_LAYER_SUFFIX : SPLAT_LAYER_SUFFIX}`
}

export function layersIndexName(scanFile: string): string {
  return `${scanFileBase(scanFile)}${LAYERS_INDEX_SUFFIX}`
}

/** Whether `value` reads as a layer record: the fields a reader of the index depends on, not every one. */
export function isScanLayerRecord(value: unknown): value is ScanLayerRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record['id'] === 'string'
    && (record['type'] === 'lidar-points' || record['type'] === 'gaussian-splat')
    && typeof record['file'] === 'string'
    && typeof record['node'] === 'string'
    && record['frame'] === 'scan'
    && typeof record['count'] === 'number'
}
