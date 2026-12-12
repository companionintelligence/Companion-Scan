/**
 * Where a Thing is, on the real server: a Thing stayed at the place its first sighting was, for good. A chair a scan found again
 * 0.4 m on stayed where it was first found, a scan a person aligned by hand left the Things it made where the scan used to be,
 * and the inventory, the export and what an agent is told then said 1 to 2 m from what the scan shows, while the editor's Items
 * list (which follows the latest sighting) said something else. The rule is thing_match.test.ts's; this is the job, the patch route
 * that places a scan, and the inventory route that reads the Thing.
 *
 *  1. The newest walk by when it was walked, not by when its file was written, is where the Thing stands.
 *  2. A walk aligned by hand takes the Thing with it the next time the job runs, and the inventory says where the scan puts it.
 */
import { assert, assertEquals } from './assert.ts'
import { transformPoint } from '../../../src/world/geo.ts'
import type { ScanManifest, Vec3, WorldProject } from '../../../src/world/types.ts'
import { readWorld } from './georef_server_support.ts'
import { type Walk, ownerToken, scanIdOf, startHouse, understand, WORLD } from './thing_route_fixtures.ts'
import { test } from 'node:test'

const CHAIR_LOCAL = { y: 0.5, z: 2 }

const WALKS: Walk[] = [
  // The older walk, and the newer file.
  { name: 'walk-old', capturedAt: '2026-11-10T10:00:00.000Z', written: 2, found: [{ label: 'chair', at: { x: 3.0, ...CHAIR_LOCAL } }] },
  // The newer walk, in the older file: the world lists scans newest file first, so it comes second.
  { name: 'walk-new', capturedAt: '2026-11-20T10:00:00.000Z', written: 1, found: [{ label: 'chair', at: { x: 3.4, ...CHAIR_LOCAL } }] },
]

const dist = (p: Vec3, q: Vec3): number => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)

const scanNamed = (world: WorldProject, name: string): ScanManifest => world.scans.find((scan) => scan.name === name)!

/** The editor's save of a move: an absolute matrix as a scan patch. */
async function saveMove(server: Awaited<ReturnType<typeof startHouse>>, world: WorldProject, scan: ScanManifest, matrix: number[]): Promise<void> {
  const reply = await server.send('POST', `/worlds/${world.shareSlug}/patches`, { scope: 'scan', scanId: scan.scanId, targetId: scan.filename, transform: { matrix } }, await ownerToken(server, world))
  assertEquals(reply.status, 200, reply.text)
}

const nudged = (matrix: number[], dx: number): number[] => matrix.map((n, i) => (i === 12 ? n + dx : n))

interface Row { label: string; scanId: string; position: Vec3 | null; sightings: number }

async function inventoryOf(server: Awaited<ReturnType<typeof startHouse>>, world: WorldProject): Promise<Row[]> {
  const reply = await server.send('GET', `/worlds/${world.shareSlug}/inventory`, undefined, await ownerToken(server, world))
  assertEquals(reply.status, 200, reply.text)
  return (reply.json as { rows: Row[] }).rows
}

test('a chair seen again 0.4 m on is one Thing where the newest walk saw it, whichever file was written first', async () => {
  const server = await startHouse(WALKS)
  try {
    const world = await understand(server)
    const [oldScan, newScan] = ['walk-old', 'walk-new'].map((name) => scanIdOf(world, name))
    assertEquals(world.scans.map((scan) => scan.name), ['walk-old', 'walk-new'], 'the files are written the other way round, and listed newest file first')
    assertEquals(world.things.length, 1)
    const chair = world.things[0]!
    const seen = (scanId: string) => world.thingObservations.find((observation) => observation.scanId === scanId)!.worldPos
    assert(dist(seen(oldScan!), seen(newScan!)) > 0.35 && dist(seen(oldScan!), seen(newScan!)) < 0.45, 'the two walks saw it 0.4 m apart')
    assertEquals(chair.position, seen(newScan!), 'where the newest walk saw it, not where the first one did')
    assertEquals([chair.firstSeenScanId, chair.lastSeenScanId], [oldScan, newScan])
    assertEquals(chair.changeKind, 'moved')

    // And the row says the same of itself.
    const rows = await inventoryOf(server, world)
    assertEquals(rows.length, 1)
    assertEquals(rows[0]!.scanId, newScan)
    assert(dist(rows[0]!.position!, seen(newScan!)) < 0.001, 'the inventory puts it where the newest walk saw it')
    assertEquals(rows[0]!.sightings, 2)
  } finally {
    await server.stop()
  }
})

test('a walk a person aligns by hand takes the Thing with it the next time the job runs, and the inventory, the Thing and the scan agree', async () => {
  const server = await startHouse(WALKS)
  try {
    let world = await understand(server)
    const before = world.things[0]!.position
    const newScan = scanNamed(world, 'walk-new')

    // The newest walk is placed 1.5 m along: the same chair, where the scan now shows it.
    await saveMove(server, world, newScan, nudged(newScan.localToWorld, 1.5))
    world = await readWorld(server, WORLD)
    const placed = scanNamed(world, 'walk-new')
    const shows = transformPoint(placed.localToWorld, { x: 3.4, ...CHAIR_LOCAL })
    assert(dist(shows, before) > 1.4, `the scan puts the chair ${dist(shows, before)} m from where the Thing was`)

    world = await understand(server)
    assertEquals(world.things.length, 1, 'the same chair, not a second one')
    const chair = world.things[0]!
    assert(dist(chair.position, shows) < 1e-9, `the Thing is ${JSON.stringify(chair.position)} and the scan shows it at ${JSON.stringify(shows)}`)
    assert(dist(chair.position, before) > 1.4, 'it moved with the scan')
    assertEquals(chair.lastSeenScanId, scanIdOf(world, 'walk-new'))
    assertEquals(chair.changeKind, 'moved')
    assertEquals(world.thingObservations.find((o) => o.scanId === scanIdOf(world, 'walk-new'))!.worldPos, chair.position)

    const rows = await inventoryOf(server, world)
    assertEquals(rows.length, 1)
    assert(dist(rows[0]!.position!, shows) < 0.001, `the inventory says ${JSON.stringify(rows[0]!.position)}`)
    // The job leaves the file as it is when nothing moved since.
    const settled = JSON.stringify((await server.worldFile(world.shareSlug)).things)
    world = await understand(server)
    assertEquals(JSON.stringify((await server.worldFile(world.shareSlug)).things.map(({ updatedAt: _, ...rest }) => rest)), JSON.stringify(JSON.parse(settled).map(({ updatedAt: _, ...rest }: Record<string, unknown>) => rest)))
  } finally {
    await server.stop()
  }
})
