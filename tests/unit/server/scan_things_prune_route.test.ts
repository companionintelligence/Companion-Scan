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
import type { WorldProject } from '../../../src/world/types.ts'
import { readWorld, writeScan } from './georef_server_support.ts'
import { type Walk, WORLD, at, lampAt, ownerToken, scanIdOf, sidecar, startHouse, understand } from './thing_route_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const DELETED_NAME = 'brass lamp seen only in the deleted walk'

/** The lamp stands where three walks saw it; walk-2, the newest, saw it 0.6 m away and called it what the deleted walk's model did. */
const WALKS: Walk[] = [
  { name: 'walk-1', capturedAt: '2026-11-10T10:00:00.000Z', found: [lampAt(3.0, { colors: ['black'] })] },
  {
    name: 'walk-2',
    capturedAt: '2026-11-20T10:00:00.000Z',
    found: [lampAt(3.6, { name: DELETED_NAME, colors: ['gold'], materials: ['brass'] }, 'a brass lamp, scratched'), { label: 'sofa', at: { x: -4, y: 0.4, z: 6 } }],
  },
  { name: 'walk-3', capturedAt: '2026-11-15T10:00:00.000Z', found: [lampAt(3.0, { materials: ['metal'] })] },
]

test('a scan deleted, the lamp it saw last is last seen in the scans that are left, under what they called it, and understanding again does not bring the deleted scan back', async () => {
  const server = await startHouse(WALKS)
  try {
    let world = await understand(server)
    const [one, two, three] = ['walk-1', 'walk-2', 'walk-3'].map((name) => scanIdOf(world, name))
    const lamp = world.things.find((thing) => thing.canonicalLabel === 'lamp')!
    assertEquals(world.things.length, 2, 'a lamp and the sofa')
    assertEquals(world.thingObservations.length, 4)
    // How it used to stay after a delete: the newest walk, which is the one that is going, is what the lamp was last seen in and called.
    assertEquals(lamp.facts?.name, DELETED_NAME)
    assertEquals(lamp.description, 'a brass lamp, scratched')
    // And where the newest walk saw it (by when it was captured: the files were written in another order) is where it stands.
    assertEquals(lamp.lastSeenScanId, two)
    assertEquals(lamp.position, world.thingObservations.find((o) => o.scanId === two && o.canonicalLabel === 'lamp')!.worldPos)

    const deleted = await server.send('DELETE', '/scans/walk-2.glb')
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)

    const check = (after: WorldProject, when: string): void => {
      assertEquals(after.things.map((thing) => thing.canonicalLabel), ['lamp'], `${when}: the sofa only the deleted scan saw is gone`)
      const kept = after.things[0]!
      assertEquals(after.thingObservations.map((o) => o.scanId).sort(), [one, three].sort(), `${when}: the sightings of the scans that are left`)
      assertEquals(kept.facts, { colors: ['black'], materials: ['metal'] }, `${when}: the facts are the scans that are left's`)
      assertEquals('description' in kept, false, `${when}: the deleted scan's description is not the lamp's`)
      assertEquals([kept.firstSeenScanId, kept.lastSeenScanId], [one, three], `${when}: first and last seen`)
      assertEquals(kept.position, after.thingObservations.find((o) => o.scanId === three)!.worldPos, `${when}: where the newest scan that is left saw it`)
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
  const server = await startHouse([...WALKS, { name: 'walk-4', capturedAt: '2026-11-25T10:00:00.000Z', found: [lampAt(3.0, { colors: ['brown'] })] }])
  try {
    let world = await understand(server)
    assertEquals(world.thingObservations.length, 5)
    const [, , three, four] = ['walk-1', 'walk-2', 'walk-3', 'walk-4'].map((name) => scanIdOf(world, name))

    // Out of band: the files go, as a storage reset or a person with a file manager does it; no delete route runs. A row is
    // pruned only while the directory holds at least as many scans as the world lists (server/world/world_prune.ts), so a new
    // walk arrives as walk-4 leaves.
    await fs.rm(`${server.scansDir}/walk-4.glb`)
    await fs.rm(`${server.scansDir}/walk-4.json`)
    await writeScan(server.scansDir, 'walk-5', sidecar({ name: 'walk-5', capturedAt: '2026-11-26T10:00:00.000Z', found: [lampAt(3.0)] }), at(9))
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
  const server = await startHouse(WALKS)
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
