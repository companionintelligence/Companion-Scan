/**
 * One map marker per Place, for `GET /project-locations` (G7 of the 2026-12-04 geo review: the route read the creating phone's pin
 * and the newest scan fix, and never the Place's georeference, so a Place registered on the map to 3.5 m was drawn where a phone
 * once guessed it was).
 *
 * The marker is, in this order:
 *
 *  1. the Place's georeference, when it holds one that placement would use (`placeFactsFor`, ./world_origin.ts: well formed and
 *     made for the frame the Place holds now): its origin, its accuracy, and the TRUE bearing of the Place frame's +Z, with whether
 *     a person confirmed it;
 *  2. the Place's own pin (`Project.geoPose`, the creating phone's fix), as before;
 *  3. the newest scan of the Place that has a fix, as before.
 *
 * `locationSource` says which, so a map can draw a registered Place differently from a guessed one. The fields the route answered
 * before keep their names and meanings; the rest are added.
 *
 * Node-API-free (ADR 0004): server/main.ts hands in the Places and their scans.
 */
import { hasGeoPose } from '../../src/world/geo.ts'
import { isConfirmedGeoreference } from '../../src/world/georef.ts'
import type { GeoPose, Project } from '../../src/world/types.ts'
import { placeFactsFor } from './world_origin.ts'

export type ProjectLocationSource = 'georeference' | 'place-pin' | 'scan-fix'

export interface ProjectLocation {
  projectId: string
  name: string
  address: string | null
  lat: number | null
  lng: number | null
  scanCount: number
  capturedAt: string | null
  /** What `lat` and `lng` are, or null when the Place has no location. */
  locationSource: ProjectLocationSource | null
  /** Horizontal accuracy of the position, metres (R68), when it is known. */
  accuracyM: number | null
  /** TRUE bearing of the Place frame's +Z axis, degrees clockwise from true north: the georeference's, and null without one. */
  bearingDeg: number | null
  /** One standard deviation of `bearingDeg`, degrees. */
  bearingAccuracyDeg: number | null
  /** Whether a person confirmed the georeference. False for every other source. */
  confirmed: boolean
  /** The Place's `georefVersion` when the marker is its georeference, else 0. */
  georefVersion: number
}

/** A scan of the Place as the route lists it: its fix, and when it was captured. Newest first. */
export interface LocatedScan {
  geoPose: GeoPose
  capturedAt: string | null
}

/** The marker of one Place. `scans` are the Place's scans, newest first, as the route has always taken them. */
export function projectLocation(project: Project, scans: readonly LocatedScan[]): ProjectLocation {
  const capturedAt = scans.map((scan) => scan.capturedAt).filter((at): at is string => typeof at === 'string').sort().at(-1) ?? null
  const base = {
    projectId: project.projectId,
    name: project.name,
    scanCount: scans.length,
    capturedAt,
  }
  const facts = placeFactsFor(project)
  const georef = facts.georeference
  if (georef) {
    return {
      ...base,
      address: project.address ?? project.geoPose?.address ?? null,
      lat: georef.origin.lat,
      lng: georef.origin.lng,
      locationSource: 'georeference',
      accuracyM: georef.origin.accuracyM,
      bearingDeg: georef.bearingDeg,
      bearingAccuracyDeg: georef.bearingAccuracyDeg,
      confirmed: isConfirmedGeoreference(georef),
      georefVersion: facts.georefVersion,
    }
  }
  const located = scans.find((scan) => hasGeoPose(scan.geoPose))
  const pin = hasGeoPose(project.geoPose) ? project.geoPose : null
  const geo = pin ?? located?.geoPose ?? null
  const accuracy = typeof geo?.accuracyM === 'number' && Number.isFinite(geo.accuracyM) ? geo.accuracyM : null
  return {
    ...base,
    address: project.address ?? geo?.address ?? null,
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    locationSource: pin ? 'place-pin' : geo ? 'scan-fix' : null,
    accuracyM: geo ? accuracy : null,
    bearingDeg: null,
    bearingAccuracyDeg: null,
    confirmed: false,
    georefVersion: 0,
  }
}
