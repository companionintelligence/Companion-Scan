/**
 * What a world keeps of a scan it no longer holds (pruneThingsToScans in server/thing_match.ts). Deleting a scan, or filing
 * it under another Place, used to leave its sightings in the world file. They went on being the Things' positions, last-seen
 * scan, facts and description, and every run of the thing correspondence job read them back in. A lamp seen by three walks,
 * the newest of them deleted, was still last seen in the deleted walk, at the place only that walk saw it, under the name
 * that walk's vision model gave it.
 *
 * The same rule from the server's side, with a real delete, is scan_things_prune_route.test.ts.
 */
import { assertEquals } from './assert.ts'
import {
  earliestSighting,
  latestSighting,
  pruneThingsToScans,
  runThingCorrespondence,
  thingPositionFrom,
  type DetectionLike,
} from '../../../server/thing_match.ts'
import { sourcesFor } from '../../../src/shared/object-facts.ts'
import type { ObjectFacts, Thing, ThingObservation } from '../../../src/world/types.ts'
import { test } from 'node:test'

const NOW = '2026-12-01T00:00:00Z'
const LATER = '2026-12-02T00:00:00Z'
const at = (x: number) => ({ x, y: 0.9, z: 0 })

interface Walk {
  scanId: string
  capturedAt: string
  x: number
  facts?: ObjectFacts
  description?: string
}

/** What one walk's sidecar says of a lamp. */
function lampSeen(walk: Walk): DetectionLike {
  return {
    scanId: walk.scanId,
    sessionId: null,
    targetId: `${walk.scanId}:lamp_001:lod`,
    label: 'lamp',
    confidence: 0.9,
    worldPos: at(walk.x),
    observedAt: walk.capturedAt,
    ...(walk.facts ? { facts: walk.facts, factSources: sourcesFor(walk.facts, 'vision') } : {}),
    ...(walk.description ? { description: walk.description } : {}),
  }
}

const DELETED_NAME = 'brass lamp seen only in the deleted walk'
const WALKS: Walk[] = [
  { scanId: 'walk-1', capturedAt: '2026-11-10T10:00:00Z', x: 3.0, facts: { colors: ['black'] } },
  { scanId: 'walk-2', capturedAt: '2026-11-20T10:00:00Z', x: 3.6, facts: { name: DELETED_NAME, colors: ['gold'], materials: ['brass'] }, description: 'a brass lamp, scratched' },
  { scanId: 'walk-3', capturedAt: '2026-11-15T10:00:00Z', x: 3.0, facts: { materials: ['metal'] } },
]

/** A house the three walks were Understood in: one lamp, three sightings, the newest from walk-2. */
function understood(walks: readonly Walk[] = WALKS): { worldId: string; things: Thing[]; thingObservations: ThingObservation[] } {
  const result = runThingCorrespondence({ worldId: 'w', things: [], thingObservations: [] }, walks.map(lampSeen), NOW)
  return { worldId: 'w', things: result.things, thingObservations: result.observations }
}

const held = (...ids: string[]): ReadonlySet<string> => new Set(ids)

test('a lamp whose newest sighting is in a deleted scan is last seen where the scans that are left saw it', () => {
  const world = understood()
  assertEquals(world.things.length, 1)
  // The state the finding was made in: the lamp's last sighting, its place and the scan it names are the deleted walk's.
  const stored: Thing = { ...world.things[0]!, position: at(3.6), lastSeenScanId: 'walk-2', changeKind: 'moved' }

  const pruned = pruneThingsToScans({ things: [stored], thingObservations: world.thingObservations }, held('walk-1', 'walk-3'), LATER)

  assertEquals(pruned.changed, true)
  assertEquals(pruned.droppedThingIds, [])
  assertEquals(pruned.observations.map((o) => o.scanId), ['walk-1', 'walk-3'])
  assertEquals(pruned.things.length, 1)
  const lamp = pruned.things[0]!
  assertEquals(lamp.lastSeenScanId, 'walk-3')
  assertEquals(lamp.firstSeenScanId, 'walk-1')
  assertEquals(lamp.position, at(3.0))
  assertEquals(lamp.changeKind, 'matched')
  assertEquals(lamp.observationIds, pruned.observations.map((o) => o.observationId))
  assertEquals(lamp.updatedAt, LATER)
  assertEquals(JSON.stringify(pruned).includes('walk-2'), false, 'nothing of the deleted scan is left in what it returns')
})

test('what only the deleted scan said of a Thing goes from its facts and its description, and what the others said stays', () => {
  const world = understood()
  // Before: the newest sighting's name, colour and material are the Thing's, and so is its description.
  assertEquals(world.things[0]!.facts?.name, DELETED_NAME)
  assertEquals(world.things[0]!.description, 'a brass lamp, scratched')

  const lamp = pruneThingsToScans(world, held('walk-1', 'walk-3'), LATER).things[0]!
  assertEquals(lamp.facts, { colors: ['black'], materials: ['metal'] })
  assertEquals(lamp.factSources, { colors: 'vision', materials: 'vision' })
  assertEquals(lamp.description, undefined)
  assertEquals('description' in lamp, false)
  assertEquals(JSON.stringify(lamp).includes(DELETED_NAME), false)
})

test('a Thing the scans that are left said nothing of has no facts, rather than the ones it had', () => {
  const world = understood([{ scanId: 'walk-1', capturedAt: '2026-11-10T10:00:00Z', x: 3.0 }, WALKS[1]!])
  assertEquals(world.things[0]!.facts?.name, DELETED_NAME)
  const lamp = pruneThingsToScans(world, held('walk-1'), LATER).things[0]!
  assertEquals('facts' in lamp, false)
  assertEquals('factSources' in lamp, false)
  assertEquals('description' in lamp, false)
  assertEquals(lamp.changeKind, 'new')
  assertEquals(lamp.lastSeenScanId, 'walk-1')
})

test('what a person gave a Thing stays when the scan that was merged under it goes', () => {
  const world = understood()
  const lamp = world.things[0]!
  const mine: Thing = {
    ...lamp,
    facts: { ...lamp.facts, brand: 'Anglepoise' },
    factSources: { ...lamp.factSources, brand: 'user' },
  }
  const kept = pruneThingsToScans({ things: [mine], thingObservations: world.thingObservations }, held('walk-1', 'walk-3'), LATER).things[0]!
  assertEquals(kept.facts, { colors: ['black'], materials: ['metal'], brand: 'Anglepoise' })
  assertEquals(kept.factSources?.brand, 'user')
  assertEquals(kept.facts?.name, undefined)
})

test('a Thing only the deleted scan saw goes with it, and a Thing a person made does not', () => {
  const sofa = lampSeen({ scanId: 'walk-2', capturedAt: '2026-11-20T10:00:00Z', x: 8 })
  const world = understood([WALKS[0]!])
  const withSofa = runThingCorrespondence(world, [
    lampSeen(WALKS[0]!),
    { ...sofa, label: 'sofa', targetId: 'walk-2:sofa_001:lod' },
  ], NOW)
  const placed: Thing = {
    thingId: 'thing-umbrella-stand', worldId: 'w', canonicalLabel: 'umbrella stand', representativeTargetId: 'x', position: at(1),
    firstSeenScanId: '', lastSeenScanId: '', observationIds: [], createdAt: NOW, updatedAt: NOW, origin: 'user',
    description: 'by the door', facts: { name: 'umbrella stand' }, factSources: { name: 'user' },
  }
  const stored = { things: [...withSofa.things, placed], thingObservations: withSofa.observations }
  const sofaThing = withSofa.things.find((t) => t.canonicalLabel === 'sofa')!

  const pruned = pruneThingsToScans(stored, held('walk-1'), LATER)

  assertEquals(pruned.droppedThingIds, [sofaThing.thingId])
  assertEquals(pruned.things.map((t) => t.canonicalLabel), ['lamp', 'umbrella stand'])
  assertEquals(pruned.things[1], placed, 'the Thing nobody observed is not touched')
  assertEquals(pruned.observations.map((o) => o.scanId), ['walk-1'])
})

test('a Thing a person made that only the deleted scan observed stays, with what it was given', () => {
  const stored = understood([WALKS[1]!])
  const mine: Thing = { ...stored.things[0]!, origin: 'user', description: 'the brass lamp from the old house', facts: { name: 'Gran\'s lamp' }, factSources: { name: 'user' } }
  const pruned = pruneThingsToScans({ things: [mine], thingObservations: stored.thingObservations }, held(), LATER)
  assertEquals(pruned.droppedThingIds, [])
  assertEquals(pruned.things.length, 1)
  assertEquals(pruned.things[0]!.observationIds, [])
  assertEquals(pruned.things[0]!.facts, { name: 'Gran\'s lamp' })
  assertEquals(pruned.things[0]!.description, 'the brass lamp from the old house')
  assertEquals(pruned.observations, [])
})

test('when the scan a Thing began in goes, the Thing begins in the earliest scan that is left', () => {
  const world = understood()
  const lamp = world.things[0]!
  assertEquals(lamp.representativeTargetId, 'walk-1:lamp_001:lod')
  const pruned = pruneThingsToScans(world, held('walk-2', 'walk-3'), LATER).things[0]!
  assertEquals(pruned.firstSeenScanId, 'walk-3', 'walk-3 was captured before walk-2')
  assertEquals(pruned.lastSeenScanId, 'walk-2')
  assertEquals(pruned.representativeTargetId, 'walk-3:lamp_001:lod')
  assertEquals(pruned.position, at(3.6))
  assertEquals(pruned.changeKind, 'moved')
})

test('a scan is held under its id and under the one an older build gave it', () => {
  const world = understood()
  const filed = world.thingObservations.map((o) => (o.scanId === 'walk-1' ? { ...o, scanId: 'scan-session-1' } : o))
  const stored = { things: world.things, thingObservations: filed }
  assertEquals(pruneThingsToScans(stored, held('walk-3', 'scan-session-1'), LATER).observations.length, 2)
  assertEquals(pruneThingsToScans(stored, held('walk-3', 'scan-walk-1'), LATER).observations.length, 1)
})

test('a world that holds every scan its sightings name is returned as it is', () => {
  const world = understood()
  const pruned = pruneThingsToScans(world, held('walk-1', 'walk-2', 'walk-3'), LATER)
  assertEquals(pruned.changed, false)
  assertEquals(pruned.things === world.things, true)
  assertEquals(pruned.observations === world.thingObservations, true)
  const old = pruneThingsToScans({}, held(), LATER)
  assertEquals([old.changed, old.things, old.observations], [false, [], []], 'a world file with no Things yet')
})

test('pruning twice changes nothing the second time, and changes none of what it was given', () => {
  const world = understood()
  const before = JSON.stringify(world)
  const first = pruneThingsToScans(world, held('walk-1', 'walk-3'), LATER)
  assertEquals(JSON.stringify(world), before)
  const second = pruneThingsToScans({ things: first.things, thingObservations: first.observations }, held('walk-1', 'walk-3'), LATER)
  assertEquals(second.changed, false)
  assertEquals(second.things === first.things, true)
})

test('running the matcher on what is left does not bring the deleted scan back', () => {
  const world = understood()
  const pruned = pruneThingsToScans(world, held('walk-1', 'walk-3'), LATER)
  const again = runThingCorrespondence(
    { worldId: 'w', things: pruned.things, thingObservations: pruned.observations },
    [lampSeen(WALKS[0]!), lampSeen(WALKS[2]!)],
    LATER,
  )
  assertEquals(again.things.length, 1)
  assertEquals(again.observations.map((o) => o.scanId), ['walk-1', 'walk-3'])
  assertEquals(again.things[0]!.facts, { colors: ['black'], materials: ['metal'] })
  assertEquals(again.things[0]!.description, undefined)
})

test('the latest sighting is the one made last, and of equal times the one filed first', () => {
  const sighting = (observationId: string, observedAt: string | null) => ({ observationId, observedAt })
  const list = [sighting('a', '2026-11-10T10:00:00Z'), sighting('b', '2026-11-20T10:00:00Z'), sighting('c', '2026-11-20T10:00:00Z'), sighting('d', null)]
  assertEquals(latestSighting(list)?.observationId, 'b')
  assertEquals(earliestSighting(list)?.observationId, 'd', 'a sighting with no time is older than any with one')
  assertEquals(latestSighting([]), undefined)
  assertEquals(earliestSighting([sighting('a', '2026-11-10T10:00:00Z'), sighting('b', '2026-11-10T10:00:00Z')])?.observationId, 'a')
})

test('a Thing is where its latest scan saw it, the middle of those sightings when that scan saw it twice', () => {
  const sighting = (scanId: string, x: number, observedAt: string) => ({ scanId, worldPos: at(x), observedAt })
  assertEquals(thingPositionFrom([sighting('a', 1, '2026-11-10T10:00:00Z'), sighting('b', 2, '2026-11-20T10:00:00Z')]), at(2))
  const twice = thingPositionFrom([sighting('a', 1, '2026-11-10T10:00:00Z'), sighting('b', 2, '2026-11-20T10:00:00Z'), sighting('b', 2.2, '2026-11-20T10:00:00Z')])!
  assertEquals(Math.abs(twice.x - 2.1) < 1e-9, true)
  assertEquals(thingPositionFrom([]), undefined)
})
