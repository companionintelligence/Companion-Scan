/**
 * A scan's pose on Earth as the Memory push sends it (G23, ./memory_push.ts): where the scan is now that people placed it,
 * moved in the editor or put on the map, which the capture's own fix in the event's `location` is not.
 *
 * It reads the shapes the geo-map package gives a scan's pose in (its src/world/scan-geo.ts, read as that package had it
 * while this was built; this tree has neither the route nor the reader): the `pose` of the geo-pose route's reply
 * (`GET /worlds/:slug/scans/:scanId/geo-pose`, ScanGeoPoseReply), that pose alone (ScanEarthPose), or the result of
 * `scanGeoPoseOf(world, scan)`, which adds the OGC GeoPose Basic-Quaternion of the scan's frame. A result that says there
 * is no pose (`ok: false`), and a pose with no finite latitude and longitude in range, is none.
 *
 * North: the pose's heading is the TRUE bearing of the scan's forward axis (ScanEarthPose.headingDeg; scanGeoPoseOf says
 * `northReference: 'true'`), and goes as `heading_deg` with `north_reference: 'true'`. A result that names another north
 * sends no heading, so a magnetic bearing is never sent as a true one. The phone's compass at export stays in `location`,
 * labelled with the north the capture's sidecar names: magnetic unless it says true (./memory_push.ts).
 *
 * INTEGRATION (geo-map): server/main.ts gives the push `geoPose: scanGeoPoseOf(placed, scan)` (see _runMemoryPushJob), which
 * this reads as it is; the types here can then be swapped for that package's.
 *
 * Node-API-free.
 */
import type { GeoPoseBasicQuaternion } from '../src/world/georef.ts'

/** A height on Earth and what it is above (the geo-map package's ScanEarthHeight). */
export type EarthHeight =
  | { datum: 'ellipsoid'; heightM: number }
  | { datum: 'orthometric'; heightM: number; geoidModel: string }

/** A scan's pose on Earth, as far as the push reads it (the geo-map package's ScanEarthPose). */
export interface ScanEarthPoseLike {
  lat: number
  lng: number
  height: EarthHeight | null
  /** The bearing of the scan's forward axis, degrees clockwise from TRUE north, or null. */
  headingDeg: number | null
  accuracyM: number | null
  headingAccuracyDeg: number | null
  source: string
  registered: boolean
}

/** What the push may be given: the pose, the geo-pose route's reply, or scanGeoPoseOf's result. */
export type ScanGeoPoseInput =
  | ScanEarthPoseLike
  | { pose: ScanEarthPoseLike | null }
  | { ok: true; pose: ScanEarthPoseLike; geopose?: { geopose: GeoPoseBasicQuaternion }; northReference?: string }
  | { ok: false; reason?: string; message?: string }

/** The event's `geo_pose`. */
export interface MemoryGeoPose {
  lat: number
  lon: number
  height_m: number | null
  /** What `height_m` is above: the WGS-84 ellipsoid, or the geoid `geoid_model` names. Null with no height. */
  height_datum: 'ellipsoid' | 'orthometric' | null
  geoid_model?: string
  /** The bearing of the scan's forward axis, degrees clockwise from true north, in [0, 360); null when not known. */
  heading_deg: number | null
  north_reference: 'true'
  /** Horizontal accuracy of the position, metres (R68), or null. */
  accuracy_m: number | null
  /** One standard deviation of the heading, degrees, or null. */
  heading_accuracy_deg: number | null
  /** How the pose is known: 'earth-anchor' (put on the map), 'georeference', 'gps-compass' or 'hand-placed'. */
  source: string
  /** Whether the Place's georeference registers the scene. False: the position is a phone's fix, and approximate. */
  registered: boolean
  /** The OGC GeoPose 1.0 Basic-Quaternion of the scan's frame, when the caller gave one. */
  geopose?: GeoPoseBasicQuaternion
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const amount = (value: unknown): number | null => (finite(value) && value >= 0 ? value : null)

function geoposeOf(value: unknown): GeoPoseBasicQuaternion | undefined {
  if (!isRecord(value) || !isRecord(value['position']) || !isRecord(value['quaternion'])) return undefined
  const { lat, lon, h } = value['position']
  const { x, y, z, w } = value['quaternion']
  if (!finite(lat) || !finite(lon) || !finite(h) || !finite(x) || !finite(y) || !finite(z) || !finite(w)) return undefined
  return { position: { lat, lon, h }, quaternion: { x, y, z, w } }
}

/** The height a pose gives, with its datum, or null: an orthometric height says which geoid it is above, or is none. */
function heightOf(value: unknown): Pick<MemoryGeoPose, 'height_m' | 'height_datum' | 'geoid_model'> {
  const none = { height_m: null, height_datum: null }
  if (!isRecord(value)) return none
  const { datum, heightM, geoidModel } = value
  if (!finite(heightM)) return none
  if (datum === 'ellipsoid') return { height_m: heightM, height_datum: 'ellipsoid' }
  if (datum === 'orthometric' && typeof geoidModel === 'string' && geoidModel.trim()) {
    return { height_m: heightM, height_datum: 'orthometric', geoid_model: geoidModel }
  }
  return none
}

/** The event's `geo_pose` for what the push was given (see ScanGeoPoseInput), or null when it holds no pose. */
export function memoryGeoPose(input: unknown): MemoryGeoPose | null {
  if (!isRecord(input) || input['ok'] === false) return null
  const pose = 'pose' in input ? input['pose'] : input
  if (!isRecord(pose)) return null
  const { lat, lng, headingDeg } = pose
  if (!finite(lat) || !finite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  // A heading from any north but the true one is not sent as one.
  const trueNorth = input['northReference'] === undefined || input['northReference'] === 'true'
  const heading = trueNorth && finite(headingDeg) ? ((headingDeg % 360) + 360) % 360 : null
  const geopose = isRecord(input['geopose']) ? geoposeOf(input['geopose']['geopose']) : undefined
  return {
    lat,
    lon: lng,
    ...heightOf(pose['height']),
    heading_deg: heading,
    north_reference: 'true',
    accuracy_m: amount(pose['accuracyM']),
    heading_accuracy_deg: heading === null ? null : amount(pose['headingAccuracyDeg']),
    source: typeof pose['source'] === 'string' ? pose['source'] : 'unknown',
    registered: pose['registered'] === true,
    ...(geopose ? { geopose } : {}),
  }
}
