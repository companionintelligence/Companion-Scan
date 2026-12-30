/**
 * GET /scan-locations: where each stored scan is on Earth, for the phone's history map (src/main.ts, initDrawerGeoMap) (G28).
 *
 * Each scan is read from its world rows, so a location or a heading corrected on the map reaches the phone: the pose of its
 * placement (`scanGeoPoseOf`, src/world/scan-geo.ts), whose heading is the TRUE bearing of the scan's forward axis, labelled
 * `bearingReference: 'true'`, with its OGC GeoPose beside it, and the scan's folded name (TAM-9, ./scan_details.ts; the world
 * read folds it). Which row, when several worlds list the scan:
 *
 *  1. a row a person put on the map (`placedBy: 'earth-anchor'`): the latest word on where it is;
 *  2. otherwise the row of the scan's own Place world (the world whose Place the sidecar names);
 *  3. otherwise the first world, by slug, that gives a pose.
 *
 * A scan no world places on Earth (no row, a row on the grid, a Place that is not on the map, a calibration of another frame, an
 * older mirrored world) is shown where its phone was when it was exported, as it always was: the sidecar's `geoLat`, `geoLng`
 * and `geoBearing` (`source: 'capture'`). That bearing is the phone's compass, from the north the sidecar's `geoBearingReference`
 * names, which is magnetic for every sidecar written before the field (G31): the two norths are labelled, never mixed.
 *
 * Who sees what is as before: the route is behind the session guard (server/main.ts, SESSION_GUARDED_PATHS), and the scans it
 * looks at are the ones it always looked at, every stored scan that is not a derived file or being deleted. A world row gives
 * such a scan its place and its name (so a scan with no phone fix that a person put on the map is drawn now); it never brings in
 * a scan from elsewhere: a row whose file is not stored, or is being deleted, is not listed. The rows are the ones
 * GET /worlds/:slug serves, which a world's viewer may read.
 *
 * A read and nothing else: the worlds are read as they are stored and never written (server/main.ts, `worldsForScanLocations`),
 * so each phone that opens its history map leaves every world as it was. What the listing reads that a GET /worlds/:slug would
 * bring up to date is worked out in memory on the copy read: the rows placed again under the Place's georeference, and the names
 * folded.
 *
 * Node-API-free (ADR 0004): server/main.ts hands in the scan listing, the sidecar reader and the world reader.
 */
import type { Hono } from 'hono'
import type { NorthReference } from '../../src/world/declination.ts'
import { scanGeoPoseOf, type ScanEarthPoseSource, type ScanGeoPoseExport } from '../../src/world/scan-geo.ts'
import { aboutScanName, shownScanName } from '../../src/world/scan-name.ts'
import type { PlaceArea, Project, ScanManifest, WorldProject } from '../../src/world/types.ts'

/** One scan on the map. The first fields are the ones the route always answered; `bearing` now says its north. */
export interface ScanLocation {
  filename: string
  lat: number
  lng: number
  /** Degrees clockwise from the north `bearingReference` names, or null when there is no heading. */
  bearing: number | null
  /** `'true'` for a heading read from a world row, the sidecar's for a capture fix (magnetic unless it says otherwise), null with no bearing. */
  bearingReference: NorthReference | null
  /** `'world'`: read from the scan's placement in a world, as edited there. `'capture'`: the phone's fix when it exported. */
  source: 'world' | 'capture'
  /** The world the pose was read from (its share slug), or null for a capture fix. */
  world: string | null
  /** What placed the scan in that world (`ScanEarthPoseSource`), or null for a capture fix. */
  placedBy: ScanEarthPoseSource | null
  /** Horizontal accuracy, metres: the pose's (R68), or the phone fix's. Null when nothing says. */
  accuracyM: number | null
  /** The scan's OGC GeoPose (Basic-Quaternion) with its accuracy and provenance, for a pose from a world; null for a capture fix. */
  geopose: ScanGeoPoseExport | null
  address: string | null
  capturedAt: string | null
  pointCount: number | null
  detectionCount: number | null
  /**
   * The scan's name: the one its world row's scan goes by (shownScanName: its own, folded from the names people gave it,
   * else its room's, else what it is stored under), else the sidecar's.
   */
  scanName: string | null
}

/** A stored scan as the route lists it: its file name and its sidecar (empty when it has none). */
export interface StoredScanSidecar {
  filename: string
  meta: Record<string, unknown>
}

const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const asString = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)

/**
 * The north a sidecar's `geoBearing` counts from (G31): `'true'` only when the sidecar says so (Core Location in the iOS
 * shell), `'magnetic'` for any other bearing, which every sidecar written before the field is, and null without a bearing.
 * The push to Memory labels the capture heading it sends with this (G23).
 */
export function captureBearingReference(meta: Record<string, unknown>): NorthReference | null {
  if (asNumber(meta['geoBearing']) === null) return null
  return meta['geoBearingReference'] === 'true' ? 'true' : 'magnetic'
}

interface Row {
  world: WorldProject
  scan: ScanManifest
}

/** Every world row that lists a scan, by file name, in the order the worlds came. */
function rowsByFilename(worlds: readonly WorldProject[]): Map<string, Row[]> {
  const rows = new Map<string, Row[]>()
  for (const world of worlds) {
    for (const scan of world.scans ?? []) {
      if (!scan || typeof scan.filename !== 'string') continue
      const list = rows.get(scan.filename) ?? []
      list.push({ world, scan })
      rows.set(scan.filename, list)
    }
  }
  return rows
}

/** The areas of a Place, by its id: what names the room a scan is filed in. */
export type PlaceAreasOf = (projectId: string) => readonly PlaceArea[] | null | undefined

/**
 * The name a world row gives its scan on the map: the name it goes by (shownScanName), so a scan sent into a room with no
 * name of its own is called by the room, not by its session id. Null when the row has no name and puts the scan in no room.
 */
function rowName(row: Row, areasOf: PlaceAreasOf): string | null {
  const about = aboutScanName(row.scan, row.world.editPatches, row.world.projectId ? areasOf(row.world.projectId) : null)
  return asString(row.scan.name) || about.room ? shownScanName(row.scan, about) : null
}

/** Whether a world is the scan's own Place world: the world of the Place its sidecar files it under. */
function isOwnPlace(world: WorldProject, meta: Record<string, unknown>): boolean {
  const projectId = asString(meta['projectId'])
  return projectId !== null && world.projectId === projectId
}

/** A point the map can draw: two finite numbers, and not 0, 0 (a phone with no fix wrote that once, and the route never listed it). */
function drawable(lat: number | null, lng: number | null): lat is number {
  return lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)
}

/**
 * The map's entries for the stored scans, newest first (by `capturedAt`, as the route always sorted). Pure: the route hands in the
 * listing, the worlds as they are read and the Places' areas.
 */
export function scanLocations(scans: readonly StoredScanSidecar[], worlds: readonly WorldProject[], areasOf: PlaceAreasOf = () => null): ScanLocation[] {
  const rows = rowsByFilename(worlds)
  const locations: ScanLocation[] = []
  for (const { filename, meta } of scans) {
    const listed = rows.get(filename) ?? []
    // The own Place world's row first, then the others in the order given: the name and the pose are read in this order.
    const ordered = [...listed.filter((row) => isOwnPlace(row.world, meta)), ...listed.filter((row) => !isOwnPlace(row.world, meta))]
    let best: { row: Row; read: Extract<ReturnType<typeof scanGeoPoseOf>, { ok: true }> } | null = null
    for (const row of ordered) {
      const read = scanGeoPoseOf(row.world, row.scan)
      if (!read.ok || !drawable(read.pose.lat, read.pose.lng)) continue
      if (!best) best = { row, read }
      if (read.pose.source === 'earth-anchor') {
        best = { row, read }
        break
      }
    }
    const shared = {
      filename,
      address: asString(meta['geoAddress']),
      capturedAt: asString(meta['capturedAt']),
      pointCount: asNumber(meta['pointCount']),
      detectionCount: asNumber(meta['detectionCount']),
    }
    if (best) {
      const { pose, geopose } = best.read
      locations.push({
        ...shared,
        lat: pose.lat,
        lng: pose.lng,
        bearing: pose.headingDeg,
        bearingReference: pose.headingDeg === null ? null : 'true',
        source: 'world',
        world: best.row.world.shareSlug ?? null,
        placedBy: pose.source,
        accuracyM: pose.accuracyM,
        geopose,
        scanName: rowName(best.row, areasOf) ?? asString(meta['scanName']),
      })
      continue
    }
    const lat = asNumber(meta['geoLat'])
    const lng = asNumber(meta['geoLng'])
    if (!drawable(lat, lng)) continue
    const bearing = asNumber(meta['geoBearing'])
    locations.push({
      ...shared,
      lat,
      lng: lng!,
      bearing,
      bearingReference: captureBearingReference(meta),
      source: 'capture',
      world: null,
      placedBy: null,
      accuracyM: asNumber(meta['geoAccuracy']),
      geopose: null,
      scanName: (ordered[0] ? rowName(ordered[0], areasOf) : null) ?? asString(meta['scanName']),
    })
  }
  locations.sort((a, b) => (b.capturedAt ?? '').localeCompare(a.capturedAt ?? ''))
  return locations
}

export interface ScanLocationsRouteDeps {
  /** The stored scans' file names, as the route always listed them: every `.glb` that is not a derived file or being deleted. */
  scanFiles: () => Promise<string[]>
  /** A scan's sidecar, or null when it has none or it is not a JSON object. */
  readSidecar: (filename: string) => Promise<Record<string, unknown> | null>
  /**
   * Every world, as stored, read and never written, with its rows placed again under the Place's georeference and its names folded
   * in memory, as a GET /worlds/:slug would have them.
   */
  worlds: () => Promise<WorldProject[]>
  /** The Places, for the rooms their scans are filed in. Left out, or unreadable, no scan is called by its room. */
  places?: () => Promise<ReadonlyArray<Pick<Project, 'projectId' | 'areas'>>>
}

/** GET /scan-locations. A failure answers an empty list, as the route always did, and worlds that cannot be read leave the capture fixes. */
export function registerScanLocationsRoute(app: Hono, deps: ScanLocationsRouteDeps): void {
  app.get('/scan-locations', async (c) => {
    try {
      const scans: StoredScanSidecar[] = []
      for (const filename of await deps.scanFiles()) scans.push({ filename, meta: (await deps.readSidecar(filename)) ?? {} })
      let worlds: WorldProject[] = []
      try {
        worlds = await deps.worlds()
      } catch (err) {
        console.warn('[scan-locations] the worlds could not be read; the capture fixes are shown:', err)
      }
      let places: ReadonlyArray<Pick<Project, 'projectId' | 'areas'>> = []
      try {
        places = await deps.places?.() ?? []
      } catch (err) {
        console.warn('[scan-locations] the Places could not be read; no scan is named by its room:', err)
      }
      const areas = new Map(places.map((place) => [place.projectId, place.areas]))
      return c.json(scanLocations(scans, worlds, (projectId) => areas.get(projectId)))
    } catch (err) {
      console.error('[scan-locations error]', err)
      return c.json([], 200)
    }
  })
}
