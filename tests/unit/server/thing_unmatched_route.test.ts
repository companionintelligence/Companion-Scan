/**
 * What the inventory lists once a Place has Things, on the real server: it listed only the Things (and what a person placed),
 * so a walk added after the job last ran, and every scan outside the Place frame, were missing from the inventory, the CSV and
 * what Companion Memory read until someone pressed Understand, and a scan that was never calibrated never showed at all. The rule
 * is inventory.test.ts's; this is the job, the world file and the route.
 *
 *  1. A walk added after the job is listed at once, as objects no Thing holds, and is Things after the job.
 *  2. A scan outside the Place frame takes no part in matching and is still listed.
 */
import { assert, assertEquals } from './assert.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { readWorld, writeScan } from './georef_server_support.ts'
import { type Walk, WORLD, at, lampAt, ownerToken, sidecar, startHouse, understand } from './thing_route_fixtures.ts'
import { test } from 'node:test'

const MONDAY: Walk = {
  name: 'monday',
  capturedAt: '2026-11-09T10:00:00.000Z',
  found: [lampAt(3.0), { label: 'sofa', objectId: 'sofa_001', at: { x: -4, y: 0.4, z: 6 } }],
}

const TUESDAY: Walk = {
  name: 'tuesday',
  capturedAt: '2026-11-10T10:00:00.000Z',
  found: [{ label: 'desk', objectId: 'desk_001', at: { x: 1, y: 0.4, z: -3 } }, lampAt(-2, undefined, undefined, -3)],
}

interface Row { id: string; label: string; thingId: string | null; scanId: string; scanIds: string[]; position: { x: number; y: number; z: number } | null; placement: string | null }

async function inventoryOf(server: Awaited<ReturnType<typeof startHouse>>, world: WorldProject): Promise<Row[]> {
  const reply = await server.send('GET', `/worlds/${world.shareSlug}/inventory`, undefined, await ownerToken(server, world))
  assertEquals(reply.status, 200, reply.text)
  return (reply.json as { rows: Row[] }).rows
}

const kinds = (rows: Row[]): string[] => rows.map((row) => `${row.label}:${row.thingId === null ? 'object' : 'thing'}`).sort()

test('a walk added after the job is listed at once, as objects no Thing holds, and is Things once the job has run', async () => {
  const server = await startHouse([MONDAY])
  try {
    let world = await understand(server)
    assertEquals(world.things.length, 2)
    assertEquals(kinds(await inventoryOf(server, world)), ['lamp:thing', 'sofa:thing'])

    await writeScan(server.scansDir, 'tuesday', sidecar(TUESDAY), at(5))
    world = await readWorld(server, WORLD)
    assertEquals(world.scans.map((scan) => scan.name).sort(), ['monday', 'tuesday'])
    const rows = await inventoryOf(server, world)
    assertEquals(kinds(rows), ['desk:object', 'lamp:object', 'lamp:thing', 'sofa:thing'])
    const desk = rows.find((row) => row.label === 'desk')!
    const tuesday = world.scans.find((scan) => scan.name === 'tuesday')!.scanId
    assertEquals([desk.scanId, desk.scanIds], [tuesday, [tuesday]])
    assert(desk.position !== null, 'a scan the job has not met is still placed in the Place')

    world = await understand(server)
    assertEquals(world.things.length, 4)
    assertEquals(kinds(await inventoryOf(server, world)), ['desk:thing', 'lamp:thing', 'lamp:thing', 'sofa:thing'])
  } finally {
    await server.stop()
  }
})

test('a scan that was never calibrated takes no part in matching, and its objects are still in the list', async () => {
  const server = await startHouse([MONDAY, { name: 'porch', capturedAt: '2026-11-11T10:00:00.000Z', uncalibrated: true, found: [{ label: 'bench', objectId: 'bench_001', at: { x: 1, y: 0.4, z: 2 } }] }])
  try {
    const world = await understand(server)
    assertEquals(world.things.map((thing) => thing.canonicalLabel).sort(), ['lamp', 'sofa'], 'the porch is in no frame the Things are in')
    const job = world.jobs.find((candidate) => candidate.type === 'thing-correspondence')!
    assert(job.result?.includes('1 scan was left out: it is not in the Place frame.'), job.result)
    const rows = await inventoryOf(server, world)
    assertEquals(kinds(rows), ['bench:object', 'lamp:thing', 'sofa:thing'])
    const bench = rows.find((row) => row.label === 'bench')!
    assertEquals(bench.scanId, world.scans.find((scan) => scan.name === 'porch')!.scanId)
    assert(bench.placement !== 'place-frame', 'and the row says how the scan was placed, which is not by the Place frame')
  } finally {
    await server.stop()
  }
})
