/**
 * The 1:1 map plane's decisions (G26, WP-13): everything about the map under the scans that can be checked without a page or
 * a GPU. src/viewer/map-plane.ts draws it with three.js and src/viewer/map-plane-panel.ts gives it its controls in the editor
 * and in the headset editor; both only carry out what this module decides (tests/unit/node/wp-geo-map-plane.test.ts).
 *
 * ## Which frame the plane is laid out in
 *
 * The editor's 3D view and the headset editor draw the world's scene: `x` east, `y` up, `z` south (ADR 0015), its origin the
 * Place's georeference origin once the Place has one (`sceneEarthFrame`, src/world/scan-geo.ts). A scan calibrated in the
 * Place frame is already turned into that scene by the georeference's bearing, `Ry(180 - bearing)` (`placeCalibratedScan`,
 * server/world/world_origin.ts). So in those views the plane is laid out in the scene itself (`display: 'scene'`): its
 * tiles need no turn of their own, and the Place frame's content stands on them turned by the bearing, with map north along
 * true north, where the editor's compass needle points (`compassNeedleRad`, src/world/enu.ts). A view that draws the Place
 * frame itself lays the plane out with `display: 'place'`: the same tiles, turned so the frame's +Z has the georeference's
 * bearing (`MapPlaneFrame.zAxisBearingDeg`, src/viewer/map-plane-math.ts). The tests check that the two agree.
 *
 * A Place with no georeference has nothing that registers its scene on Earth. Its origin is a phone's GPS fix, which may be tens
 * of metres out, or, after Clear location, where the cleared location put it (a clear keeps the world's origin and placements,
 * `applyPlaceGeoreference` in server/world/world_origin.ts). A phone's fix is a copy of one of the scans' own
 * (`resolveWorldOrigin`), which tells the two apart (`MapPlaneSetup.fromFix`). The headset editor has the plane off in both
 * until the person turns it on. The desktop editor has it on over a phone's fix and says it is rough, and off after a clear,
 * which told the person that the scans are no longer on the map. A Place with no origin, or one written before the map axes were
 * fixed, gets no plane at all.
 *
 * ## Tiles, and how many
 *
 * Which tiles a view shows, and at which zoom, is `selectVisibleTiles` (map-plane-math.ts): only tiles a part of the picture
 * shows, nearest first, never more than `MAP_PLANE_MAX_TILES`, as the OSMF tile policy asks. This module adds when to ask
 * (`SelectionClock`: not on every frame, since a moving camera crosses zoom boundaries), how many to ask for at once
 * (`TileQueue`), which textures to keep (`TileLru`, never more than the cap: the memory bound that cap was set for), and which
 * of the tiles an earlier view loaded stay on screen while the new ones arrive (`staleToKeep`), so the map does not blink.
 *
 * ## No basemap
 *
 * With no basemap set (`MAP_TILE_SOURCE` unset, the default), or one that cannot be used, the plane is a metric grid in round
 * metres along true north and east and a north arrow at the origin (`metricGridLines`, `northArrow`), and nothing is fetched.
 * The desktop editor has a metre grid already, which goes with Show's Floor, so there the plane draws only the arrow.
 * The basemap is the Scan server's setting and the device's own answer to the question about a third-party host, the same
 * setting and the same answer the 2D maps use (`PlaneBasemap`, src/geo/basemap-layer.ts).
 *
 * ## Nudging a scan against the map
 *
 * `MapNudge` moves the selected scan along the floor and turns it about the vertical, in true metres and degrees, as a change
 * that is not saved until Save, and that Revert takes back. It is the map placement dialog's own editor
 * (`GeoPlacementEditor`, src/viewer/geo-placement-model.ts) and its own save (`saveDraft`: `PUT
 * /worlds/:slug/scans/:scanId/geo-pose` with `{ expectedRevision, anchor }`), so the dialog and the 3D view read and write one
 * anchor, and a save in either moves the scan in both.
 */
import { BASEMAP_CONSENT_KEY } from '../shared/storage-keys.ts'
import { onConsent, readConsent, writeConsent, type ConsentStorage } from '../geo/consent.ts'
import type { TileAccess } from '../geo/tile-access.ts'
import {
  basemapProblemText,
  basemapStatusText,
  judgeTiles,
  noBasemap,
  normalizeBasemap,
  TILE_ERROR_RUN,
  tileHost,
  tileOrigin,
  tileUrl,
  tileXY,
  type BasemapConfig,
  type BasemapStatus,
  type TileSample,
} from '../geo/tile-source.ts'
import type { RayCamera } from '../ar/ground-gate.ts'
import { hasGeoPose } from '../world/geo.ts'
import { sceneEarthFrame, type FootprintShape, type SceneEarthFrame, type ScanGeoPoseReply } from '../world/scan-geo.ts'
import type { ScanGeoSaveOutcome } from '../world/scan-geo-client.ts'
import type { ScanEarthAnchor, WorldProject } from '../world/types.ts'
import { GeoPlacementEditor, niceStepM, saveDraft } from './geo-placement-model.ts'
import {
  latLngToScene,
  MAP_PLANE_MAX_TILES,
  SCENE_Z_BEARING_DEG,
  selectVisibleTiles,
  tileCornersScene,
  type GroundPoint,
  type MapPlaneFrame,
  type TileId,
  type TileSelection,
} from './map-plane-math.ts'

const DEG_TO_RAD = Math.PI / 180

/** How far under the floor the plane is drawn, metres: the figure WP-13 gives, so the floor of a scan is never under the map. */
export const MAP_PLANE_DROP_M = 0.03

/**
 * Half the side of the square of ground the plane may cover, metres, about the Place's origin. Adopted, not measured (ADR 0005
 * rule 5): the farthest a scan may be placed from the origin (`WORLD_SCAN_MAX_RADIUS_M`, 250 m by default) and 150 m of
 * surroundings past it. Nothing beyond it is ever asked for.
 */
export const MAP_PLANE_RADIUS_M = 400

/** How opaque the plane is when first shown, and the least it may be: a plane at 0 would be "on" and show nothing. Adopted. */
export const MAP_PLANE_DEFAULT_OPACITY = 0.85
export const MAP_PLANE_MIN_OPACITY = 0.1

/**
 * How long the view must hold still before the tiles are chosen again, and the longest a view that keeps moving waits, ms; and
 * how far it must move, or turn, to count as moving. Adopted, not measured (ADR 0005 rule 5): a selection takes a few
 * milliseconds and starts requests, so it follows a view that has settled, like a 2D map after a pan; a headset never holds
 * perfectly still, so a small drift does not count, and a walk is followed once a second.
 */
export const SELECT_SETTLE_MS = 200
export const SELECT_MAX_WAIT_MS = 1_000
export const SELECT_MOVE_M = 0.05
export const SELECT_TURN_DEG = 1

/**
 * How many tiles are asked for at once. Adopted, not measured (ADR 0005 rule 5): fewer than the six connections a browser opens to
 * one host, so a tile route on the Scan server leaves room for its other requests, and nearest-first order decides which tiles
 * arrive first.
 */
export const MAP_PLANE_CONCURRENT_TILES = 4

/** The zoom a basemap check reads its two tiles at, or the provider's deepest when that is coarser: the zooms a Place is seen at. */
export const PLANE_CHECK_ZOOM = 18
/** The deepest zoom vector tiles are drawn at: a tile about 50 m wide. They stay sharp past the provider's own deepest. Adopted, not measured (ADR 0005 rule 5). */
export const VECTOR_PLANE_ZOOM = 19

// ── The frame ────────────────────────────────────────────────────────────────────────────────────────────────

/** Which frame the plane is laid out in: the world's scene (the editor, the headset editor), or the Place frame itself. */
export type MapPlaneDisplay = 'scene' | 'place'

export interface MapPlaneSetup {
  /**
   * `'registered'`: the georeference is the scene's origin and bearing. `'approximate'`: the Place has no georeference, and the
   * origin is a phone's fix or where a location since cleared put it.
   */
  kind: 'registered' | 'approximate'
  /** Whether an approximate origin is a phone's fix: one of the Place's scans has the same. False where a cleared location left it. */
  fromFix: boolean
  frame: MapPlaneFrame
  /** The true bearing of the Place frame's +Z, from the georeference; null without one. */
  bearingDeg: number | null
  earth: SceneEarthFrame
}

export type MapPlaneSetupResult = { ok: true; setup: MapPlaneSetup } | { ok: false; reason: string }

/**
 * Where the plane goes for a world: the scene's frame on Earth, and in the Place-frame display the georeference's bearing. The
 * frame's origin is drawn at its own height (an ellipsoid height when the floor has one; 0 otherwise, as src/world/enu.ts
 * asks: an orthometric height is not an ellipsoid one, and the difference changes the plane by under a millimetre at 100 m).
 */
export function mapPlaneSetup(
  world: Pick<WorldProject, 'localFrame' | 'originGeoPose' | 'georeference' | 'scans'>,
  display: MapPlaneDisplay = 'scene',
): MapPlaneSetupResult {
  const got = sceneEarthFrame(world)
  if (!got.ok) return { ok: false, reason: got.message }
  const earth = got.frame
  const bearingDeg = earth.georeference ? earth.georeference.bearingDeg : null
  const altitudeM = earth.originHeight?.datum === 'ellipsoid' ? earth.originHeight.heightM : 0
  const from = world.originGeoPose
  return {
    ok: true,
    setup: {
      kind: earth.georeference ? 'registered' : 'approximate',
      // A cleared location's origin has the time it was set (`georeferenceOriginAsGeoPose`), which is no scan's fix.
      fromFix: !earth.georeference && world.scans.some(({ geoPose }) => hasGeoPose(geoPose)
        && geoPose.lat === from.lat && geoPose.lng === from.lng && (geoPose.fixedAt ?? null) === (from.fixedAt ?? null)),
      bearingDeg,
      earth,
      frame: {
        origin: { lat: earth.origin.lat, lng: earth.origin.lng, altitudeM },
        // Only a registered Place has a Place frame on Earth to turn to; an approximate one is drawn in the scene.
        zAxisBearingDeg: display === 'place' && bearingDeg !== null ? bearingDeg : SCENE_Z_BEARING_DEG,
      },
    },
  }
}

/** What the map of a Place with no georeference is worth. */
export const ROUGH_MAP = 'Placed roughly: set the Place location to line the map up with the scans.'

/** The View toggle: whether it can be used, whether it is on, and its tooltip, which says why when it is off or disabled. */
export interface MapPlaneToggle {
  enabled: boolean
  on: boolean
  title: string
  /** Why it is disabled, in a line of its own; absent while it can be used. */
  why?: string
}

/**
 * The toggle for a Place, given the person's own choice in this Place (null when they made none): on by default where the
 * Place's georeference places the map, off by default where the Place has none, and disabled where nothing places it.
 * `roughToo` (the desktop editor) has it on by default over a phone's fix as well: it says beside the map that it is rough.
 * Where a location was cleared it is off until asked for there too: clearing it took the scans off the map.
 */
export function mapPlaneToggle(setup: MapPlaneSetupResult | null, choice: boolean | null, roughToo = false): MapPlaneToggle {
  if (!setup) return { enabled: false, on: false, title: 'Open a Place to show the map under its scans.' }
  if (!setup.ok) return { enabled: false, on: false, title: `No map under the scans: ${setup.reason}`, why: setup.reason }
  if (setup.setup.kind === 'approximate') {
    if (roughToo) return { enabled: true, on: choice ?? setup.setup.fromFix, title: ROUGH_MAP }
    return {
      enabled: true,
      on: choice === true,
      // True over a phone's fix and over the origin of a location since cleared.
      title: 'Off until you turn it on: this Place has no georeference, so nothing says the map lines up with its scans. Set the Place location to line it up.',
    }
  }
  const bearing = setup.setup.bearingDeg ?? 0
  return {
    enabled: true,
    on: choice ?? true,
    title: `The map at true scale under the scans, north along true north as the Place's georeference says (its frame faces ${bearing.toFixed(1)}° true).`,
  }
}

// ── A tile's quad ────────────────────────────────────────────────────────────────────────────────────────────

/** A tile's name, as the cache and the requests know it. */
export function tileKey(tile: TileId): string {
  return `${tile.z}/${tile.x}/${tile.y}`
}

/**
 * The two triangles of a tile's quad, over the corners in `tileCornersScene`'s order (north-west, north-east, south-east,
 * south-west): counter-clockwise seen from above, so the face a one-sided material draws looks up.
 */
export const TILE_QUAD_INDEX: readonly number[] = [0, 2, 1, 0, 3, 2]

/**
 * The image's corners on those four: north-west is the image's top left. A texture made from an image is flipped (three.js
 * `flipY`), so its top row is v = 1.
 */
export const TILE_QUAD_UVS: readonly number[] = [0, 1, 1, 1, 1, 0, 0, 0]

export interface TileQuad {
  key: string
  /** x, y, z of the four corners, metres in the frame. */
  positions: number[]
  uvs: readonly number[]
  index: readonly number[]
}

/** A tile as the plane draws it: its four exact corners in the frame (`tileCornersScene`), its picture's corners on them. */
export function tileQuad(tile: TileId, frame: MapPlaneFrame): TileQuad {
  const positions: number[] = []
  for (const corner of tileCornersScene(tile, frame)) positions.push(corner.x, corner.y, corner.z)
  return { key: tileKey(tile), positions, uvs: TILE_QUAD_UVS, index: TILE_QUAD_INDEX }
}

/** What the plane is asked to show for one view. */
export interface PlaneView {
  /** The camera in the frame: a pose, its vertical field of view and width over height (`RayCamera`). */
  camera: RayCamera
  /** The picture's height in pixels. */
  viewportHeightPx: number
  /** The camera's far plane, metres. */
  farM?: number
}

/**
 * The tiles for a view (`selectVisibleTiles`): the ground it sees within `MAP_PLANE_RADIUS_M` of the origin, on the plane
 * `MAP_PLANE_DROP_M` under the floor, at the zoom the camera's distance to that ground asks for, held to the provider's zooms.
 */
export function selectPlaneTiles(setup: MapPlaneSetup, view: PlaneView, provider: { minZoom?: number; maxZoom: number; tilePx?: number }): TileSelection {
  return selectVisibleTiles({
    frame: setup.frame,
    camera: view.camera,
    viewportHeightPx: view.viewportHeightPx,
    radiusM: MAP_PLANE_RADIUS_M,
    minZoom: provider.minZoom ?? 0,
    maxZoom: provider.maxZoom,
    tilePx: provider.tilePx,
    planeY: -MAP_PLANE_DROP_M,
    farM: view.farM,
  })
}

// ── When to choose tiles ─────────────────────────────────────────────────────────────────────────────────────

/** A view as the clock compares it: the camera's pose and the picture's shape. */
export interface ViewPose {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
  fovYDeg: number
  aspect: number
  heightPx: number
}

/** The angle between two rotations, degrees. */
function turnBetweenDeg(a: ViewPose['rotation'], b: ViewPose['rotation']): number {
  const na = Math.hypot(a.x, a.y, a.z, a.w)
  const nb = Math.hypot(b.x, b.y, b.z, b.w)
  if (!(na > 0) || !(nb > 0)) return 180
  const dot = Math.abs((a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w) / (na * nb))
  return (2 * Math.acos(Math.min(1, dot))) / DEG_TO_RAD
}

/** Whether a view moved enough, or changed shape, to call for other tiles. */
export function viewMoved(a: ViewPose, b: ViewPose): boolean {
  const p = a.position
  const q = b.position
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) > SELECT_MOVE_M
    || turnBetweenDeg(a.rotation, b.rotation) > SELECT_TURN_DEG
    || a.fovYDeg !== b.fovYDeg || a.aspect !== b.aspect || a.heightPx !== b.heightPx
}

/**
 * When to choose tiles again: at once the first time and after `invalidate`; after that when the view has moved and then held
 * still for `SELECT_SETTLE_MS`, or every `SELECT_MAX_WAIT_MS` while it keeps moving.
 */
export class SelectionClock {
  private chosenFor: ViewPose | null = null
  private chosenAt = Number.NEGATIVE_INFINITY
  private previous: ViewPose | null = null
  private stillSince = 0
  private forced = true

  /** Whether to choose tiles for `pose` at time `now`, ms. A true answer counts as choosing. */
  due(now: number, pose: ViewPose): boolean {
    const previous = this.previous
    this.previous = pose
    if (previous === null || viewMoved(previous, pose)) this.stillSince = now
    const due = this.forced || this.chosenFor === null
      || (viewMoved(this.chosenFor, pose) && (now - this.stillSince >= SELECT_SETTLE_MS || now - this.chosenAt >= SELECT_MAX_WAIT_MS))
    if (due) {
      this.forced = false
      this.chosenFor = pose
      this.chosenAt = now
    }
    return due
  }

  /** Choose again at the next frame, whatever the view: the plane was turned on, its basemap changed, or the Place did. */
  invalidate(): void {
    this.forced = true
  }
}

// ── Which textures to keep, and which to ask for ─────────────────────────────────────────────────────────────

/** A least-recently-used store with a fixed capacity: the plane's textures, never more than `MAP_PLANE_MAX_TILES`. */
export class TileLru<T> {
  readonly capacity: number
  private readonly entries = new Map<string, T>()

  constructor(capacity: number = MAP_PLANE_MAX_TILES) {
    this.capacity = Math.max(1, Math.floor(capacity))
  }

  get size(): number {
    return this.entries.size
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  /** The value, as the most recently used. */
  get(key: string): T | undefined {
    const value = this.entries.get(key)
    if (value !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, value)
    }
    return value
  }

  /** The value, without counting as a use. */
  peek(key: string): T | undefined {
    return this.entries.get(key)
  }

  /**
   * Stores `value` as the most recently used, and returns what had to go to keep within the capacity, least recently used first.
   * Nothing in `keep` goes (the tiles the view shows now); if only kept entries are left, the new one goes itself.
   */
  set(key: string, value: T, keep: ReadonlySet<string> = new Set()): Array<[string, T]> {
    this.entries.delete(key)
    this.entries.set(key, value)
    const evicted: Array<[string, T]> = []
    while (this.entries.size > this.capacity) {
      let victim: string | null = null
      for (const candidate of this.entries.keys()) {
        if (!keep.has(candidate) && candidate !== key) { victim = candidate; break }
      }
      victim ??= key
      evicted.push([victim, this.entries.get(victim)!])
      this.entries.delete(victim)
      if (victim === key) break
    }
    return evicted
  }

  delete(key: string): T | undefined {
    const value = this.entries.get(key)
    this.entries.delete(key)
    return value
  }

  /** The keys, least recently used first. */
  keys(): string[] {
    return [...this.entries.keys()]
  }

  /** Empties the store and returns what it held. */
  clear(): Array<[string, T]> {
    const all = [...this.entries]
    this.entries.clear()
    return all
  }
}

/** A tile's name back as a tile, or null for a name that is not one. */
export function tileOfKey(key: string): TileId | null {
  const parts = key.split('/').map(Number)
  if (parts.length !== 3 || !parts.every(Number.isInteger)) return null
  return { z: parts[0]!, x: parts[1]!, y: parts[2]! }
}

/** Whether two tiles, of any zooms, cover some of the same ground: the finer one lies inside the coarser. */
export function tilesOverlap(a: TileId, b: TileId): boolean {
  const [fine, coarse] = a.z >= b.z ? [a, b] : [b, a]
  const shift = 2 ** (fine.z - coarse.z)
  return Math.floor(fine.x / shift) === coarse.x && Math.floor(fine.y / shift) === coarse.y
}

/**
 * Which tiles an earlier view loaded stay on screen while this view's arrive: those of `cached` that the view does not name
 * and that cover ground of a tile it names whose texture is not ready. The rest are not drawn, so a zoom change shows the old
 * picture where the new one is missing and nowhere else.
 */
export function staleToKeep(selected: readonly TileId[], ready: (key: string) => boolean, cached: readonly TileId[]): string[] {
  const named = new Set(selected.map(tileKey))
  const missing = selected.filter((tile) => !ready(tileKey(tile)))
  if (missing.length === 0) return []
  return cached.filter((tile) => !named.has(tileKey(tile)) && missing.some((m) => tilesOverlap(m, tile))).map(tileKey)
}

/**
 * The requests: the tiles a selection names and the plane does not hold, nearest first, `MAP_PLANE_CONCURRENT_TILES` at a time.
 * A new selection drops the tiles it no longer names, waiting or in flight.
 */
export class TileQueue {
  readonly concurrency: number
  private waiting: TileId[] = []
  private readonly inFlight = new Set<string>()

  constructor(concurrency: number = MAP_PLANE_CONCURRENT_TILES) {
    this.concurrency = Math.max(1, Math.floor(concurrency))
  }

  /** Takes a new selection. Returns the requests in flight it no longer names: the caller cancels them. */
  want(tiles: readonly TileId[], held: (key: string) => boolean): string[] {
    const named = new Set(tiles.map(tileKey))
    const cancel = [...this.inFlight].filter((key) => !named.has(key))
    for (const key of cancel) this.inFlight.delete(key)
    this.waiting = tiles.filter((tile) => !held(tileKey(tile)) && !this.inFlight.has(tileKey(tile)))
    return cancel
  }

  /** Puts a tile first in line again (one retry of a failed tile), unless it is already on its way. */
  again(tile: TileId): void {
    const key = tileKey(tile)
    if (this.inFlight.has(key) || this.waiting.some((t) => tileKey(t) === key)) return
    this.waiting.unshift(tile)
  }

  /** The next tile to ask for, or null when enough are in flight or none waits. */
  next(): TileId | null {
    if (this.inFlight.size >= this.concurrency) return null
    const tile = this.waiting.shift()
    if (!tile) return null
    this.inFlight.add(tileKey(tile))
    return tile
  }

  /** A request ended. False when it had been dropped meanwhile: its answer is not wanted. */
  done(key: string): boolean {
    return this.inFlight.delete(key)
  }

  get pending(): number {
    return this.inFlight.size + this.waiting.length
  }

  /** Drops everything; returns the requests in flight, to cancel. */
  clear(): string[] {
    const all = [...this.inFlight]
    this.inFlight.clear()
    this.waiting = []
    return all
  }
}

// ── The plane with no tiles: a grid and a north arrow ────────────────────────────────────────────────────────

/** The horizontal direction of true north at the frame's origin, in the frame: a unit `(x, z)`. */
export function northDirection(frame: MapPlaneFrame): GroundPoint {
  const { lat, lng } = frame.origin
  // A metre each way along the meridian: the exact ENU of map-plane-math, so a frame's bearing turns it as it turns the tiles.
  const step = 1 / 111_320
  const a = latLngToScene(frame, lat - step, lng)
  const b = latLngToScene(frame, lat + step, lng)
  const length = Math.hypot(b.x - a.x, b.z - a.z)
  return { x: (b.x - a.x) / length, z: (b.z - a.z) / length }
}

/** East at the origin: north turned a quarter clockwise seen from above. */
function eastOf(north: GroundPoint): GroundPoint {
  return { x: -north.z, z: north.x }
}

/** The step of the grid for a camera `heightM` above the plane: about a quarter of the height, in round metres, at least 1 m. */
export function gridStepM(heightM: number): number {
  return niceStepM(Math.max(1, Number.isFinite(heightM) ? heightM / 4 : 1))
}

/** The most grid lines either side of the origin, each way: bounds the lines a low camera asks for. Adopted. */
const GRID_MAX_LINES = 100

/**
 * The lines of a metric grid on the ground, `stepM` apart, true north-south and east-west through the frame's origin, out to
 * `halfM` (and never more than 100 lines either side): what the plane shows when there are no tiles.
 */
export function metricGridLines(frame: MapPlaneFrame, halfM: number, stepM: number): Array<[GroundPoint, GroundPoint]> {
  const lines: Array<[GroundPoint, GroundPoint]> = []
  if (!(stepM > 0) || !(halfM > 0)) return lines
  const n = northDirection(frame)
  const e = eastOf(n)
  const count = Math.min(GRID_MAX_LINES, Math.floor(halfM / stepM))
  if (count < 1) return lines
  const reach = count * stepM
  const at = (east: number, north: number): GroundPoint => ({ x: east * e.x + north * n.x, z: east * e.z + north * n.z })
  for (let i = -count; i <= count; i++) {
    lines.push([at(i * stepM, -reach), at(i * stepM, reach)])
    lines.push([at(-reach, i * stepM), at(reach, i * stepM)])
  }
  return lines
}

/** The north arrow at the origin, `lengthM` long: its shaft and the two strokes of its head, in the frame. */
export function northArrow(frame: MapPlaneFrame, lengthM: number): { tail: GroundPoint; tip: GroundPoint; left: GroundPoint; right: GroundPoint } {
  const n = northDirection(frame)
  const e = eastOf(n)
  const tip = { x: n.x * lengthM, z: n.z * lengthM }
  const back = lengthM * 0.25
  return {
    tail: { x: 0, z: 0 },
    tip,
    left: { x: tip.x - n.x * back - e.x * back * 0.6, z: tip.z - n.z * back - e.z * back * 0.6 },
    right: { x: tip.x - n.x * back + e.x * back * 0.6, z: tip.z - n.z * back + e.z * back * 0.6 },
  }
}

/** An opacity as the slider gives it, held to `MAP_PLANE_MIN_OPACITY`..1; the default for anything that is not a number. */
export function planeOpacity(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : typeof value === 'number' ? value : Number.NaN
  return Number.isFinite(n) ? Math.min(1, Math.max(MAP_PLANE_MIN_OPACITY, n)) : MAP_PLANE_DEFAULT_OPACITY
}

/** The near plane a camera needs while the plane is visible (`MAP_PLANE_MIN_NEAR_M` in map-plane-math.ts says why). */
export { MAP_PLANE_MIN_NEAR_M } from './map-plane-math.ts'

/**
 * The xr-standard gamepad button that shows or hides the map in a headset session: the thumbstick press. The headset editor's
 * other inputs are taken (trigger, grip, the stick's up and down; A/X and B/Y for the scan layers of
 * src/viewer/xr-scan-layers.ts), and no page is on screen in a session to hold a switch.
 */
export const XR_MAP_BUTTON = 3

/** Whether a press began this frame on any hand: one press is one toggle, however long it is held. `held` is last frame's. */
export function pressStarted(down: readonly boolean[], held: readonly boolean[]): { fired: boolean; held: boolean[] } {
  return { fired: down.some((pressed, hand) => pressed && !held[hand]), held: [...down] }
}

// ── The basemap ──────────────────────────────────────────────────────────────────────────────────────────────

/** What the plane's basemap takes from the page: the parts of `BasemapDeps` (src/geo/basemap-layer.ts) that are not Leaflet's. */
export interface PlaneBasemapDeps {
  loadSettings: () => Promise<unknown>
  fetchTile: (url: string, credentials: RequestCredentials) => Promise<TileSample | null>
  storage: ConsentStorage | null
  ownOrigins: () => string[]
  serverUrl: (path: string) => string
  tileAccess: (config: BasemapConfig) => TileAccess
}

/** A basemap that passed its check: its setting and how its tiles are asked for. */
export interface PlaneTiles {
  config: BasemapConfig
  access: TileAccess
}

/**
 * The plane's basemap, as `attachBasemap` decides it for a 2D map (src/geo/basemap-layer.ts) and without Leaflet: the Scan
 * server's setting; for a third-party host, the device's answer, asked once and kept under the same key as the 2D maps'
 * (`BASEMAP_CONSENT_KEY`), so a no given on one of them ends the tiles here too; then a check of the tile at the Place's origin and the one beside it (`judgeTiles`). Only a check
 * that passes gives `tiles`. Tiles that stop loading afterwards are reported as the 2D maps report them (`TILE_ERROR_RUN`).
 */
export class PlaneBasemap {
  status: BasemapStatus = { state: 'checking' }
  tiles: PlaneTiles | null = null
  /** Whether the person said yes to a host, so "Turn off" is offered. */
  revocable = false
  /** Called after every change of `status` or `tiles`. */
  onChange: () => void = () => undefined
  private readonly deps: PlaneBasemapDeps
  private config: BasemapConfig = noBasemap()
  private at: { lat: number; lng: number } = { lat: 0, lng: 0 }
  /** Whether the check could judge the tiles, for the state a stalled map comes back to. */
  private checked = true
  private generation = 0
  private failedInARow = 0
  private disposed = false
  private readonly stopListening: () => void

  constructor(deps: PlaneBasemapDeps) {
    this.deps = deps
    this.stopListening = onConsent(deps.storage, BASEMAP_CONSENT_KEY, () => this.heard())
  }

  /** An answer was given, here or on another map: a no for this host ends its tiles at once. */
  private heard(): void {
    const answer = readConsent(this.deps.storage, BASEMAP_CONSENT_KEY)
    if (!this.revocable || !answer || answer.allowed || answer.host !== this.hostName()) return
    this.generation++
    this.dropTiles()
    this.show({ state: 'declined', host: answer.host })
  }

  private show(next: BasemapStatus): BasemapStatus {
    if (!this.disposed) {
      this.status = next
      this.onChange()
    }
    return this.status
  }

  private hostName(): string {
    return 'host' in this.status && this.status.host ? this.status.host : ''
  }

  private dropTiles(): void {
    this.tiles?.access.dispose()
    this.tiles = null
  }

  /** Reads the setting and checks the tiles at `at` (the Place's origin). Resolves with the state it came to rest in. */
  async start(at: { lat: number; lng: number }): Promise<BasemapStatus> {
    this.at = at
    const mine = ++this.generation
    this.dropTiles()
    this.revocable = false
    this.failedInARow = 0
    this.show({ state: 'checking' })
    try {
      let settings: unknown
      try {
        settings = await this.deps.loadSettings()
      } catch {
        return mine === this.generation ? this.show({ state: 'unavailable' }) : this.status
      }
      if (mine !== this.generation || this.disposed) return this.status
      if (typeof settings !== 'object' || settings === null) return this.show({ state: 'unavailable' })
      let config = normalizeBasemap((settings as { basemap?: unknown }).basemap)
      if (config.problem) return this.show({ state: 'misconfigured', problem: config.problem })
      if (config.kind === 'none') return this.show({ state: 'none' })
      // Tiles the Scan server fetches are asked of the server: the provider never sees this device, so it is not asked about.
      if (config.proxiedFrom !== undefined) config = { ...config, urlTemplate: this.deps.serverUrl(config.urlTemplate) }
      this.config = config
      const host = config.proxiedFrom ?? tileHost(config.urlTemplate) ?? ''
      const origin = tileOrigin(config.urlTemplate)
      if (origin === null || !this.deps.ownOrigins().includes(origin)) {
        this.revocable = true
        const answer = readConsent(this.deps.storage, BASEMAP_CONSENT_KEY)
        if (answer?.host !== host) return this.show({ state: 'needs-consent', host })
        if (!answer.allowed) return this.show({ state: 'declined', host })
      }
      return await this.check(host, mine)
    } catch {
      return mine === this.generation ? this.show({ state: 'unavailable' }) : this.status
    }
  }

  private async check(host: string, mine: number): Promise<BasemapStatus> {
    this.show({ state: 'checking', host })
    const access = this.deps.tileAccess(this.config)
    // Any way out of here but a check that passed ends the access, so no token is renewed for tiles nobody draws.
    let kept = false
    try {
      await access.ready()
      if (mine !== this.generation || this.disposed) return this.status
      const zoom = Math.max(1, Math.min(PLANE_CHECK_ZOOM, this.config.maxZoom))
      const { x, y } = tileXY(this.at.lat, this.at.lng, zoom)
      const beside = (x + 1) % 2 ** zoom
      // The plane asks for plain tiles, never `@2x`: at a slant a tile shows few of its pixels, and four times the bytes would
      // spend the texture budget the cap was set for. The check reads what the plane will.
      const read = (tileX: number) => this.deps.fetchTile(access.sign(tileUrl(this.config.urlTemplate, { z: zoom, x: tileX, y }, false)), access.credentials)
      const [first, second] = await Promise.all([read(x), beside === x ? Promise.resolve(null) : read(beside)])
      if (mine !== this.generation || this.disposed) return this.status
      const verdict = judgeTiles(first, second, this.config.kind === 'vector' ? 'vector' : 'raster')
      if (!verdict.ok) {
        return this.show({ state: 'provider-problem', host, problem: verdict.problem, httpStatus: verdict.httpStatus, requiresKey: this.config.requiresKey })
      }
      this.tiles = { config: this.config, access }
      this.checked = verdict.checked
      kept = true
      return this.show({ state: 'ready', host, checked: verdict.checked })
    } finally {
      if (!kept) access.dispose()
    }
  }

  private answer(allowed: boolean): void {
    writeConsent(this.deps.storage, BASEMAP_CONSENT_KEY, { host: this.hostName(), allowed })
  }

  /** "Show map": yes for this host, kept on this device, and the check runs. */
  allow(): Promise<BasemapStatus> {
    this.answer(true)
    return this.start(this.at)
  }

  /** "Keep blank" or "Turn off": no for this host, kept on this device; the tiles go (`heard`). */
  decline(): void {
    this.answer(false)
  }

  retry(): Promise<BasemapStatus> {
    return this.start(this.at)
  }

  /** A tile drew: tiles that had stopped loading load again. */
  tileLoaded(): void {
    this.failedInARow = 0
    if (this.tiles && this.status.state === 'provider-problem' && this.status.problem === 'stalled') {
      this.show({ state: 'ready', host: this.status.host, checked: this.checked })
    }
  }

  /** A tile did not load (after its one retry, for the Scan server's own route): three in a row are reported. */
  tileFailed(): void {
    if (this.status.state !== 'ready') return
    this.failedInARow += 1
    if (this.failedInARow >= TILE_ERROR_RUN) {
      this.show({ state: 'provider-problem', host: this.status.host, problem: 'stalled', requiresKey: this.config.requiresKey })
    }
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.stopListening()
    this.dropTiles()
  }
}

/** One button the plane's basemap offers: the 2D maps' choices (`buttonsFor`, src/geo/basemap-layer.ts). */
export interface PlaneBasemapAction {
  action: 'allow' | 'decline' | 'retry'
  label: string
}

/**
 * The buttons a basemap state offers, as the 2D maps offer them: the question's two answers; "Show map" after a no; "Check
 * again" when the server or the host did not answer; and "Turn off" wherever a yes was given, so it can be taken back.
 */
export function planeBasemapActions(status: BasemapStatus, revocable: boolean): PlaneBasemapAction[] {
  const turnOff: PlaneBasemapAction[] = revocable ? [{ action: 'decline', label: 'Turn off' }] : []
  switch (status.state) {
    case 'needs-consent': return [{ action: 'allow', label: 'Show map' }, { action: 'decline', label: 'Keep blank' }]
    case 'declined': return [{ action: 'allow', label: 'Show map' }]
    case 'unavailable': return [{ action: 'retry', label: 'Check again' }]
    case 'provider-problem': return [{ action: 'retry', label: 'Check again' }, ...turnOff]
    case 'ready': return turnOff
    default: return []
  }
}

/** The credit as plain words, for a picture that cannot hold a link (the floor credit of a headset session). */
export function planeCreditText(credits: ReadonlyArray<{ text: string }>): string {
  return credits.length > 0 ? `Map: ${credits.map((credit) => credit.text).join(' · ')}` : ''
}

/**
 * The words for the plane's basemap: the 2D maps' (`basemapStatusText`), except where those speak of pins on a blank map, which
 * the plane shows as a grid. `gridLines` is the plane's own: false where it draws only its north arrow.
 */
export function planeBasemapWords(status: BasemapStatus, gridLines = true): { headline: string; detail: string } {
  const instead = gridLines ? 'A metric grid and a north arrow show instead.' : 'A north arrow shows instead.'
  switch (status.state) {
    case 'none':
      return { headline: 'No basemap configured', detail: instead }
    case 'unavailable':
      return { headline: 'Basemap settings unavailable', detail: `The Scan server did not send them. ${instead}` }
    case 'misconfigured':
      return { headline: 'Basemap setting is not valid', detail: `${basemapProblemText(status.problem)} ${instead}` }
    case 'needs-consent':
      return {
        headline: `Show map tiles from ${status.host}?`,
        detail: `That host sees where the map is looking, your IP address and this app's address. Say no and a ${gridLines ? 'metric grid' : 'north arrow'} shows instead.`,
      }
    case 'declined':
      return { headline: 'Map tiles are off on this device', detail: `They would come from ${status.host}. ${instead}` }
    default:
      return basemapStatusText(status)
  }
}

// ── Nudging a scan against the map ───────────────────────────────────────────────────────────────────────────

/** The nudge's steps: metres along the floor, and degrees about the vertical. Adopted (the dialog's own steps, and finer). */
export const NUDGE_STEPS_M: readonly number[] = [0.05, 0.25, 1, 5]
export const NUDGE_DEFAULT_STEP_M = 0.25
export const NUDGE_TURNS_DEG: readonly number[] = [-5, -1, 1, 5]

/** Whether two placements are the same, to a micrometre: what the 3D view shows against what a nudge put there. */
export function samePlacement(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined, eps = 1e-6): boolean {
  if (!a || !b || a.length !== 16 || b.length !== 16) return false
  for (let i = 0; i < 16; i++) if (!(Math.abs(a[i]! - b[i]!) <= eps)) return false
  return true
}

export interface NudgeWords {
  tone: 'ok' | 'warn' | 'error' | ''
  text: string
}

/**
 * One scan's nudge in the 3D view. It holds the map placement dialog's editor for the scan (`GeoPlacementEditor`), the
 * placement it last showed on the scan (`applied`), and what to say. The page applies the matrices it returns to the scan and
 * reports what the scan shows each frame (`follow`): a move made another way (the gizmo, Discard, an undo of the right panel)
 * ends the nudge, so it never saves a placement other than the one on screen.
 */
export class MapNudge {
  readonly scanId: string
  editor: GeoPlacementEditor | null = null
  applied: number[] | null = null
  saving = false
  words: NudgeWords = { tone: '', text: '' }

  constructor(scanId: string) {
    this.scanId = scanId
  }

  /** Whether the nudge has an editor: the scan's place on Earth was read and it can be moved. */
  get open(): boolean {
    return this.editor !== null
  }

  /** Whether there is a move that is not saved. */
  changed(): boolean {
    return this.editor?.changed() ?? false
  }

  /**
   * Starts from the server's answer for the scan, if the 3D view shows the scan where the server has it (`shown`): a move that
   * is not saved would otherwise jump back, and a save here would replace it unseen. False, with the reason in `words`, when it
   * cannot start.
   */
  start(reply: ScanGeoPoseReply, shapes: readonly FootprintShape[], shown: readonly number[] | null, now: () => Date = () => new Date()): boolean {
    this.editor = null
    this.applied = null
    if (!samePlacement(shown, reply.placement)) {
      this.words = { tone: 'warn', text: 'This scan has a move that is not saved. Save or discard it first, then nudge it on the map.' }
      return false
    }
    const opened = GeoPlacementEditor.open(reply, shapes, now)
    if (!opened.ok) {
      this.words = { tone: 'warn', text: opened.message }
      return false
    }
    this.editor = opened.editor
    this.applied = [...reply.placement]
    const held = reply.anchor !== null && reply.anchorHeld !== false
    this.words = { tone: '', text: held ? 'Anchored on the map. Nudge it, then Save.' : 'Not anchored on the map yet: nudge it into place, then Save.' }
    return true
  }

  private show(): number[] | null {
    const editor = this.editor
    if (!editor) return null
    const matrix = editor.matrix()
    this.applied = [...matrix]
    const problems = editor.problems()
    this.words = problems.length > 0
      ? { tone: 'warn', text: problems.join(' ') }
      : editor.changed() ? { tone: '', text: 'Moved on the map. Not saved yet.' } : { tone: '', text: 'Where the server has it.' }
    return matrix
  }

  /** Moves the scan `east` and `north` metres along the floor. The placement to show, or null with no editor. */
  move(east: number, north: number): number[] | null {
    if (!this.editor || this.saving) return null
    this.editor.moveBy(east, north)
    return this.show()
  }

  /** Turns the scan `turnDeg` clockwise seen from above, about the middle of its footprint. */
  turn(turnDeg: number): number[] | null {
    if (!this.editor || this.saving) return null
    this.editor.turnBy(turnDeg)
    return this.show()
  }

  /** Back to where the server has the scan. */
  revert(): number[] | null {
    if (!this.editor || this.saving) return null
    this.editor.revert()
    return this.show()
  }

  undo(): number[] | null {
    if (!this.editor || this.saving || !this.editor.canUndo()) return null
    this.editor.undo()
    return this.show()
  }

  /**
   * What the 3D view shows of the scan now. A placement other than the one this nudge put there (or no scan) ends the nudge:
   * it was moved another way, and its next nudge starts again from the server. Returns whether the nudge is still open.
   */
  follow(shown: readonly number[] | null): boolean {
    if (!this.editor || this.saving) return this.editor !== null
    if (samePlacement(shown, this.applied)) return true
    this.close({ tone: 'warn', text: 'The scan was moved another way, so the nudge starts again from where the server has it.' })
    return false
  }

  /**
   * The server now holds `placement` for the scan: a save here, or on the map dialog. A save of this nudge's own draft keeps it
   * open on the new revision; anything else ends it, since its draft was made against what the server held before.
   */
  placed(placement: readonly number[]): void {
    if (this.editor && samePlacement(this.editor.reply.placement, placement)) {
      this.applied = [...placement]
      return
    }
    if (this.editor) this.close({ tone: '', text: 'Saved on the map. The nudge starts again from there.' })
  }

  /** Ends the nudge, saying why. */
  close(words: NudgeWords = { tone: '', text: '' }): void {
    this.editor = null
    this.applied = null
    this.words = words
  }

  /**
   * Saves the nudge (`saveDraft`: `send` is `saveScanGeoPose` with the page's slug and env, which PUTs `{ expectedRevision,
   * anchor }`), and has the page put the scan where the server placed it (`placed`), whatever the answer was. Nothing is sent
   * when there is no move, or the move cannot be saved.
   */
  async save(
    send: (expectedRevision: number, anchor: ScanEarthAnchor) => Promise<ScanGeoSaveOutcome>,
    placed: (placement: number[]) => void,
  ): Promise<ScanGeoSaveOutcome | null> {
    const editor = this.editor
    if (!editor || this.saving || !editor.changed()) return null
    const problems = editor.problems()
    if (problems.length > 0) {
      this.words = { tone: 'error', text: problems.join(' ') }
      return null
    }
    this.saving = true
    this.words = { tone: '', text: 'Saving…' }
    try {
      const { outcome, words } = await saveDraft(editor, send, (placement) => {
        // What the scan will show once the page has placed it, so `follow` does not take it for a move made another way.
        this.applied = [...placement]
        placed(placement)
      })
      this.words = words
      return outcome
    } finally {
      this.saving = false
    }
  }
}
