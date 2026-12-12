/**
 * What a world keeps of a scan it no longer holds, on the real server (dropWhatGoneScansSaw in server/main.ts, the rule in
 * pruneThingsToScans, server/thing_match.ts). A lamp three walks saw, the newest of them deleted: the Thing was still last seen
 * in the deleted walk, at the place only that walk saw it, under the name that walk's vision model gave it, and running the
 * thing correspondence job again read the deleted walk's sightings back in and wrote them out. The pure rule is
 * thing_prune.test.ts's; this file is every way a scan leaves a world, and the readers of the Things after it.
 *
 *  1. Deleting a scan, then running the job again, then the inventory.
 *  2. A scan whose files went from disk, and a world file an earlier build left sightings of a scan it has no row of in.
 *  3. Deleting every scan: what a person made stays.
 */
import { assert, assertEquals } from './assert.ts'
import { enuToGeodetic } from '../../../src/world/enu.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { type RunningServer, readWorld, startServer, writeScan } from './georef_server_support.ts'
import { PROJECT_TRANSFORM, sidecarOf } from './world_placement_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const T0 = Date.parse('2026-11-01T10:00:00.000Z')
const at = (minutes: number) => T0 + minutes * 60_000
const WORLD = '/projects/proj-1/world'

const PLACE = {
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

const TWO_POINT = {
  method: 'two-point-ground',
  sessionToProject: PROJECT_TRANSFORM,
  separationM: 2.4,
  residualM: 0.02,
  toleranceM: 0.15,
  anchorBearingDeg: 81.5,
  calibratedAt: '2026-11-01T10:00:00.000Z',
  status: 'verified',
}

const DELETED_NAME = 'brass lamp seen only in the deleted walk'

interface Walk {
  name: string
  capturedAt: string
  /** Where the lamp stands in this walk's own frame, metres along x. */
  x: number
  facts?: Record<string, unknown>
  description?: string
}

const WALKS: Walk[] = [
  { name: 'walk-1', capturedAt: '2026-11-10T10:00:00.000Z', x: 3.0, facts: { colors: ['black'] } },
  { name: 'walk-2', capturedAt: '2026-11-20T10:00:00.000Z', x: 3.6, facts: { name: DELETED_NAME, colors: ['gold'], materials: ['brass'] }, description: 'a brass lamp, scratched' },
  { name: 'walk-3', capturedAt: '2026-11-15T10:00:00.000Z', x: 3.0, facts: { materials: ['metal'] } },
]

/** A walk's sidecar: in the Place's frame, with a lamp (and a sofa only walk-2 saw). */
function sidecar(walk: Walk): Record<string, unknown> {
  const where = enuToGeodetic({ lat: 51.5007, lng: -0.1246, altitudeM: 0 }, { east: 5, north: 5, up: 0 })
  const detections: Array<Record<string, unknown>> = [{
    label: 'lamp', confidence: 0.9, worldPos: { x: walk.x, y: 0.9, z: 2 },
    ...(walk.facts ? { facts: walk.facts } : {}),
    ...(walk.description ? { description: walk.description } : {}),
  }]
  if (walk.name === 'walk-2') detections.push({ label: 'sofa', confidence: 0.9, worldPos: { x: -4, y: 0.4, z: 6 } })
  return {
    ...sidecarOf(walk.name, { lat: where.lat, lng: where.lng, accuracy: 6, altitudeM: 12.5, bearing: 321, fixedAt: new Date(T0 + 8000).toISOString() }, TWO_POINT),
    projectId: 'proj-1',
    capturedAt: walk.capturedAt,
    detections,
    detectionCount: detections.length,
  }
}

async function startHouse(walks: readonly Walk[] = WALKS): Promise<RunningServer> {
  return startServer({}, {
    seed: [PLACE],
    scans: async (dir) => {
      for (const [i, walk] of walks.entries()) await writeScan(dir, walk.name, sidecar(walk), at(i + 1))
    },
  })
}

async function ownerToken(server: RunningServer, world: WorldProject): Promise<{ token: string }> {
  const file = await server.worldFile(world.shareSlug)
  return { token: file.members.find((member) => member.role === 'owner')!.token }
}

/** Runs the job and waits for it to end. */
async function understand(server: RunningServer): Promise<WorldProject> {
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

const scanIdOf = (world: WorldProject, name: string): string => {
  const scan = world.scans.find((candidate) => candidate.name === name)
  assert(scan, `no scan named ${name}: ${world.scans.map((s) => s.name).join(', ')}`)
  return scan.scanId
}

test('a scan deleted, the lamp it saw last is last seen in the scans that are left, under what they called it, and understanding again does not bring the deleted scan back', async () => {
  const server = await startHouse()
  try {
    let world = await understand(server)
    const [one, two, three] = ['walk-1', 'walk-2', 'walk-3'].map((name) => scanIdOf(world, name))
    const lamp = world.things.find((thing) => thing.canonicalLabel === 'lamp')!
    assertEquals(world.things.length, 2, 'a lamp and the sofa')
    assertEquals(world.thingObservations.length, 4)
    // The state the audit found it in: the newest walk, which is the one that is going, is what the lamp was last seen in and called.
    assertEquals(lamp.facts?.name, DELETED_NAME)
    assertEquals(lamp.description, 'a brass lamp, scratched')

    const deleted = await server.send('DELETE', '/scans/walk-2.glb')
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)

    const check = (after: WorldProject, when: string): void => {
      assertEquals(after.things.map((thing) => thing.canonicalLabel), ['lamp'], `${when}: the sofa only the deleted scan saw is gone`)
      const kept = after.things[0]!
      assertEquals(after.thingObservations.map((o) => o.scanId).sort(), [one, three].sort(), `${when}: the sightings of the scans that are left`)
      assertEquals(kept.facts, { colors: ['black'], materials: ['metal'] }, `${when}: the facts are the scans that are left's`)
      assertEquals('description' in kept, false, `${when}: the deleted scan's description is not the lamp's`)
      assertEquals([kept.firstSeenScanId, kept.lastSeenScanId], [one, three], `${when}: first and last seen`)
      assertEquals(kept.observationIds.length, 2, `${when}: its sightings`)
      assert(!JSON.stringify([after.things, after.thingObservations]).includes(two), `${when}: no Thing or sighting names the deleted scan`)
      assert(!JSON.stringify([after.things, after.thingObservations]).includes(DELETED_NAME), `${when}: nor says what it said`)
    }
    check(await server.worldFile(world.shareSlug), 'the file after the delete')

    world = await understand(server)
    check(await server.worldFile(world.shareSlug), 'the file after understanding again')

    const inventory = await server.send('GET', `/worlds/${world.shareSlug}/inventory`, undefined, await ownerToken(server, world))
    assertEquals(inventory.status, 200, inventory.text)
    const rows = (inventory.json as { rows: Array<{ label: string; scanIds: string[]; scanId: string; description: string | null; facts: Record<string, unknown> | null; sightings: number }> }).rows
    assertEquals(rows.length, 1)
    assertEquals(rows[0]!.scanIds.sort(), [one, three].sort())
    assertEquals(rows[0]!.description, null)
    assertEquals(rows[0]!.facts, { colors: ['black'], materials: ['metal'] })
    assertEquals(rows[0]!.sightings, 2)
  } finally {
    await server.stop()
  }
})

test('a scan whose files went from disk, and a world file that still holds what a scan it has no row of saw, are made right on the next read', async () => {
  const server = await startHouse([...WALKS, { name: 'walk-4', capturedAt: '2026-11-25T10:00:00.000Z', x: 3.0, facts: { colors: ['brown'] } }])
  try {
    let world = await understand(server)
    assertEquals(world.thingObservations.length, 5)
    const [, , three, four] = ['walk-1', 'walk-2', 'walk-3', 'walk-4'].map((name) => scanIdOf(world, name))

    // Out of band: the files go, as a storage reset or a person with a file manager does it; no delete route runs. A row is
    // pruned only while the directory holds at least as many scans as the world lists (server/world/world_prune.ts), so a new
    // walk arrives as walk-4 leaves.
    await fs.rm(`${server.scansDir}/walk-4.glb`)
    await fs.rm(`${server.scansDir}/walk-4.json`)
    await writeScan(server.scansDir, 'walk-5', sidecar({ name: 'walk-5', capturedAt: '2026-11-26T10:00:00.000Z', x: 3.0 }), at(9))
    world = await readWorld(server, WORLD)
    assertEquals(world.scans.map((scan) => scan.name).sort(), ['walk-1', 'walk-2', 'walk-3', 'walk-5'], 'the row went')
    let file = await server.worldFile(world.shareSlug)
    assert(!file.thingObservations.some((o) => o.scanId === four), 'and so did its sightings')
    assert(!JSON.stringify(file.things).includes(four), 'and the Things name it no more')
    assertEquals(file.things.find((t) => t.canonicalLabel === 'lamp')!.lastSeenScanId, scanIdOf(world, 'walk-2'), 'the lamp was last seen in the newest scan that is left')

    // What an earlier build left: a Thing only a scan with no row saw, a Thing's patch, and a sighting of the lamp.
    const stale = JSON.parse(JSON.stringify(file)) as WorldProject
    const lamp = stale.things.find((t) => t.canonicalLabel === 'lamp')!
    stale.things.push({ ...lamp, thingId: 'thing-ghost', canonicalLabel: 'bookcase', observationIds: ['obs-ghost'], facts: { name: 'a bookcase in a room that was deleted' } })
    stale.thingObservations.push({
      observationId: 'obs-ghost', thingId: 'thing-ghost', scanId: 'scan-deleted-long-ago', sessionId: null, targetId: 'scan-deleted-long-ago:bookcase_001:lod',
      label: 'bookcase', canonicalLabel: 'bookcase', confidence: 0.9, worldPos: lamp.position, observedAt: '2026-10-01T10:00:00.000Z', origin: 'matcher',
    })
    stale.editPatches.push({ patchId: 'ghost-relabel', worldId: stale.worldId, targetId: 'thing-ghost', scope: 'thing', createdAt: '2026-10-01T10:00:00.000Z', label: 'Gran\'s bookcase' })
    await fs.writeFile(`${server.worldsDir}/${world.shareSlug}.json`, JSON.stringify(stale))

    await readWorld(server, WORLD)
    file = await server.worldFile(world.shareSlug)
    assertEquals(file.things.map((t) => t.canonicalLabel).sort(), ['lamp', 'sofa'])
    assert(!file.thingObservations.some((o) => o.scanId === 'scan-deleted-long-ago'), 'the sighting of a scan this world has no row of is gone')
    assert(!file.editPatches.some((p) => p.patchId === 'ghost-relabel'), 'and so is the patch of the Thing that went with it')
    assert(!JSON.stringify(file.things).includes('a bookcase in a room that was deleted'))
    assertEquals(file.thingObservations.some((o) => o.scanId === three), true, 'a scan the world holds keeps its sightings')

    // Reading it again changes nothing.
    const settled = JSON.stringify(await server.worldFile(world.shareSlug))
    await readWorld(server, WORLD)
    assertEquals(JSON.stringify(await server.worldFile(world.shareSlug)), settled)
  } finally {
    await server.stop()
  }
})

test('deleting every scan takes every Thing a scan saw, and not one a person made', async () => {
  const server = await startHouse()
  try {
    const world = await understand(server)
    assertEquals(world.things.length, 2)
    const file = JSON.parse(JSON.stringify(await server.worldFile(world.shareSlug))) as WorldProject
    file.things.push({
      thingId: 'thing-umbrella-stand', worldId: file.worldId, canonicalLabel: 'umbrella stand', representativeTargetId: 'placed', position: { x: 1, y: 0, z: 1 },
      firstSeenScanId: '', lastSeenScanId: '', observationIds: [], createdAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-21T10:00:00.000Z', origin: 'user',
    })
    await fs.writeFile(`${server.worldsDir}/${world.shareSlug}.json`, JSON.stringify(file))

    const deleted = await server.send('DELETE', '/scans?confirm=delete-all')
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)
    const after = await server.worldFile(world.shareSlug)
    assertEquals(after.scans, [])
    assertEquals(after.thingObservations, [])
    assertEquals(after.things.map((t) => t.thingId), ['thing-umbrella-stand'])
  } finally {
    await server.stop()
  }
})
