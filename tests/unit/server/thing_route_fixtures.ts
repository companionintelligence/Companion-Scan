/**
 * What the route tests of Things share (scan_things_prune_route.test.ts, thing_position_route.test.ts): a Place with a two-point
 * frame, walks (scans whose sidecar lists what the walk found, in the Place's frame) written to the server's scan folder, the
 * thing correspondence job run to its end, and the owner's token.
 */
import { assert, assertEquals } from './assert.ts'
import { enuToGeodetic } from '../../../src/world/enu.ts'
import type { Vec3, WorldProject } from '../../../src/world/types.ts'
import { type RunningServer, readWorld, startServer, writeScan } from './georef_server_support.ts'
import { PROJECT_TRANSFORM, sidecarOf } from './world_placement_fixtures.ts'

export const T0 = Date.parse('2026-11-01T10:00:00.000Z')
export const at = (minutes: number) => T0 + minutes * 60_000
export const WORLD = '/projects/proj-1/world'

export const PLACE = {
  projectId: 'proj-1',
  name: 'Kitchen',
  placeType: 'room',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_500,
  areas: [{ areaId: 'area-proj-1', name: 'Site', kind: 'site', parentAreaId: null }],
  floors: [{ floorId: 'floor-1', name: 'Ground Floor', level: 0, rooms: [{ roomId: 'room-1', name: 'Room' }] }],
  spatialFrame: {
    version: 1,
    createdAt: '2026-10-31T09:00:00.000Z',
    method: 'two-point-ground',
    landmark: { x: 0, y: 0, z: 0 },
    headingMarker: { x: 0, y: 0, z: 2 },
    separationM: 2,
    toleranceM: 0.15,
    anchorBearingDeg: null,
  },
  spatialFrameRevision: 1,
}

export const TWO_POINT = {
  method: 'two-point-ground',
  sessionToProject: PROJECT_TRANSFORM,
  separationM: 2.4,
  residualM: 0.02,
  toleranceM: 0.15,
  anchorBearingDeg: 81.5,
  calibratedAt: '2026-11-01T10:00:00.000Z',
  status: 'verified',
}

/** One thing a walk found, in the walk's own frame. */
export interface Found {
  label: string
  at: Vec3
  /** The GLB node's name, as a sidecar from 0.2.2 on gives it (the object's id is `<scanId>:<objectId>:lod`). */
  objectId?: string
  /** How the capture found `at` (`depth`, `hit-test`, `fallback` ...). */
  placement?: string
  facts?: Record<string, unknown>
  description?: string
}

export interface Walk {
  name: string
  /** When it was walked: what "newest" means to a Thing. */
  capturedAt: string
  found: Found[]
  /** When its file was written, in minutes after T0 (the world lists scans newest file first). Default: after the walks before it. */
  written?: number
  /** Never calibrated: placed by its GPS fix and compass, so in no frame the Place's Things are in. */
  uncalibrated?: boolean
}

/** A lamp, as `Found`. */
export const lampAt = (x: number, facts?: Record<string, unknown>, description?: string, z = 2): Found => ({
  label: 'lamp', at: { x, y: 0.9, z }, ...(facts ? { facts } : {}), ...(description ? { description } : {}),
})

/** A walk's sidecar: placed in the Place's frame by its two-point calibration, with what it found. */
export function sidecar(walk: Walk): Record<string, unknown> {
  const where = enuToGeodetic({ lat: 51.5007, lng: -0.1246, altitudeM: 0 }, { east: 5, north: 5, up: 0 })
  const detections = walk.found.map((item) => ({
    label: item.label, confidence: 0.9, worldPos: item.at,
    ...(item.objectId ? { objectId: item.objectId } : {}),
    ...(item.placement ? { placement: item.placement } : {}),
    ...(item.facts ? { facts: item.facts } : {}),
    ...(item.description ? { description: item.description } : {}),
  }))
  return {
    ...sidecarOf(walk.name, { lat: where.lat, lng: where.lng, accuracy: 6, altitudeM: 12.5, bearing: 321, fixedAt: new Date(T0 + 8000).toISOString() }, walk.uncalibrated ? null : TWO_POINT),
    projectId: 'proj-1',
    capturedAt: walk.capturedAt,
    detections,
    detectionCount: detections.length,
  }
}

export async function startHouse(walks: readonly Walk[]): Promise<RunningServer> {
  return startServer({}, {
    seed: [PLACE],
    scans: async (dir) => {
      for (const [i, walk] of walks.entries()) await writeScan(dir, walk.name, sidecar(walk), at(walk.written ?? i + 1))
    },
  })
}

export async function ownerToken(server: RunningServer, world: WorldProject): Promise<{ token: string }> {
  const file = await server.worldFile(world.shareSlug)
  return { token: file.members.find((member) => member.role === 'owner')!.token }
}

/** Runs the thing correspondence job and waits for it to end. */
export async function understand(server: RunningServer): Promise<WorldProject> {
  const world = await readWorld(server, WORLD)
  const queued = await server.send('POST', `/worlds/${world.shareSlug}/jobs`, { type: 'thing-correspondence' }, await ownerToken(server, world))
  assertEquals(queued.status, 202, queued.text)
  const jobId = (queued.json as { jobId: string }).jobId
  let status = ''
  for (let i = 0; i < 150 && status !== 'completed' && status !== 'failed'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    status = (await readWorld(server, WORLD)).jobs.find((job) => job.jobId === jobId)?.status ?? ''
  }
  assertEquals(status, 'completed', `the job ended ${status}\n${server.log()}`)
  return readWorld(server, WORLD)
}

export const scanIdOf = (world: WorldProject, name: string): string => {
  const scan = world.scans.find((candidate) => candidate.name === name)
  assert(scan, `no scan named ${name}: ${world.scans.map((s) => s.name).join(', ')}`)
  return scan.scanId
}
