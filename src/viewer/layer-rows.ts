/**
 * What the editor's Scene layers list, its toolbar and its hidden-object list say (F-19, F-20, F-21).
 *
 * Pure, and kept out of viewer.ts, so the rules can be tested without a scene or a DOM.
 *
 * ## The rows
 *
 * One row per layer type the editor draws (`LAYER_ORDER`, src/world/layers.ts), except:
 *
 *  - the static Gaussian splat, which has its own controls in Splat tools;
 *  - the layers no code draws yet (`UNRENDERED_LAYER_TYPES`): a row for them was a checkbox that switched nothing.
 *    Depth is drawn when a scan of the Place carries the LiDAR depth layer (src/shared/lidar-glb.ts), and has its row
 *    then and only then: a Place whose scans kept none is listed as it always was.
 *
 * `LAYER_ORDER` itself is unchanged, because the server writes every type into each scan's `layerIndex`.
 *
 * ## The Depth layer's nodes
 *
 * Two helpers act on a loaded scan's Depth nodes (`leaveDepthOutOfRays`, `hideDepthLayer`). They touch only a node's `userData`,
 * `visible` and `raycast`, and import three's types only, so a test needs three's objects and no renderer.
 *
 * ## The counts
 *
 * A row's count is what the scans' manifests report for it when any does, else how many objects of that layer the
 * loaded scans actually hold. A layer with neither says so. The word "planned" is gone: every listed layer is built.
 *
 * The camera layers are counted from what was drawn, not from the manifests. A manifest's pose or keyframe count is the
 * capture's, and the layers are drawn from a scan's frame set alone: a scan without a usable one now draws nothing rather
 * than a made-up trail (F-21), and its row says "no frames", or that its frames could not be read.
 *
 * ## The toolbar metric
 *
 * The number of listed layers that have something to show in this Place. It used to be `LAYER_ORDER.length`, 13,
 * for every Place.
 */
import type { Object3D, Points } from 'three'
import { LIDAR_NODE_TYPE } from '../shared/lidar-glb.ts'
import { LAYER_ORDER, LAYERS_HIDDEN_BY_DEFAULT } from '../world/layers.ts'
import type { EditPatch, LayerManifest, LayerType } from '../world/types.ts'

/** Layer types no code in the editor draws yet. Their rows are hidden until a renderer exists. */
export const UNRENDERED_LAYER_TYPES: ReadonlySet<LayerType> = new Set<LayerType>(['depth', 'semanticMasks'])

/** Layer types drawn from a scan's frame set: the camera path, its frustums and the RGB frames. */
export const FRAME_LAYER_TYPES: ReadonlySet<LayerType> = new Set<LayerType>(['cameraPath', 'cameraFrustums', 'rgbFrames'])

/** What the loaded Place has that an otherwise unlisted layer needs before it has a row. */
export interface DrawnLayers {
  /** A scan of the Place carries the LiDAR depth layer, so Depth has something to draw. */
  depth?: boolean
}

/** The layer types the Scene layers list shows a row for, in `LAYER_ORDER`'s order. */
export function listedLayerTypes(drawn: DrawnLayers = {}): LayerType[] {
  return LAYER_ORDER.filter((type) => {
    if (type === 'splat') return false
    if (type === 'depth' && drawn.depth === true) return true
    return !UNRENDERED_LAYER_TYPES.has(type)
  })
}

/**
 * Which layer one Points node of a scan's GLB is: the LiDAR depth layer's nodes are tagged by the exporter
 * (`extras.type`, src/shared/lidar-glb.ts, which the loader hands over as `userData`), and every other cloud is the Point
 * cloud, as every cloud was before there was a Depth layer. Takes the node's `userData`, so no scene is needed to test it.
 */
export function pointsLayerOf(userData: Readonly<Record<string, unknown>> | null | undefined): 'points' | 'depth' {
  return userData?.['type'] === LIDAR_NODE_TYPE ? 'depth' : 'points'
}

/** True for a node of the Depth layer: a Points node the exporter tagged (`pointsLayerOf`). */
function isDepthPoints(node: Object3D): node is Points {
  return (node as { isPoints?: boolean }).isPoints === true && pointsLayerOf(node.userData) === 'depth'
}

/** What a Depth node's `raycast` is once it is out of the rays' way: it reports nothing. */
const raycastNothing = (): void => {}

/**
 * Takes a node out of every ray's way when it is a Depth point cloud, and leaves any other node as it was. three's Raycaster tests
 * every point of a Points node it reaches, drawn or not (it does not read `visible`), and each point within its reach (a metre, as the
 * editor leaves it) becomes a hit object that is then sorted. For a layer of up to a million points that is some 70,000 objects and
 * 50 ms for each pick, measure click and add-object move on a laptop (synthetic room points), several times that on a phone, with the
 * layer switched off. Nothing could use the hits: a Depth point carries no label, so the editor's pick passes it by
 * (`SceneEditor.hitAt`), and the layer is there to be looked at. Called for each node as the editor files it (`collectLayerNodes`).
 */
export function leaveDepthOutOfRays(node: Object3D): void {
  if (isDepthPoints(node)) node.raycast = raycastNothing
}

/**
 * Hides the Depth layer in a loaded scan, for a viewer with no layer switches. The editor has them and applies
 * `LAYERS_HIDDEN_BY_DEFAULT` itself (`applyLayerVisibility`, viewer.ts); a viewer that adds the whole GLB to its scene would
 * draw up to a million camera-coloured points over the scan in each eye, from a layer that was to start hidden.
 */
export function hideDepthLayer(root: Object3D): void {
  if (!LAYERS_HIDDEN_BY_DEFAULT.has('depth')) return
  root.traverse((node) => {
    if (isDepthPoints(node)) node.visible = false
  })
}

/**
 * True when a scan's layer index says its GLB carries the LiDAR depth layer: a Depth entry encoded in the GLB, with points.
 * The server writes it from the sidecar's `lidarPointCount` (`defaultLayerIndex`, src/world/layers.ts), so a Place can list
 * the row before the scan's GLB has loaded.
 */
export function layerIndexHasDepth(layerIndex: ReadonlyArray<Pick<LayerManifest, 'type' | 'encodedInGlb' | 'count'>> | null | undefined): boolean {
  return (layerIndex ?? []).some((layer) => layer.type === 'depth' && layer.encodedInGlb === true && (layer.count ?? 0) > 0)
}

/** What the editor knows about one layer across the Place's scans. */
export interface LayerContent {
  /** The sum of the counts the scans' manifests report for this layer, or null when none reports one. */
  manifestCount: number | null
  /** How many objects of this layer the loaded scans hold in the scene. */
  objectCount: number
  /**
   * For a camera layer: how many frames the loaded scans' frame sets drew, and how many scans' frame sets could not be
   * read. Absent for the other layers.
   */
  frames?: { drawn: number; unreadable: number }
}

/** True when a layer has something to show. A camera layer counts only what was drawn. */
export function layerHasContent(type: LayerType, content: LayerContent): boolean {
  if (FRAME_LAYER_TYPES.has(type)) return content.objectCount > 0 || (content.frames?.drawn ?? 0) > 0
  return (content.manifestCount ?? 0) > 0 || content.objectCount > 0
}

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`

/** The count line of one row. */
export function layerCountText(type: LayerType, content: LayerContent): string {
  if (FRAME_LAYER_TYPES.has(type)) {
    const drawn = content.frames?.drawn ?? 0
    if (drawn > 0) return plural(drawn, 'frame', 'frames')
    // A camera path a GLB carries in itself is drawn with no frame set.
    if (content.objectCount > 0) return plural(content.objectCount, 'object', 'objects')
    return (content.frames?.unreadable ?? 0) > 0 ? 'frames could not be read' : 'no frames'
  }
  if (content.manifestCount !== null) return plural(content.manifestCount, 'item', 'items')
  if (content.objectCount > 0) return plural(content.objectCount, 'object', 'objects')
  return 'none'
}

/** The toolbar's layers metric: how many listed layers have something to show. */
export function layersWithContent(contentOf: (type: LayerType) => LayerContent, drawn: DrawnLayers = {}): number {
  return listedLayerTypes(drawn).filter((type) => layerHasContent(type, contentOf(type))).length
}

/** One object the patch log leaves hidden: the scan it is in, when the patch named one, and its target id. */
export interface HiddenObject {
  scanId: string | undefined
  targetId: string
}

/**
 * The objects the patch log leaves hidden, in the order they were first hidden.
 *
 * Patches are read in the order the world holds them, which is the order the editor applies them in
 * (`applyStoredPatches`): for each object the last patch that sets `visible` decides, so a hide that a later
 * `visible: true` undid is not listed. Only object patches carry visibility.
 */
export function hiddenObjects(patches: readonly EditPatch[] | null | undefined): HiddenObject[] {
  const latest = new Map<string, HiddenObject & { visible: boolean }>()
  for (const patch of patches ?? []) {
    if (!patch || patch.scope !== 'object' || typeof patch.visible !== 'boolean' || typeof patch.targetId !== 'string') continue
    const key = `${patch.scanId ?? ''}\u0000${patch.targetId}`
    const seen = latest.get(key)
    if (seen) seen.visible = patch.visible
    else latest.set(key, { scanId: patch.scanId, targetId: patch.targetId, visible: patch.visible })
  }
  return [...latest.values()].filter((entry) => !entry.visible).map(({ scanId, targetId }) => ({ scanId, targetId }))
}

/** The patch that shows a hidden object again: the Hide button's patch with `visible: true`. */
export function unhidePatch(object: HiddenObject): { scope: 'object'; targetId: string; scanId: string | undefined; visible: true } {
  return { scope: 'object', targetId: object.targetId, scanId: object.scanId, visible: true }
}

/**
 * The PendingSaves key of an object's visibility. Hide and Show of one object share it, so a Show pressed while a
 * Hide is still unsaved replaces it instead of racing it.
 */
export function visibilitySaveKey(object: Pick<HiddenObject, 'scanId' | 'targetId'>): string {
  return `visibility:${object.scanId ?? ''}:${object.targetId}`
}
