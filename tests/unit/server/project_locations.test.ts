/**
 * `GET /project-locations` reads the Place's georeference first (G7): `projectLocation` (server/world/project_locations.ts). The
 * route used to draw a registered Place at the creating phone's pin; the fields it answered before keep their meaning.
 */
import { assertEquals } from './assert.ts'
import { test } from 'node:test'
import { projectLocation, type LocatedScan } from '../../../server/world/project_locations.ts'
import type { GeoPose, Project, ProjectGeoreference } from '../../../src/world/types.ts'

const NO_FIX: GeoPose = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const fix = (lat: number, lng: number, accuracyM: number | null = 8): GeoPose => ({ lat, lng, altitudeM: null, bearing: 120, accuracyM })

const GEOREFERENCE = {
  origin: { lat: 51.5007, lng: -0.1246, altitudeM: null, accuracyM: 3.5 },
  heightDatum: 'unknown',
  bearingDeg: 30,
  bearingAccuracyDeg: 1,
  convention: 2,
  datum: 'WGS84',
  source: 'map-click',
  registeredAt: '2026-12-01T10:00:00.000Z',
  confirmedAt: '2026-12-01T10:00:00.000Z',
  anchorRef: null,
} as ProjectGeoreference

function place(over: Partial<Project> = {}): Project {
  return { projectId: 'proj-1', name: 'Kitchen', createdAt: 0, updatedAt: 0, ...over } as Project
}

const SCANS: LocatedScan[] = [
  { geoPose: NO_FIX, capturedAt: '2026-12-03T10:00:00.000Z' },
  { geoPose: fix(51.6, -0.2), capturedAt: '2026-12-02T10:00:00.000Z' },
]

test('a registered Place is drawn at its georeference, with its heading, its accuracy and whether a person confirmed it', () => {
  const marker = projectLocation(place({ geoPose: fix(40, -3), georeference: GEOREFERENCE, georefVersion: 4, address: '1 Main St' }), SCANS)
  assertEquals(marker.lat, 51.5007)
  assertEquals(marker.lng, -0.1246)
  assertEquals(marker.locationSource, 'georeference')
  assertEquals(marker.accuracyM, 3.5)
  assertEquals(marker.bearingDeg, 30)
  assertEquals(marker.bearingAccuracyDeg, 1)
  assertEquals(marker.confirmed, true)
  assertEquals(marker.georefVersion, 4)
  // The fields the route answered before are unchanged in meaning.
  assertEquals(marker.address, '1 Main St')
  assertEquals(marker.scanCount, 2)
  assertEquals(marker.capturedAt, '2026-12-03T10:00:00.000Z')
})

test('without a georeference the Place pin comes first and then the newest located scan, as before, with no heading', () => {
  const pinned = projectLocation(place({ geoPose: fix(40, -3, 12) }), SCANS)
  assertEquals([pinned.lat, pinned.lng, pinned.locationSource, pinned.accuracyM], [40, -3, 'place-pin', 12])
  // A phone's compass reading is not the Place's heading.
  assertEquals(pinned.bearingDeg, null)
  assertEquals(pinned.confirmed, false)
  const inherited = projectLocation(place(), SCANS)
  assertEquals([inherited.lat, inherited.lng, inherited.locationSource], [51.6, -0.2, 'scan-fix'])
  const none = projectLocation(place(), [{ geoPose: NO_FIX, capturedAt: null }])
  assertEquals([none.lat, none.lng, none.locationSource, none.accuracyM, none.capturedAt], [null, null, null, null, null])
})

test('a georeference placement would not use is not drawn: one made for another alignment, or one a hand edit broke', () => {
  const otherFrame = place({
    geoPose: fix(40, -3),
    georeference: { ...GEOREFERENCE, anchorRef: 'frame-old' },
    georefVersion: 2,
    spatialFrame: { frameId: 'frame-new', method: 'two-point-ground' } as Project['spatialFrame'],
  })
  assertEquals(projectLocation(otherFrame, SCANS).locationSource, 'place-pin')
  const broken = place({ geoPose: fix(40, -3), georeference: { origin: 'here' } as unknown as ProjectGeoreference, georefVersion: 1 })
  assertEquals(projectLocation(broken, SCANS).locationSource, 'place-pin')
})
