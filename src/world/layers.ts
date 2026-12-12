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

// ─── View layers (the Spatial Editor's View menu) ──────────────────────────────
//
// The six layer types the View menu switches, the viewer-side switch each one drives, and the
// rules for what a toggle does. Pure: no DOM, no three.js. The menu (src/viewer/view-menu.ts)
// renders these rules, and the viewer supplies its visibility switches as a ViewFlagState.
//
// A flag is the viewer's one switch for one LayerType (`globalLayerVisible` in viewer.ts, which
// setLayerVisible() writes), except `splat`, which is the static splat's own "Show trained splat"
// switch. Nothing here adds a second layer vocabulary (ADR 0001).

/** Every viewer-side visibility switch a view layer can drive. */
export const VIEW_FLAGS = [
  'cameraPath',
  'cameraFrustums',
  'rgbFrames',
  'detections',
  'points',
  'floor',
  'mesh',
  'splat',
] as const

export type ViewFlag = typeof VIEW_FLAGS[number]
export type ViewFlagState = Record<ViewFlag, boolean>

/** The LayerType whose geometry each flag shows. */
export const FLAG_LAYER: Readonly<Record<ViewFlag, LayerType>> = {
  cameraPath: 'cameraPath',
  cameraFrustums: 'cameraFrustums',
  rgbFrames: 'rgbFrames',
  detections: 'detections',
  points: 'points',
  floor: 'floor',
  mesh: 'mesh',
  splat: 'splat',
}

export type ViewLayerKey = 'cameraTrail' | 'scannedImages' | 'detectedObjects' | 'hitPoints' | 'planes' | 'splats'

export interface ViewLayerDef {
  key: ViewLayerKey
  label: string
  /**
   * The flags this layer switches together. Its checkbox reads every one that has data in this place
   * (viewLayerCheck): ticked when all of them are on, a dash when only some are.
   */
  flags: readonly ViewFlag[]
  /** Shown beside the toggle when this place has no data for the layer. */
  emptyReason: string
  /** Shown instead when the layer's data is there but could not be read: a camera layer's frame set. */
  unreadableReason?: string
  /** Shown instead when the layer's data is there and was not loaded: a trained splat over the load budget. */
  withheldReason?: string
}

/**
 * The product note's six layer types, in the order the View menu lists them.
 *
 * The camera layers are drawn from a scan's frame set alone (F-21): a scan with recorded poses but
 * no usable frame set draws no trail, so their reasons speak of frames, as the Layers rows do.
 */
export const VIEW_LAYERS: readonly ViewLayerDef[] = [
  {
    key: 'cameraTrail',
    label: 'Camera trail',
    flags: ['cameraPath'],
    emptyReason: 'No camera trail: no scan here has frames to draw it from.',
    unreadableReason: 'No camera trail: the frames of this place could not be read.',
  },
  {
    key: 'scannedImages',
    label: 'Scanned images & frustums',
    flags: ['cameraFrustums', 'rgbFrames'],
    emptyReason: 'No scanned images: no scan here has frames to draw them from.',
    unreadableReason: 'No scanned images: the frames of this place could not be read.',
  },
  {
    key: 'detectedObjects',
    label: 'Detected objects',
    flags: ['detections'],
    emptyReason: 'No detected objects: nothing has been detected in this place yet.',
  },
  {
    key: 'hitPoints',
    label: 'Hit points',
    flags: ['points'],
    emptyReason: 'No hit points: this place has no point cloud yet.',
  },
  {
    key: 'planes',
    label: 'Planes',
    flags: ['floor'],
    emptyReason: 'No planes: no ground plane was found in this place.',
  },
  {
    key: 'splats',
    label: 'Splats & photogrammetry',
    flags: ['mesh', 'splat'],
    emptyReason: 'No splat or scanned mesh: this place has neither yet.',
    withheldReason: 'Nothing to show: a trained splat here was not loaded. See Splat tools under Layers.',
  },
]

/**
 * What this place holds, as the View menu reads it. `withContent` marks the LayerTypes that have
 * something to show, by the rule the Layers rows and the toolbar's layer count use
 * (`layerHasContent` in src/viewer/layer-rows.ts). `pendingTypes` marks the types a scan in this
 * place carries but that has not finished loading, so a layer reads "Loading" rather than empty.
 * `unreadableTypes` marks the types whose data could not be read, and `withheldTypes` the types whose data exists and
 * was deliberately not loaded.
 */
export interface ViewLayerFacts {
  withContent: Partial<Record<LayerType, boolean>>
  pendingTypes: Partial<Record<LayerType, boolean>>
  unreadableTypes?: Partial<Record<LayerType, boolean>>
  withheldTypes?: Partial<Record<LayerType, boolean>>
}

export interface ViewLayerStatus {
  available: boolean
  /** Why the layer cannot be shown, or null when it can. */
  reason: string | null
}

export function flagHasData(flag: ViewFlag, facts: ViewLayerFacts): boolean {
  return facts.withContent[FLAG_LAYER[flag]] === true
}

export function viewLayerStatus(def: ViewLayerDef, facts: ViewLayerFacts): ViewLayerStatus {
  if (def.flags.some(flag => flagHasData(flag, facts))) return { available: true, reason: null }
  if (def.flags.some(flag => facts.pendingTypes[FLAG_LAYER[flag]])) {
    return { available: false, reason: 'Loading this place’s scans…' }
  }
  const unreadable = def.unreadableReason && def.flags.some(flag => facts.unreadableTypes?.[FLAG_LAYER[flag]])
  if (unreadable) return { available: false, reason: def.unreadableReason! }
  const withheld = def.withheldReason && def.flags.some(flag => facts.withheldTypes?.[FLAG_LAYER[flag]])
  return { available: false, reason: withheld ? def.withheldReason! : def.emptyReason }
}

/** How a layer's checkbox reads: all of what it can show is on, only some of it is (a dash), or none of it is. */
export type ViewLayerCheck = 'on' | 'mixed' | 'off'

/**
 * How a layer's checkbox reads. It looks at every one of the layer's flags that has data here, not at the first of
 * them. "Splats & photogrammetry" drives the mesh and the trained splat, and the two can disagree (the mesh shown and
 * "Show trained splat" unticked), so a box that read the mesh alone said "on" while the splat was off. A flag with no
 * data is left out: it cannot be shown, so a layer with only frustums (no images) reads its frustum flag, and a layer
 * with no data is never on.
 */
export function viewLayerCheck(def: ViewLayerDef, state: ViewFlagState, facts: ViewLayerFacts): ViewLayerCheck {
  const withData = def.flags.filter(flag => flagHasData(flag, facts))
  const shown = withData.filter(flag => state[flag]).length
  if (shown === 0) return 'off'
  return shown === withData.length ? 'on' : 'mixed'
}

/**
 * Whether a layer's checkbox is ticked: everything the layer can show here is on. A "mixed" layer is not ticked, so
 * a click on it ticks it, and setViewLayer() then turns on the rest.
 */
export function viewLayerOn(def: ViewLayerDef, state: ViewFlagState, facts: ViewLayerFacts): boolean {
  return viewLayerCheck(def, state, facts) === 'on'
}

/**
 * Switches one layer. Turning it on sets only the flags that have data here, so a layer never
 * claims geometry the place does not have. Turning it off clears every one of its flags, including
 * ones with no data, so no stale switch survives a hide.
 */
export function setViewLayer(state: ViewFlagState, def: ViewLayerDef, on: boolean, facts: ViewLayerFacts): ViewFlagState {
  const next: ViewFlagState = { ...state }
  for (const flag of def.flags) {
    if (!on) next[flag] = false
    else if (flagHasData(flag, facts)) next[flag] = true
  }
  return next
}

/** Show all turns on every layer that has data here. Hide all turns every layer off. */
export function setAllViewLayers(state: ViewFlagState, on: boolean, facts: ViewLayerFacts): ViewFlagState {
  return VIEW_LAYERS.reduce((next, def) => setViewLayer(next, def, on, facts), state)
}

/** A state with every flag off, the starting point before the viewer reads its own switches. */
export function emptyViewFlagState(): ViewFlagState {
  return Object.fromEntries(VIEW_FLAGS.map(flag => [flag, false])) as ViewFlagState
}
