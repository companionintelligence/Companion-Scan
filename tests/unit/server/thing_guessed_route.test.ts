/**
 * A position the capture only guessed, on the real server: a capture that hit nothing puts an object 2 m along its camera's ray,
 * at the camera's height (placement 'fallback'). The sidecar kept that, and the server dropped it on the way to thing matching,
 * so a chair stood 2 m ahead and 1.4 m up as a Thing, as a row of the inventory, as a node of the world export and as the position
 * Companion Memory was sent, while the Agent MCP alone left it out. The rules are thing_match.test.ts's and inventory.test.ts's;
 * this is the job, the world file and the inventory route.
 *
 *  1. Before the job, the inventory lists what a scan saw, a guess with no position.
 *  2. The job files no Thing from a guess, says it left them out, and the inventory still lists them, with no position.
 *  3. A world an earlier build filed a guess in is made right by the next run, with the patches of the Thing that went.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { LANDMARK } from './world_placement_fixtures.ts'
import { readWorld } from './georef_server_support.ts'
import { type Walk, WORLD, ownerToken, scanIdOf, startHouse, understand } from './thing_route_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** Eye height, 2 m along the ray: where a capture that hit nothing puts a chair. */
const GUESS_Y = 1.44
const SOFA_Y = 0.4
// The two floor marks define the project origin. Session Y is relative to the camera frame.
const SOFA_HEIGHT = SOFA_Y - LANDMARK.y

const WALKS: Walk[] = [
  {
    name: 'walk-1',
    capturedAt: '2026-11-10T10:00:00.000Z',
    found: [
      { label: 'sofa', objectId: 'sofa_001', placement: 'depth', at: { x: 3, y: SOFA_Y, z: 2 } },
      { label: 'chair', objectId: 'chair_001', placement: 'fallback', at: { x: 0, y: GUESS_Y, z: 2 } },
    ],
  },
  {
    name: 'walk-2',
    capturedAt: '2026-11-12T10:00:00.000Z',
    found: [
      { label: 'sofa', objectId: 'sofa_001', placement: 'hit-test', at: { x: 3.1, y: SOFA_Y, z: 2 } },
      { label: 'chair', objectId: 'chair_001', placement: 'fallback', at: { x: 0.2, y: GUESS_Y, z: 2 } },
    ],
  },
]

interface Row { id: string; label: string; thingId: string | null; position: { x: number; y: number; z: number } | null }

async function inventoryOf(server: Awaited<ReturnType<typeof startHouse>>, world: WorldProject): Promise<Row[]> {
  const reply = await server.send('GET', `/worlds/${world.shareSlug}/inventory`, undefined, await ownerToken(server, world))
  assertEquals(reply.status, 200, reply.text)
  return (reply.json as { rows: Row[] }).rows
}

test('before the job, the inventory lists the chair a scan saw and says nothing of where it stood', async () => {
  const server = await startHouse(WALKS)
  try {
    const world = await readWorld(server, WORLD)
    const rows = await inventoryOf(server, world)
    assertEquals(rows.length, 4)
    assertEquals(rows.filter((row) => row.label === 'chair').map((row) => row.position), [null, null])
    assert(rows.filter((row) => row.label === 'sofa').every((row) => row.position !== null), 'a sofa the scan measured has its place')
  } finally {
    await server.stop()
  }
})

test('the job makes no Thing of a guess, keeps the sofa the scans measured, and says what it left out', async () => {
  const server = await startHouse(WALKS)
  try {
    const world = await understand(server)
    assertEquals(world.things.map((thing) => thing.canonicalLabel), ['sofa'])
    assertEquals(world.thingObservations.map((o) => o.canonicalLabel), ['sofa', 'sofa'])
    // A timestamp such as 10:00:01.440Z contains "1.44" too. Check the
    // actual height of the measured sofa and each sighting, not the JSON.
    for (const thing of world.things) {
      assert(thing.position, 'the sofa keeps its measured position')
      assertAlmostEquals(thing.position.y, SOFA_HEIGHT, 1e-6, 'the sofa keeps its measured height')
    }
    for (const sighting of world.thingObservations) {
      assertAlmostEquals(sighting.worldPos.y, SOFA_HEIGHT, 1e-6, 'each sighting keeps its measured height')
    }

    const job = world.jobs.find((candidate) => candidate.type === 'thing-correspondence')!
    assert(job.result?.includes('2 sightings were left out: the scan could not measure where they stood.'), job.result)
    const summary = job.artifacts?.find((artifact) => artifact.type === 'thing-correspondence-summary')
    assertEquals(summary?.metadata?.['guessedLeftOut'], 2)

    const rows = await inventoryOf(server, world)
    assert(rows.some((row) => row.thingId !== null && row.label === 'sofa'), 'the sofa is a Thing\'s row')
    for (const row of rows) {
      if (!row.position) continue
      assertEquals(row.label, 'sofa')
      assertAlmostEquals(row.position.y, SOFA_HEIGHT, 1e-6)
    }
    // The chair is not lost: each walk saw one, and the list says so, with no place for it.
    assertEquals(rows.filter((row) => row.label === 'chair').map((row) => [row.thingId, row.position]), [[null, null], [null, null]])
  } finally {
    await server.stop()
  }
})

test('a world an earlier build filed the guess in, as a Thing with a sighting and a relabel, is made right by the next run', async () => {
  const server = await startHouse(WALKS)
  try {
    let world = await understand(server)
    const [one, two] = ['walk-1', 'walk-2'].map((name) => scanIdOf(world, name))
    const file = JSON.parse(JSON.stringify(await server.worldFile(world.shareSlug))) as WorldProject
    // What the build before the placement was read would have written: the chair as a Thing 2 m ahead at eye height, seen by both walks.
    const guess = { x: 0, y: GUESS_Y, z: 2 }
    file.things.push({
      thingId: 'thing-guessed-chair', worldId: file.worldId, canonicalLabel: 'chair', representativeTargetId: `${one}:chair_001:lod`, position: guess,
      firstSeenScanId: one!, lastSeenScanId: two!, observationIds: ['obs-g1', 'obs-g2'], createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', origin: 'matcher', changeKind: 'matched',
    })
    for (const [id, scanId, observedAt] of [['obs-g1', one!, '2026-11-10T10:00:00.000Z'], ['obs-g2', two!, '2026-11-12T10:00:00.000Z']] as const) {
      file.thingObservations.push({
        observationId: id, thingId: 'thing-guessed-chair', scanId, sessionId: null, targetId: `${scanId}:chair_001:lod`, label: 'chair',
        canonicalLabel: 'chair', confidence: 0.9, worldPos: guess, observedAt, origin: 'matcher',
      })
    }
    file.editPatches.push({ patchId: 'relabel-guessed', worldId: file.worldId, targetId: 'thing-guessed-chair', scope: 'thing', createdAt: '2026-11-13T10:00:00.000Z', label: 'Gran\'s chair' })
    await fs.writeFile(`${server.worldsDir}/${world.shareSlug}.json`, JSON.stringify(file))
    assertEquals((await readWorld(server, WORLD)).things.length, 2, 'the world holds the guess as a Thing, as the build before left it')

    world = await understand(server)
    assertEquals(world.things.map((thing) => thing.canonicalLabel), ['sofa'], 'the guessed chair is not a Thing')
    assertEquals(world.thingObservations.map((o) => o.canonicalLabel), ['sofa', 'sofa'])
    const after = await server.worldFile(world.shareSlug)
    assert(!after.editPatches.some((patch) => patch.patchId === 'relabel-guessed'), 'a relabel of a Thing that is not one goes with it')
    assert(!JSON.stringify([after.things, after.thingObservations]).includes('thing-guessed-chair'))
  } finally {
    await server.stop()
  }
})
