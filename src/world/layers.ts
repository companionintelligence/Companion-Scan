import type { LayerManifest, LayerType } from './types.ts'

export const LAYER_ORDER: LayerType[] = [
  'points',
  'mesh',
  'floor',
  'detections',
  'labels',
  'cameraPath',
  'cameraFrustums',
  'rgbFrames',
  'depth',
  'semanticMasks',
  'splat',
  'splat4d',
  'anchor',
]

/**
 * Layer types that start hidden. Lives here, beside LAYER_ORDER, because two
 * places decide this and they disagreed: `defaultLayerIndex` below wrote
 * `visibleByDefault: false` for `anchor` (with a comment explaining why), while
 * the editor's own runtime state derived visibility from a separate hardcoded
 * list that omitted `anchor` — so calibration anchors rendered on every scan,
 * which is the opposite of what the manifest recorded. One set, both readers
 * (ADR 0001).
 *
 * `rgbFrames`/`depth`/`semanticMasks` are heavy or usually absent;
 * `anchor` is a deliberate alignment aid, not core scan geometry.
 *
 * `splat` is not in it: a trained splat that loaded is drawn, so the editor's switch for it ("Show trained splat",
 * `scanSplatVisible` in src/viewer/viewer.ts) starts on, and the manifest's splat row says `visibleByDefault: true`.
 *
 * `detections` (the detection bounds) starts hidden too. The editor had two switches for it, the HUD's Bounds button
 * (off by default) and the Detections row (on), and drew the bounds only when both were on, so they started hidden
 * while this set said otherwise. One switch now (src/viewer/viewer.ts, setLayerVisible), and the default it had in
 * effect is the one written here: a manifest's `visibleByDefault` for `detections` is false.
 */
export const LAYERS_HIDDEN_BY_DEFAULT: ReadonlySet<LayerType> = new Set<LayerType>([
  'detections',
  'rgbFrames',
  'depth',
  'semanticMasks',
  'splat4d',
  'anchor',
])

export const LAYER_LABELS: Record<LayerType, string> = {
  points: 'Point cloud',
  mesh: 'Meshes',
  floor: 'Floors',
  detections: 'Detections',
  labels: 'Labels',
  cameraPath: 'Camera path',
  cameraFrustums: 'Camera frustums',
  rgbFrames: 'RGB frames',
  depth: 'Depth',
  splat: 'Gaussian splat',
  splat4d: '4D person',
  semanticMasks: 'Semantic masks',
  anchor: 'Calibration anchors',
}

/**
 * What each layer says about one scan, from the scan's sidecar (`meta`).
 *
 * `depth` is the LiDAR depth layer (src/shared/lidar-glb.ts), and it is in the GLB only when the capture kept one: the
 * exporter writes `lidarPointCount` into the sidecar then, and only then. Every other scan's Depth stays `future`, as it
 * always was. It is hidden by default either way (`LAYERS_HIDDEN_BY_DEFAULT`).
 */
export function defaultLayerIndex(meta: Record<string, unknown>): LayerManifest[] {
  const pointCount = asNumber(meta['pointCount'])
  const detectionCount = asNumber(meta['detectionCount'])
  const poseCount = asNumber(meta['poseCount'])
  const keyframeCount = asNumber(meta['keyframeCount'])
  const lidarPointCount = asNumber(meta['lidarPointCount'])
  const hasLidar = (lidarPointCount ?? 0) > 0

  return LAYER_ORDER.map((type) => {
    const lidar = type === 'depth' && hasLidar
    const encodedInGlb = type === 'points'
      || type === 'mesh'
      || type === 'floor'
      || type === 'detections'
      || type === 'labels'
      || type === 'cameraPath'
      || lidar
    const hasFrames = (type === 'rgbFrames' || type === 'cameraFrustums') && (keyframeCount ?? 0) > 0
    const future = !hasFrames && !lidar && (type === 'rgbFrames' || type === 'depth' || type === 'splat' || type === 'semanticMasks')
    // `hasFrames` still decides `source` below (a scan with keyframes really does
    // have an rgbFrames sidecar), but it no longer forces the layer visible: the
    // editor has never shown RGB frames by default, so claiming otherwise here
    // made the manifest describe a view the app does not render.
    // A reserved (`future`) row carries its type's default too: it says how the layer starts once something fills it,
    // which for the static splat is shown. Every type then agrees with the editor (tests/unit/server/layers.test.ts).
    const visibleByDefault = !LAYERS_HIDDEN_BY_DEFAULT.has(type)
    return {
      id: `layer-${type}`,
      type,
      label: LAYER_LABELS[type],
      visibleByDefault,
      encodedInGlb,
      source: hasFrames ? 'sidecar' : future ? 'future' : encodedInGlb ? 'glb' : 'derived',
      count: layerCount(type, pointCount, detectionCount, poseCount, keyframeCount, hasLidar ? lidarPointCount : null),
    }
  })
}

function layerCount(
  type: LayerType,
  pointCount: number | null,
  detectionCount: number | null,
  poseCount: number | null,
  keyframeCount: number | null,
  lidarPointCount: number | null,
): number | null {
  if (type === 'points') return pointCount
  if (type === 'depth') return lidarPointCount
  if (type === 'detections' || type === 'labels') return detectionCount
  if (type === 'cameraFrustums' || type === 'rgbFrames') return keyframeCount ?? poseCount
  if (type === 'cameraPath') return poseCount
  return null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
