/**
 * A scan's pose on Earth (TAM-8, G4 of the 2026-12-04 geo review): where its origin is and which way it faces, read from the
 * Place's georeference and the scan's placement in the scene; and the other way round, the placement a pose on Earth gives a
 * scan, which is what the map placement editor saves (`EditPatch.geoAnchor`).
 *
 * ## The scene is a local tangent plane
 *
 * A world that declares the right-handed scene (ADR 0015: x east, y up, z south) is the local tangent plane at the world's
 * origin: the scene point (x, y, z) is the ENU offset (x, -z, y) from it (`enuFromScene`, ./enu.ts), and the exact WGS-84
 * maths of ./enu.ts turns that into a latitude, a longitude and a height, and back. The origin is the Place's georeference
 * origin once the Place has one (`resolveWorldOrigin`, server/world/world_origin.ts: the scene is then *registered*), and
 * before that the best phone fix the world was given, which is approximate. A world written before the right-handed scene
 * (`z: 'north'`) is mirrored, and nothing here reads it.
 *
 * The scene's y = 0 is the Place floor, whose height is the georeference origin's, with its datum (`georeferenceHeight`,
 * ./georef.ts). A height is only ever given with a datum, and a height in one datum is never read as one in another: a scan
 * whose anchor has no height, or a height in another datum than the origin's, keeps the height it has in the scene.
 *
 * ## Heading
 *
 * A scan's heading is the TRUE bearing of its forward axis, its local -Z (the way the camera faced when the capture's session
 * began), measured at the scan's own position: the bearing of a scene direction is read in the local ENU frame of the point
 * it starts at, so it includes the meridian convergence between that point and the origin (about 0.08 degrees 5 km east of
 * an origin at 60 degrees north, nothing a Place notices, but the maths is exact and the tests hold it to that).
 *
 * The GeoPose of a scan (`toScanGeoPose`) uses the object frame the Place's own GeoPose uses (`GEOPOSE_OBJECT_FRAME`,
 * ./georef.ts) with the scan's axes: X = scan +X, Y = scan -Z (forward), Z = scan +Y (up), so a scan calibrated in the Place
 * frame at the Place's origin has the Place's GeoPose.
 *
 * Pure: no DOM, Node or THREE reference (ADR 0002). The server and the editor share it.
 */
import { enuFromScene, enuToGeodetic, geodeticToEnu, sceneFromEnu, type Geodetic } from './enu.ts'
import { declinationDeg, type DeclinationStatus } from './declination.ts'
import {
  ACCURACY_FLOORS,
  accuracyAt,
  BEARING_SIGMA_MAX_DEG,
  georeferenceHeight,
  isGeoidModelName,
  isGeoreferenceHeightM,
  MAX_ORIGIN_LATITUDE_DEG,
  ORIGIN_ACCURACY_MAX_M,
  wrapLongitudeDeg,
  type GeoPoseBasicQuaternion,
} from './georef.ts'
import { hasGeoPose, normaliseBearingDeg } from './geo.ts'
import { isMatrix16 } from './mat4.ts'
import { isHandPlaced } from './scan-hand-placement.ts'
import { liveScanPlacementPatches, normaliseZeros } from './scan-placement.ts'
import type {
  EditPatch,
  ProjectGeoreference,
  ScanEarthAnchor,
  ScanEarthHeight,
  ScanManifest,
  Vec3,
  WorldProject,
} from './types.ts'

export type { ScanEarthAnchor, ScanEarthHeight }

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/** A direction shorter than this has no bearing: an axis that points straight up or down. */
const NO_HORIZONTAL = 1e-9

/**
 * How far an anchor and the placement it is on may disagree and still be the same pose: 1 cm and 0.01 degrees. A round trip
 * through the maths agrees to well under a micrometre (tests/unit/server/scan_geo.test.ts); what is caught is a placement that
 * was solved under another origin (an undo past the server's own re-solve, see `liveEarthAnchor`).
 */
export const ANCHOR_HELD_TOLERANCE_M = 0.01
export const ANCHOR_HELD_TOLERANCE_DEG = 0.01

// ─── The scene's frame on Earth ──────────────────────────────────────────────

/** Where the scene of a world is on Earth. */
export interface SceneEarthFrame {
  /** The scene's (0, 0, 0): the world's origin. */
  origin: { lat: number; lng: number }
  /** The height of the scene's y = 0 with its datum, or null when none is known. */
  originHeight: ScanEarthHeight | null
  /** The Place's georeference when it registers the scene, else null: the origin is then a phone's fix, approximate. */
  georeference: ProjectGeoreference | null
}

export type SceneEarthFrameProblem = 'legacy-world' | 'no-origin'

export type SceneEarthFrameResult =
  | { ok: true; frame: SceneEarthFrame }
  | { ok: false; reason: SceneEarthFrameProblem; message: string }

/**
 * The frame on Earth of a world's scene, or why it has none: a world that does not declare the right-handed scene
 * (`'legacy-world'`: its GPS placements are mirrored, ADR 0015), or one with no origin yet (`'no-origin'`: no georeference and
 * no scan with a fix). A georeference is the origin whatever the world file says its origin is: it is the scene's (0, 0, 0) by
 * definition (`effectiveOrigin`, server/world/world_origin.ts). A phone's altitude is never the floor's height.
 */
export function sceneEarthFrame(world: Pick<WorldProject, 'localFrame' | 'originGeoPose' | 'georeference'>): SceneEarthFrameResult {
  if (world.localFrame?.axes?.z !== 'south') {
    return {
      ok: false,
      reason: 'legacy-world',
      message: 'This Place was made before the map axes were fixed, so its positions cannot be read on a map.',
    }
  }
  const georeference = world.georeference ?? null
  if (georeference) {
    return {
      ok: true,
      frame: {
        origin: { lat: georeference.origin.lat, lng: georeference.origin.lng },
        originHeight: heightOf(georeferenceHeight(georeference)),
        georeference,
      },
    }
  }
  if (hasGeoPose(world.originGeoPose) && Number.isFinite(world.originGeoPose.lat) && Number.isFinite(world.originGeoPose.lng)) {
    return { ok: true, frame: { origin: { lat: world.originGeoPose.lat, lng: world.originGeoPose.lng }, originHeight: null, georeference: null } }
  }
  return { ok: false, reason: 'no-origin', message: 'This Place has no location yet: set one in Place location first.' }
}

function heightOf(height: ReturnType<typeof georeferenceHeight>): ScanEarthHeight | null {
  if (!height) return null
  return height.datum === 'ellipsoid'
    ? { datum: 'ellipsoid', heightM: height.heightM }
    : { datum: 'orthometric', heightM: height.heightM, geoidModel: height.geoidModel }
}

/** Whether two heights are measured from the same thing: the ellipsoid, or the same named geoid model. */
export function sameHeightDatum(a: ScanEarthHeight | null | undefined, b: ScanEarthHeight | null | undefined): boolean {
  if (!a || !b || a.datum !== b.datum) return false
  return a.datum === 'ellipsoid' || (b.datum === 'orthometric' && a.geoidModel === b.geoidModel)
}

/** What a height is measured from, as a sentence says it: "from the WGS84 ellipsoid", "from sea level (EGM2008)". */
export function heightDatumWords(height: ScanEarthHeight): string {
  return height.datum === 'ellipsoid' ? 'from the WGS84 ellipsoid' : `from sea level (${height.geoidModel})`
}

/**
 * Why `height` cannot place a scan in this frame, or null when it can or there is none. The scene's y = 0 is the Place floor,
 * and a height in one datum is never read as one in another (the module comment), so a height is used only when the floor has
 * one in the same datum (`earthToScene`). Any other height would be kept on the anchor, shown and exported as the scan's
 * height, while the scene left the scan where it was: an unregistered Place's floor has no height at all, and a registered
 * one has the datum its georeference was given in.
 */
export function anchorHeightProblem(frame: SceneEarthFrame, height: ScanEarthHeight | null): string | null {
  if (!height || sameHeightDatum(height, frame.originHeight)) return null
  if (!frame.originHeight) {
    return 'This Place\'s floor has no height on Earth yet, so no height can be used: the scan keeps its height in the Place. Leave Height empty.'
  }
  return `This Place's floor height is measured ${heightDatumWords(frame.originHeight)}, so a height measured ${heightDatumWords(height)} `
    + `cannot be used. Give the height ${heightDatumWords(frame.originHeight)}, or leave Height empty to keep the scan's height in the Place.`
}

function withHeightM(datum: ScanEarthHeight, heightM: number): ScanEarthHeight {
  return datum.datum === 'ellipsoid' ? { datum: 'ellipsoid', heightM } : { datum: 'orthometric', heightM, geoidModel: datum.geoidModel }
}

/**
 * The origin as ./enu.ts takes it. The ENU maths wants an ellipsoidal height; an orthometric one is used in its place (they
 * differ by the geoid undulation, under about 110 m, which changes a horizontal offset of 250 m by under 5 micrometres), and a
 * missing one is 0. Heights are then read as differences from it, which the datum does not change within a Place.
 */
function originGeodetic(frame: SceneEarthFrame): Geodetic {
  return { lat: frame.origin.lat, lng: frame.origin.lng, altitudeM: frame.originHeight?.heightM ?? 0 }
}

/** A position on Earth: WGS84 degrees, and a height with its datum or none. */
export interface EarthPoint {
  lat: number
  lng: number
  height: ScanEarthHeight | null
}

function geodeticOfScene(frame: SceneEarthFrame, p: Vec3): Geodetic {
  return enuToGeodetic(originGeodetic(frame), enuFromScene(p))
}

/** Where a scene point is on Earth. Its height is the origin's plus the rise above it, in the origin's datum, or null with none. */
export function sceneToEarth(frame: SceneEarthFrame, p: Vec3): EarthPoint {
  const origin = originGeodetic(frame)
  const g = enuToGeodetic(origin, enuFromScene(p))
  return {
    lat: g.lat,
    lng: wrapLongitudeDeg(g.lng),
    height: frame.originHeight ? withHeightM(frame.originHeight, frame.originHeight.heightM + (g.altitudeM - origin.altitudeM)) : null,
  }
}

/**
 * The scene point of a position on Earth. Its y is the height difference from the origin when the position has a height in the
 * origin's datum, and `keepY` (the height it has in the scene now) otherwise.
 */
export function earthToScene(frame: SceneEarthFrame, point: EarthPoint, keepY: number): Vec3 {
  const origin = originGeodetic(frame)
  const rise = point.height && frame.originHeight && sameHeightDatum(point.height, frame.originHeight)
    ? point.height.heightM - frame.originHeight.heightM
    : null
  const scene = sceneFromEnu(geodeticToEnu(origin, { lat: point.lat, lng: point.lng, altitudeM: origin.altitudeM + (rise ?? keepY) }))
  return rise === null ? { x: scene.x, y: keepY, z: scene.z } : scene
}

/** The horizontal distance of a scene point from the scene's origin, metres. */
export function sceneDistanceM(p: Vec3): number {
  return Math.hypot(p.x, p.z)
}

// ─── Bearings in the scene ───────────────────────────────────────────────────

/** The bearing of a horizontal scene direction against the scene's own north (-z), degrees: east is (1, 0), north is (0, -1). */
function gridBearingDeg(dx: number, dz: number): number {
  return Math.atan2(dx, -dz) * RAD_TO_DEG
}

/** How far along each scene axis `sceneAxesAt` steps: long, so the 1e-9 m rounding of an Earth-centred coordinate is lost in it. */
const AXIS_STEP_M = 1000

/**
 * The scene's east (+x) and north (-z) axes at scene point `p`, written in the local ENU frame of `p` (its east and north
 * components). The scene is the tangent plane at the origin and every point of it maps affinely into Earth-centred coordinates,
 * as does the local frame of `p`, so this 2 x 2 map is exact: it holds the meridian convergence between the origin and `p`.
 */
function sceneAxesAt(frame: SceneEarthFrame, p: Vec3): { east: { e: number; n: number }; north: { e: number; n: number } } {
  const at = geodeticOfScene(frame, p)
  const east = geodeticToEnu(at, geodeticOfScene(frame, { x: p.x + AXIS_STEP_M, y: p.y, z: p.z }))
  const north = geodeticToEnu(at, geodeticOfScene(frame, { x: p.x, y: p.y, z: p.z - AXIS_STEP_M }))
  return {
    east: { e: east.east / AXIS_STEP_M, n: east.north / AXIS_STEP_M },
    north: { e: north.east / AXIS_STEP_M, n: north.north / AXIS_STEP_M },
  }
}

/**
 * The TRUE bearing, at scene point `p`, of the horizontal scene direction (dx, dz), degrees clockwise from true north; null for a
 * direction with no horizontal part. Read in the local ENU frame of `p`.
 */
export function trueBearingOfSceneDirection(frame: SceneEarthFrame, p: Vec3, dx: number, dz: number): number | null {
  const length = Math.hypot(dx, dz)
  if (!(length > NO_HORIZONTAL)) return null
  const axes = sceneAxesAt(frame, p)
  // (dx, dz) in the scene is (east, north) = (dx, -dz) in the origin's frame.
  const e = dx * axes.east.e - dz * axes.north.e
  const n = dx * axes.east.n - dz * axes.north.n
  return normaliseBearingDeg(Math.atan2(e, n) * RAD_TO_DEG)
}

/** The unit horizontal scene direction (dx, dz) whose TRUE bearing at scene point `p` is `bearingDeg`: the exact inverse of the above. */
export function sceneDirectionOfTrueBearing(frame: SceneEarthFrame, p: Vec3, bearingDeg: number): { dx: number; dz: number } {
  const axes = sceneAxesAt(frame, p)
  const b = bearingDeg * DEG_TO_RAD
  const wantE = Math.sin(b)
  const wantN = Math.cos(b)
  // Solve [east north] (E, N) = (wantE, wantN) for the origin-frame direction (E, N). The map is within a few millionths of the
  // identity over a Place, so its determinant is positive and the solution points the same way as the bearing.
  const det = axes.east.e * axes.north.n - axes.north.e * axes.east.n
  const E = (wantE * axes.north.n - axes.north.e * wantN) / det
  const N = (axes.east.e * wantN - wantE * axes.east.n) / det
  const length = Math.hypot(E, N)
  return { dx: E / length, dz: -N / length }
}

/** A placement's origin: its translation. */
function originOf(matrix: readonly number[]): Vec3 {
  return { x: matrix[12]!, y: matrix[13]!, z: matrix[14]! }
}

/**
 * The heading of a placement: the TRUE bearing of the scan's forward axis (its local -Z, the third column negated) at the scan's
 * origin, degrees clockwise from true north. Null for a matrix that is not 16 finite numbers, or whose forward axis is vertical.
 */
export function placementHeadingDeg(frame: SceneEarthFrame, matrix: readonly number[]): number | null {
  if (!isMatrix16(matrix)) return null
  return trueBearingOfSceneDirection(frame, originOf(matrix), -matrix[8]!, -matrix[10]!)
}

/**
 * The placement that puts a scan's origin at `anchor`'s position, its forward axis at `anchor`'s heading, and keeps everything
 * else the current placement has: its size, any tilt, and its height in the scene when the anchor gives none in the origin's
 * datum. It is `T(target) x Ry(turn) x linear(current)`: the turn is about the vertical, so a level scan stays level. Null when
 * the current placement is not 16 finite numbers or its forward axis is vertical (there is no heading to turn).
 */
export function placementFromEarthAnchor(
  frame: SceneEarthFrame,
  current: readonly number[],
  anchor: Pick<ScanEarthAnchor, 'lat' | 'lng' | 'height' | 'headingDeg'>,
): number[] | null {
  if (!isMatrix16(current)) return null
  const forwardX = -current[8]!
  const forwardZ = -current[10]!
  if (!(Math.hypot(forwardX, forwardZ) > NO_HORIZONTAL)) return null
  const target = earthToScene(frame, anchor, current[13]!)
  const wanted = sceneDirectionOfTrueBearing(frame, target, anchor.headingDeg)
  // Ry(a) turns a direction's bearing by -a (a positive turn about +Y is counter-clockwise seen from above), so the bearing
  // grows by `turn` under Ry(-turn).
  const turn = (gridBearingDeg(wanted.dx, wanted.dz) - gridBearingDeg(forwardX, forwardZ)) * DEG_TO_RAD
  const c = Math.cos(-turn)
  const s = Math.sin(-turn)
  const out = new Array<number>(16).fill(0)
  for (let column = 0; column < 3; column++) {
    const x = current[column * 4]!
    const y = current[column * 4 + 1]!
    const z = current[column * 4 + 2]!
    out[column * 4] = c * x + s * z
    out[column * 4 + 1] = y
    out[column * 4 + 2] = -s * x + c * z
  }
  out[12] = target.x
  out[13] = target.y
  out[14] = target.z
  out[15] = 1
  return normaliseZeros(out)
}

// ─── The anchor a person gives ───────────────────────────────────────────────

export const SCAN_EARTH_ANCHOR_SOURCES = ['map-click', 'typed', 'survey'] as const

const ANCHOR_FIELDS = new Set(['datum', 'lat', 'lng', 'height', 'headingDeg', 'accuracyM', 'headingAccuracyDeg', 'source'])

export type ScanEarthAnchorCheck =
  | { ok: true; anchor: ScanEarthAnchor }
  | { ok: false; errors: string[] }

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function readHeight(value: unknown, errors: string[]): ScanEarthHeight | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push('height must be null or { datum, heightM }.')
    return null
  }
  const h = value as Record<string, unknown>
  if (!isGeoreferenceHeightM(h['heightM'])) {
    errors.push('height.heightM must be a number of metres between -1000 and 850000.')
    return null
  }
  if (h['datum'] === 'ellipsoid') return { datum: 'ellipsoid', heightM: h['heightM'] }
  if (h['datum'] === 'orthometric') {
    if (!isGeoidModelName(h['geoidModel'])) {
      errors.push('An orthometric height needs the geoid model it was taken against (geoidModel, such as EGM2008).')
      return null
    }
    return { datum: 'orthometric', heightM: h['heightM'], geoidModel: h['geoidModel'] }
  }
  errors.push("height.datum must be 'ellipsoid' or 'orthometric'.")
  return null
}

/**
 * A scan's anchor as a person sent it, checked: WGS84 degrees with the latitude inside +-89.999 and the longitude wrapped into
 * [-180, 180], a height with its datum or none, a heading folded into [0, 360), and accuracies that are positive, no worse than
 * the georeference's own limits, and held to the floor of their source (`ACCURACY_FLOORS`, ./georef.ts: a click on imagery
 * cannot claim better than 3.5 m and 1 degree). A field this record does not have is refused, so nothing unread is stored.
 */
export function validateScanEarthAnchor(value: unknown): ScanEarthAnchorCheck {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, errors: ['anchor must be an object.'] }
  const a = value as Record<string, unknown>
  const errors: string[] = []
  for (const key of Object.keys(a)) if (!ANCHOR_FIELDS.has(key)) errors.push(`anchor.${key} is not a field of a scan's anchor.`)
  if (a['datum'] !== undefined && a['datum'] !== 'WGS84') errors.push("datum must be 'WGS84'.")
  const lat = a['lat']
  const lng = a['lng']
  if (!finiteNumber(lat) || Math.abs(lat) > MAX_ORIGIN_LATITUDE_DEG) errors.push(`lat must be degrees between -${MAX_ORIGIN_LATITUDE_DEG} and ${MAX_ORIGIN_LATITUDE_DEG}.`)
  if (!finiteNumber(lng) || Math.abs(lng) > 540) errors.push('lng must be degrees, east positive.')
  const height = readHeight(a['height'], errors)
  if (!finiteNumber(a['headingDeg'])) errors.push('headingDeg must be a number of degrees clockwise from true north.')
  const source = a['source'] ?? 'map-click'
  if (!SCAN_EARTH_ANCHOR_SOURCES.includes(source as ScanEarthAnchor['source'])) errors.push("source must be 'map-click', 'typed' or 'survey'.")
  const accuracyM = a['accuracyM']
  if (!finiteNumber(accuracyM) || accuracyM <= 0 || accuracyM > ORIGIN_ACCURACY_MAX_M) {
    errors.push(`accuracyM must be a number of metres above 0 and at most ${ORIGIN_ACCURACY_MAX_M}.`)
  }
  const headingAccuracyDeg = a['headingAccuracyDeg']
  if (!finiteNumber(headingAccuracyDeg) || headingAccuracyDeg <= 0 || headingAccuracyDeg > BEARING_SIGMA_MAX_DEG) {
    errors.push(`headingAccuracyDeg must be a number of degrees above 0 and at most ${BEARING_SIGMA_MAX_DEG}.`)
  }
  if (errors.length > 0) return { ok: false, errors }
  const floor = ACCURACY_FLOORS[source as ScanEarthAnchor['source']]
  return {
    ok: true,
    anchor: {
      datum: 'WGS84',
      lat: lat as number,
      lng: wrapLongitudeDeg(lng as number),
      height,
      headingDeg: normaliseBearingDeg(a['headingDeg'] as number),
      accuracyM: Math.max(accuracyM as number, floor.originM),
      headingAccuracyDeg: Math.max(headingAccuracyDeg as number, floor.bearingDeg),
      source: source as ScanEarthAnchor['source'],
    },
  }
}

/** The angle from `a` to `b`, degrees, folded into [-180, 180). */
export function headingDifferenceDeg(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180
}

/** The horizontal distance between two positions, metres, on the ellipsoid (exact for the distances of a Place). */
export function groundDistanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const enu = geodeticToEnu({ lat: a.lat, lng: a.lng, altitudeM: 0 }, { lat: b.lat, lng: b.lng, altitudeM: 0 })
  return Math.hypot(enu.east, enu.north)
}

/**
 * The anchor holding a scan, with the patch it is on: the `geoAnchor` of the scan's last live placement patch (the move an undo
 * would take back, `liveScanPlacementPatches`), or null when that patch has none or the scan has no live move. An undo of an
 * anchored move goes back to the move before it, so the anchor of that one holds the scan again.
 */
export function liveEarthAnchor(
  patches: readonly EditPatch[],
  scan: Pick<ScanManifest, 'scanId' | 'filename'>,
): { anchor: ScanEarthAnchor; patch: EditPatch } | null {
  const live = liveScanPlacementPatches(patches, scan)
  const last = live[live.length - 1]
  return last?.geoAnchor ? { anchor: last.geoAnchor, patch: last } : null
}

/**
 * How many placement records the log holds for a scan: every scope-'scan' patch with a matrix that names it, undo records and the
 * server's own records included. It only ever grows, and every change to where the scan is adds one, so it is the revision a
 * save of the scan's pose names (`PUT /worlds/:slug/scans/:scanId/geo-pose`).
 */
export function scanPlacementRevision(patches: readonly EditPatch[], scan: Pick<ScanManifest, 'scanId' | 'filename'>): number {
  let count = 0
  for (const patch of patches) {
    if (patch && typeof patch === 'object' && patch.scope === 'scan' && Array.isArray(patch.transform?.matrix)
      && (patch.scanId === scan.scanId || patch.targetId === scan.filename)) count += 1
  }
  return count
}

// ─── A scan's pose on Earth ──────────────────────────────────────────────────

/**
 * What a scan's pose on Earth is read from:
 *
 *  - `'earth-anchor'`: a person put it on the map (or typed it), and the server holds it there (`EditPatch.geoAnchor`).
 *  - `'georeference'`: its calibration in the Place frame, carried by the Place's georeference.
 *  - `'gps-compass'`: its own phone fix and compass. Approximate.
 *  - `'hand-placed'`: a person moved it in the scene of a registered Place: it is where the scene puts it, and how well it was
 *    lined up by hand is not known.
 */
export type ScanEarthPoseSource = 'earth-anchor' | 'georeference' | 'gps-compass' | 'hand-placed'

export interface ScanEarthPose {
  /** Latitude of the scan's origin (its local (0, 0, 0)), degrees, WGS84. */
  lat: number
  lng: number
  /** The origin's height with its datum, or null when the Place has none. */
  height: ScanEarthHeight | null
  /** TRUE bearing of the scan's forward axis (local -Z) at its origin, degrees clockwise from true north; null when it points up or down. */
  headingDeg: number | null
  /** Horizontal accuracy of the position, metres (R68), or null when nothing says. */
  accuracyM: number | null
  /** One standard deviation of the heading, degrees, or null when nothing says. */
  headingAccuracyDeg: number | null
  source: ScanEarthPoseSource
  /** Whether the Place's georeference registers the scene. False: the origin is a phone's fix, and every position is approximate. */
  registered: boolean
  /** The horizontal distance of the scan's origin from the scene's origin, metres. */
  distanceM: number
}

export type ScanEarthPoseProblem = SceneEarthFrameProblem | 'on-grid' | 'not-registered' | 'other-frame' | 'bad-placement'

export type ScanEarthPoseResult =
  | { ok: true; pose: ScanEarthPose; anchor: ScanEarthAnchor | null; anchorHeld: boolean | null }
  | { ok: false; reason: ScanEarthPoseProblem; message: string; anchor: ScanEarthAnchor | null; anchorHeld: null }

/**
 * What `GET` and `PUT /worlds/:slug/scans/:scanId/geo-pose` answer about one scan (server/world/scan_geo_routes.ts): one
 * definition for the server that writes it and the editor that reads it (src/world/scan-geo-client.ts).
 */
export interface ScanGeoPoseReply {
  scanId: string
  filename: string
  name: string
  /** The revision a save names: how many placement records the log holds for the scan. */
  revision: number
  /** The scene's frame on Earth, or null with `frameProblem` saying why there is none. */
  frame: { origin: { lat: number; lng: number }; originHeight: ScanEarthHeight | null; registered: boolean; georefVersion: number } | null
  frameProblem: { reason: string; message: string } | null
  pose: ScanEarthPose | null
  poseProblem: { reason: ScanEarthPoseProblem; message: string } | null
  /** The anchor holding the scan, when a person put it on the map, and whether its placement still holds it. */
  anchor: ScanEarthAnchor | null
  anchorHeld: boolean | null
  /** The scan's placement now (`localToWorld`), and what "reset to calibrated" goes back to. */
  placement: number[]
  calibratedPlacement: number[] | null
  /** The farthest from the origin a save may put the scan, metres. */
  maxRadiusM: number
}

const NO_POSE_MESSAGES: Record<Exclude<ScanEarthPoseProblem, SceneEarthFrameProblem>, string> = {
  'on-grid': 'This scan stands on the grid: nothing has said where it is yet. Place it on the map to give it a position.',
  'not-registered': 'This scan is placed in the Place, and the Place is not on the map yet. Set the Place location, or place the scan on the map.',
  'other-frame': 'This scan was aligned to another reference than the Place\'s, so the Place\'s location does not carry it. Place it on the map to give it a position.',
  'bad-placement': 'This scan\'s placement is not a position.',
}

/**
 * Whether an anchor is where the placement puts the scan: within 1 cm and 0.01 degrees ({@link ANCHOR_HELD_TOLERANCE_M}). A
 * placement solved under another origin is not (an undo can step back past the server's re-solve), and the pose is then read
 * from the placement, not from the anchor.
 */
function anchorHeldBy(frame: SceneEarthFrame, matrix: readonly number[], anchor: ScanEarthAnchor): boolean {
  const at = sceneToEarth(frame, originOf(matrix))
  const heading = placementHeadingDeg(frame, matrix)
  return groundDistanceM(at, anchor) <= ANCHOR_HELD_TOLERANCE_M
    && heading !== null && Math.abs(headingDifferenceDeg(heading, anchor.headingDeg)) <= ANCHOR_HELD_TOLERANCE_DEG
}

/**
 * A scan's pose on Earth, or why it has none. Read from the world as the server holds it (the patch log, the scan's row and the
 * world's origin and georeference):
 *
 *  1. A scan held by a person's anchor is where the anchor says, as sure as the person said (`'earth-anchor'`). Its height is
 *     the anchor's only when the scene used it (`anchorHeightProblem`); otherwise it is the height the scene holds, so the
 *     pose and its export never claim a height the scan is not at.
 *  2. A scan a person moved in the scene of a registered Place is where the scene puts it (`'hand-placed'`), as sure as the
 *     registration is at that distance (`accuracyAt`, ./georef.ts). In a Place that is not registered the scene mixes frames,
 *     so a hand placement has no reading on Earth.
 *  3. Otherwise what placed it: the georeference (its own `placementUncertaintyM`, the registration's accuracy at its distance),
 *     its phone fix and compass (approximate), the grid (no position), the Place frame of a Place with no location, or a
 *     calibration of another frame (neither has a position on Earth).
 */
export function scanEarthPose(
  world: Pick<WorldProject, 'localFrame' | 'originGeoPose' | 'georeference' | 'editPatches'>,
  scan: Pick<ScanManifest, 'scanId' | 'filename' | 'localToWorld' | 'calibratedLocalToWorld' | 'placementSource' | 'placementUncertaintyM'>,
): ScanEarthPoseResult {
  const patches = world.editPatches ?? []
  const live = liveEarthAnchor(patches, scan)
  const anchor = live?.anchor ?? null
  const framed = sceneEarthFrame(world)
  if (!framed.ok) return { ok: false, reason: framed.reason, message: framed.message, anchor, anchorHeld: null }
  const frame = framed.frame
  const matrix = scan.localToWorld
  if (!isMatrix16(matrix)) return { ok: false, reason: 'bad-placement', message: NO_POSE_MESSAGES['bad-placement'], anchor, anchorHeld: null }

  const origin = originOf(matrix)
  const at = sceneToEarth(frame, origin)
  const headingDeg = placementHeadingDeg(frame, matrix)
  const distanceM = sceneDistanceM(origin)
  const registered = frame.georeference !== null
  const pose = (source: ScanEarthPoseSource, accuracyM: number | null, headingAccuracyDeg: number | null, height = at.height): ScanEarthPose => ({
    lat: at.lat,
    lng: at.lng,
    height,
    headingDeg,
    accuracyM,
    headingAccuracyDeg,
    source,
    registered,
    distanceM,
  })
  const georef = frame.georeference

  if (anchor) {
    const held = anchorHeldBy(frame, matrix, anchor)
    if (held) {
      const height = anchor.height && anchorHeightProblem(frame, anchor.height) === null ? anchor.height : at.height
      return { ok: true, pose: pose('earth-anchor', anchor.accuracyM, anchor.headingAccuracyDeg, height), anchor, anchorHeld: true }
    }
    if (georef) return { ok: true, pose: pose('hand-placed', accuracyAt(georef, distanceM), georef.bearingAccuracyDeg), anchor, anchorHeld: false }
    return { ok: false, reason: 'not-registered', message: NO_POSE_MESSAGES['not-registered'], anchor, anchorHeld: null }
  }
  if (isHandPlaced(patches, scan)) {
    if (georef) return { ok: true, pose: pose('hand-placed', accuracyAt(georef, distanceM), georef.bearingAccuracyDeg), anchor: null, anchorHeld: null }
    return { ok: false, reason: 'not-registered', message: NO_POSE_MESSAGES['not-registered'], anchor: null, anchorHeld: null }
  }
  const stated = typeof scan.placementUncertaintyM === 'number' && Number.isFinite(scan.placementUncertaintyM) ? scan.placementUncertaintyM : null
  switch (scan.placementSource) {
    case 'georeference':
      if (georef) return { ok: true, pose: pose('georeference', stated ?? accuracyAt(georef, distanceM), georef.bearingAccuracyDeg), anchor: null, anchorHeld: null }
      break
    case 'gps-compass':
      return { ok: true, pose: pose('gps-compass', stated, null), anchor: null, anchorHeld: null }
    case 'grid':
      return { ok: false, reason: 'on-grid', message: NO_POSE_MESSAGES['on-grid'], anchor: null, anchorHeld: null }
    default:
      break
  }
  const reason = georef && scan.placementSource !== 'place-frame' ? 'other-frame' : 'not-registered'
  return { ok: false, reason, message: NO_POSE_MESSAGES[reason], anchor: null, anchorHeld: null }
}

// ─── GeoPose of a scan ───────────────────────────────────────────────────────

/** The object frame of a scan's exported pose, as text, so the file says what its quaternion turns. */
export const SCAN_GEOPOSE_OBJECT_FRAME =
  'Scan frame: origin at the scan\'s local (0, 0, 0); X = scan +X, Y = scan -Z (forward), Z = scan +Y (up); '
  + 'identity is plain ENU (x east, y north, z up) at the scan\'s own position'

export interface ScanGeoPoseExport {
  /** Valid against the OGC GeoPose 1.0 Basic-Quaternion schema, and its strict variant (see `GeoPoseBasicQuaternion`, ./georef.ts). */
  geopose: GeoPoseBasicQuaternion
  meta: {
    /** Horizontal accuracy of the position, metres (R68), or null when nothing says. */
    horizontalM68: number | null
    /** One standard deviation of the heading, degrees, or null when nothing says. */
    headingDeg1sigma: number | null
    source: ScanEarthPoseSource
    /** `'ellipsoid'`: `h` is the height above the WGS-84 ellipsoid. `'nominal'`: no ellipsoidal height is known, `h` is 0 and means nothing. */
    hSource: 'ellipsoid' | 'nominal'
    /** Whether the Place's georeference registers the scene the pose was read from. */
    registered: boolean
    objectFrame: string
  }
}

/** A unit quaternion from a rotation matrix whose columns are the object's X, Y and Z axes (Shepperd's method), with w >= 0. */
function quaternionOfAxes(x: Vec3, y: Vec3, z: Vec3): { x: number; y: number; z: number; w: number } {
  const m00 = x.x, m10 = x.y, m20 = x.z
  const m01 = y.x, m11 = y.y, m21 = y.z
  const m02 = z.x, m12 = z.y, m22 = z.z
  const trace = m00 + m11 + m22
  let q: { x: number; y: number; z: number; w: number }
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2
    q = { w: s / 4, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s }
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    q = { w: (m21 - m12) / s, x: s / 4, y: (m01 + m10) / s, z: (m02 + m20) / s }
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: s / 4, z: (m12 + m21) / s }
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2
    q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: s / 4 }
  }
  const norm = Math.hypot(q.x, q.y, q.z, q.w)
  const sign = q.w < 0 ? -1 : 1
  return { x: (sign * q.x) / norm || 0, y: (sign * q.y) / norm || 0, z: (sign * q.z) / norm || 0, w: (sign * q.w) / norm || 0 }
}

/**
 * A scan's pose as an OGC GeoPose Basic-Quaternion, with its accuracy and provenance beside it, as the Place's own is
 * (`toGeoPoseBasicQuaternion`, ./georef.ts). The rotation is the whole of the placement's (a tilt included), taken out of the
 * scene's ENU at the origin and turned by the meridian convergence into the ENU of the scan's own position, so its yaw is the
 * pose's true heading: a level scan facing true bearing h is (0, 0, sin(-h/2), cos(-h/2)) up to sign. `h` is the ellipsoidal
 * height when the pose has one and a nominal 0 otherwise, as the Place's is. Null for a placement that is not 16 finite numbers
 * or has a degenerate axis.
 */
export function toScanGeoPose(matrix: readonly number[], pose: ScanEarthPose): ScanGeoPoseExport | null {
  if (!isMatrix16(matrix)) return null
  const axis = (column: number): Vec3 | null => {
    const v = { x: matrix[column * 4]!, y: matrix[column * 4 + 1]!, z: matrix[column * 4 + 2]! }
    const length = Math.hypot(v.x, v.y, v.z)
    return length > NO_HORIZONTAL ? { x: v.x / length, y: v.y / length, z: v.z / length } : null
  }
  const ax = axis(0)
  const ay = axis(1)
  const az = axis(2)
  if (!ax || !ay || !az) return null
  // Scene vectors into the origin's ENU, as (east, north, up).
  const enu = (v: Vec3): Vec3 => {
    const e = enuFromScene(v)
    return { x: e.east, y: e.north, z: e.up }
  }
  // The convergence: how much more the true bearing at the scan is than the bearing in the origin's ENU.
  const grid = Math.hypot(az.x, az.z) > NO_HORIZONTAL ? gridBearingDeg(-az.x, -az.z) : null
  const convergence = pose.headingDeg !== null && grid !== null ? headingDifferenceDeg(grid, pose.headingDeg) * DEG_TO_RAD : 0
  // A bearing that grows by g is a turn of -g about up.
  const c = Math.cos(-convergence)
  const s = Math.sin(-convergence)
  const local = (v: Vec3): Vec3 => ({ x: c * v.x - s * v.y, y: s * v.x + c * v.y, z: v.z })
  const objectX = local(enu(ax))
  const objectY = local(enu({ x: -az.x, y: -az.y, z: -az.z }))
  const objectZ = local(enu(ay))
  const ellipsoidal = pose.height?.datum === 'ellipsoid' ? pose.height.heightM : null
  return {
    geopose: {
      position: { lat: pose.lat, lon: wrapLongitudeDeg(pose.lng), h: ellipsoidal ?? 0 },
      quaternion: quaternionOfAxes(objectX, objectY, objectZ),
    },
    meta: {
      horizontalM68: pose.accuracyM,
      headingDeg1sigma: pose.headingAccuracyDeg,
      source: pose.source,
      hSource: ellipsoidal === null ? 'nominal' : 'ellipsoid',
      registered: pose.registered,
      objectFrame: SCAN_GEOPOSE_OBJECT_FRAME,
    },
  }
}

/**
 * A scan's pose on Earth with its OGC GeoPose, read from one world row, or why there is none (G28): the one call for a reader
 * that sends a scan's pose on, so the pose a person corrected on the map is the one that goes. GET /scan-locations reads it
 * (server/world/scan_locations.ts), and the push to Memory is to read it too, in place of the phone's capture fix (tag-crud,
 * G23). The heading is the TRUE bearing of the scan's forward axis (`northReference` says so), never the phone's magnetic
 * compass.
 */
export type ScanGeoPoseOfResult =
  | { ok: true; pose: ScanEarthPose; geopose: ScanGeoPoseExport; northReference: 'true' }
  | { ok: false; reason: ScanEarthPoseProblem; message: string }

export function scanGeoPoseOf(
  world: Parameters<typeof scanEarthPose>[0],
  scan: Parameters<typeof scanEarthPose>[1],
): ScanGeoPoseOfResult {
  const read = scanEarthPose(world, scan)
  if (!read.ok) return { ok: false, reason: read.reason, message: read.message }
  const geopose = toScanGeoPose(scan.localToWorld, read.pose)
  if (!geopose) return { ok: false, reason: 'bad-placement', message: NO_POSE_MESSAGES['bad-placement'] }
  return { ok: true, pose: read.pose, geopose, northReference: 'true' }
}

// ─── The footprint on the map ────────────────────────────────────────────────

/** A point of a scan's plan, in its own frame: x, and z (the plan's v is -z, `planPointOf` in src/viewer/schematic-map.ts). */
export interface LocalPlanPoint {
  x: number
  z: number
}

/** A closed outline (`'ring'`) or a wall (`'line'`) of a scan's footprint, in its own frame. */
export interface FootprintShape {
  kind: 'ring' | 'line'
  points: LocalPlanPoint[]
}

/** The rectangle of a scan's bounds, in its own frame. Null for bounds that are not finite or have no area. */
export function boundsFootprint(bounds: { min: Vec3; max: Vec3 } | null | undefined): FootprintShape | null {
  if (!bounds) return null
  const { min, max } = bounds
  if (![min.x, min.z, max.x, max.z].every(Number.isFinite) || !(max.x > min.x) || !(max.z > min.z)) return null
  return {
    kind: 'ring',
    points: [
      { x: min.x, z: min.z },
      { x: max.x, z: min.z },
      { x: max.x, z: max.z },
      { x: min.x, z: max.z },
    ],
  }
}

/**
 * The outlines of a scan's floor plan (`readFloorPlanFile`, src/viewer/schematic-map.ts: plan u is x, plan v is -z), in its own
 * frame: each room a ring and each wall a line.
 */
export function planFootprint(plan: {
  walls: ReadonlyArray<readonly [{ u: number; v: number }, { u: number; v: number }]>
  rooms: ReadonlyArray<ReadonlyArray<{ u: number; v: number }>>
}): FootprintShape[] {
  const at = (p: { u: number; v: number }): LocalPlanPoint => ({ x: p.u, z: -p.v })
  const shapes: FootprintShape[] = []
  for (const room of plan.rooms) if (room.length >= 3) shapes.push({ kind: 'ring', points: room.map(at) })
  for (const [a, b] of plan.walls) shapes.push({ kind: 'line', points: [at(a), at(b)] })
  return shapes
}

/** The middle of a footprint's points, in the scan's frame: what the map editor turns a scan about. The origin for none. */
export function footprintCentre(shapes: readonly FootprintShape[]): LocalPlanPoint {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const shape of shapes) {
    for (const p of shape.points) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
    }
  }
  return Number.isFinite(minX) ? { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 } : { x: 0, z: 0 }
}

/** A scan-frame plan point at height `y`, through a placement, on Earth. */
export function localPointToEarth(frame: SceneEarthFrame, matrix: readonly number[], p: LocalPlanPoint, y = 0): EarthPoint {
  const m = matrix
  const scene = {
    x: m[0]! * p.x + m[4]! * y + m[8]! * p.z + m[12]!,
    y: m[1]! * p.x + m[5]! * y + m[9]! * p.z + m[13]!,
    z: m[2]! * p.x + m[6]! * y + m[10]! * p.z + m[14]!,
  }
  return sceneToEarth(frame, scene)
}

/** A footprint on Earth through a placement: each shape's points as latitude and longitude, at the scan's floor height `y`. */
export function footprintOnEarth(
  frame: SceneEarthFrame,
  matrix: readonly number[],
  shapes: readonly FootprintShape[],
  y = 0,
): Array<{ kind: FootprintShape['kind']; points: Array<{ lat: number; lng: number }> }> {
  return shapes.map((shape) => ({
    kind: shape.kind,
    points: shape.points.map((p) => {
      const at = localPointToEarth(frame, matrix, p, y)
      return { lat: at.lat, lng: at.lng }
    }),
  }))
}

// ─── Moving and turning on the map ───────────────────────────────────────────

/** A position moved by `east` and `north` metres on the ground: the true-scale step of a drag. */
export function offsetOnGround(point: { lat: number; lng: number }, east: number, north: number): { lat: number; lng: number } {
  const g = enuToGeodetic({ lat: point.lat, lng: point.lng, altitudeM: 0 }, { east, north, up: 0 })
  return { lat: g.lat, lng: wrapLongitudeDeg(g.lng) }
}

/** The ground offset from one position to another, east and north metres, in the local frame of the first. */
export function groundOffsetM(from: { lat: number; lng: number }, to: { lat: number; lng: number }): { east: number; north: number } {
  const enu = geodeticToEnu({ lat: from.lat, lng: from.lng, altitudeM: 0 }, { lat: to.lat, lng: to.lng, altitudeM: 0 })
  return { east: enu.east, north: enu.north }
}

/** The TRUE bearing from one position to another, degrees clockwise from true north at the first; null for the same position. */
export function bearingBetweenDeg(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number | null {
  const { east, north } = groundOffsetM(from, to)
  if (!(Math.hypot(east, north) > 1e-6)) return null
  return normaliseBearingDeg(Math.atan2(east, north) * RAD_TO_DEG)
}

/**
 * Where a scan's origin goes, and its heading, when the scan is turned by `turnDeg` (clockwise seen from above) about the
 * position `pivot`: the origin swings round the pivot on the ground, and the heading grows by the turn.
 */
export function turnAbout(
  origin: { lat: number; lng: number; headingDeg: number },
  pivot: { lat: number; lng: number },
  turnDeg: number,
): { lat: number; lng: number; headingDeg: number } {
  const { east, north } = groundOffsetM(pivot, origin)
  const t = turnDeg * DEG_TO_RAD
  const c = Math.cos(t)
  const s = Math.sin(t)
  const moved = offsetOnGround(pivot, east * c + north * s, north * c - east * s)
  return { ...moved, headingDeg: normaliseBearingDeg(origin.headingDeg + turnDeg) }
}

// ─── Magnetic ────────────────────────────────────────────────────────────────

export type MagneticHeading =
  | { ok: true; magneticDeg: number; declinationDeg: number; status: 'ok' | 'caution' }
  | { ok: false; status: Exclude<DeclinationStatus, 'ok' | 'caution'> | 'no-place' }

/**
 * A true heading as a compass would read it there: `true - declination` (WMM2025, `declinationDeg`, ./declination.ts, east
 * positive), folded into [0, 360). The magnetic figure is only ever shown beside the true one: the heading saved is true.
 * No figure where the model gives none (near a magnetic pole, or outside the model's years) or for a place that is not one.
 */
export function magneticHeading(trueHeadingDeg: number, at: { lat: number; lng: number }, date: Date): MagneticHeading {
  if (!Number.isFinite(trueHeadingDeg) || !finiteNumber(at.lat) || !finiteNumber(at.lng) || Math.abs(at.lat) > 90 || !Number.isFinite(date.getTime())) {
    return { ok: false, status: 'no-place' }
  }
  const declination = declinationDeg(at.lat, at.lng, 0, date)
  if (declination.declinationDeg === null) return { ok: false, status: declination.status as Exclude<DeclinationStatus, 'ok' | 'caution'> }
  return {
    ok: true,
    magneticDeg: normaliseBearingDeg(trueHeadingDeg - declination.declinationDeg),
    declinationDeg: declination.declinationDeg,
    status: declination.status as 'ok' | 'caution',
  }
}
