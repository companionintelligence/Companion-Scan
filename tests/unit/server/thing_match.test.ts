import { assert, assertEquals } from './assert.ts'
import { assertThrows } from './assert.ts'
import {
  longestSide,
  MAX_THINGS_PER_WORLD,
  MERGE_CENTER_FRACTION,
  mergeThingFacts,
  normalizeThingLabel,
  pruneThingsToScans,
  reviewOf,
  REVIEW_SPREAD_FACTOR,
  runThingCorrespondence,
  sameObjectBySize,
  guessedSightingsNote,
  isGuessedPlacement,
  scansLeftOutNote,
  scanTakesPartInThingMatching,
  THING_MATCH_RADIUS_M,
  THING_MOVED_MIN_M,
  THING_SAME_SCAN_RADIUS_M,
  thingCandidates,
  thingLikesForScan,
  withoutGuessedSightings,
} from '../../../server/thing_match.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { composeYUpTransform, transformPoint } from '../../../src/world/geo.ts'
import { rotateVectorByQuat } from '../../../src/shared/pose-math.ts'
import type { ObjectBox, Quat, Thing, ThingObservation, Vec3 } from '../../../src/world/types.ts'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('normalizes common object synonyms', () => {
  for (const name of ['flower bed', 'Flowerbed', 'Flower-beds']) assertEquals(normalizeThingLabel(name), 'flower bed')
  assertEquals(normalizeThingLabel('bed'), 'bed')
  assertEquals(normalizeThingLabel('Armchair'), 'chair')
  // server/prompt.ts's canon, since wave 14-0002: television is a tv, and a tv is not a monitor.
  assertEquals(normalizeThingLabel('Television'), 'tv')
  assertEquals(normalizeThingLabel('settee'), 'sofa')
})

test('matches a later observation to a unique nearby thing', () => {
  const first = runThingCorrespondence({ worldId: 'world-a', things: [], thingObservations: [] }, [{
    scanId: 'scan-a',
    sessionId: 'sess-a',
    targetId: 'scan-a/chair',
    label: 'armchair',
    confidence: 0.9,
    worldPos: { x: 0, y: 0, z: 0 },
  }], '2026-01-01T00:00:00Z')
  const second = runThingCorrespondence({ worldId: 'world-a', things: first.things, thingObservations: first.observations }, [{
    scanId: 'scan-b',
    sessionId: 'sess-b',
    targetId: 'scan-b/chair',
    label: 'seat',
    confidence: 0.8,
    worldPos: { x: 0.2, y: 0, z: 0 },
  }], '2026-01-02T00:00:00Z')

  assertEquals(second.things.length, 1)
  assertEquals(second.observations.length, 2)
  assertEquals(second.observations[1].thingId, second.things[0].thingId)
})

test('fails rather than trimming when thing cap is exceeded', () => {
  const things: Thing[] = Array.from({ length: MAX_THINGS_PER_WORLD }, (_, i) => ({
    thingId: `thing-${i}`,
    worldId: 'world-a',
    canonicalLabel: 'chair',
    representativeTargetId: `target-${i}`,
    position: { x: i * 2, y: 0, z: 0 },
    firstSeenScanId: 'scan-a',
    lastSeenScanId: 'scan-a',
    observationIds: [],
    createdAt: '',
    updatedAt: '',
    origin: 'matcher',
  }))
  assertThrows(() => runThingCorrespondence({ worldId: 'world-a', things, thingObservations: [] }, [{
    scanId: 'scan-b',
    sessionId: null,
    targetId: 'target-new',
    label: 'chair',
    worldPos: { x: 99_999, y: 0, z: 0 },
  }]))
})

test('reuses observation natural key on rerun', () => {
  const observations: ThingObservation[] = [{
    observationId: 'obs-existing',
    thingId: 'thing-a',
    scanId: 'scan-a',
    sessionId: null,
    targetId: 'scan-a/chair',
    label: 'chair',
    canonicalLabel: 'chair',
    confidence: 0.9,
    worldPos: { x: 0, y: 0, z: 0 },
    observedAt: null,
    origin: 'matcher',
  }]
  const things: Thing[] = [{
    thingId: 'thing-a',
    worldId: 'world-a',
    canonicalLabel: 'chair',
    representativeTargetId: 'scan-a/chair',
    position: { x: 0, y: 0, z: 0 },
    firstSeenScanId: 'scan-a',
    lastSeenScanId: 'scan-a',
    observationIds: ['obs-existing'],
    createdAt: '',
    updatedAt: '',
    origin: 'matcher',
  }]
  const result = runThingCorrespondence({ worldId: 'world-a', things, thingObservations: observations }, [{
    scanId: 'scan-a',
    sessionId: null,
    targetId: 'scan-a/chair',
    label: 'chair',
    worldPos: { x: 0, y: 0, z: 0 },
  }])
  assertEquals(result.observations[0].observationId, 'obs-existing')
})

/** A column-major translation, the layout of scan.localToWorld. */
function translation(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
}

test('a detection is placed in the Place frame through its scan localToWorld', () => {
  const [detection] = thingLikesForScan(
    { scanId: 'scan-b', sessionId: 'sess-b', capturedAt: '2026-01-02T00:00:00Z', localToWorld: translation(3, 0, 0) },
    [{ label: 'chair', confidence: 0.9, worldPos: { x: -3, y: 0, z: 0 } }],
  )
  assertEquals(detection.worldPos, { x: 0, y: 0, z: 0 })
})

test('the same local position in two sessions with different origins does not merge', () => {
  const first = thingLikesForScan(
    { scanId: 'scan-a', sessionId: 'sess-a', capturedAt: '2026-01-01T00:00:00Z', localToWorld: translation(0, 0, 0) },
    [{ label: 'chair', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 } }],
  )
  const second = thingLikesForScan(
    { scanId: 'scan-b', sessionId: 'sess-b', capturedAt: '2026-01-02T00:00:00Z', localToWorld: translation(10, 0, 0) },
    [{ label: 'chair', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 } }],
  )
  const result = runThingCorrespondence(
    { worldId: 'world-a', things: [], thingObservations: [] },
    [...first, ...second],
    '2026-01-02T00:00:00Z',
  )
  assertEquals(result.things.length, 2)
})

test('the same object seen from two origins merges once both are in the Place frame', () => {
  const first = thingLikesForScan(
    { scanId: 'scan-a', sessionId: 'sess-a', capturedAt: '2026-01-01T00:00:00Z', localToWorld: translation(0, 0, 0) },
    [{ label: 'chair', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 } }],
  )
  const second = thingLikesForScan(
    { scanId: 'scan-b', sessionId: 'sess-b', capturedAt: '2026-01-02T00:00:00Z', localToWorld: translation(3, 0, 0) },
    [{ label: 'seat', confidence: 0.8, worldPos: { x: -3, y: 0, z: 0 } }],
  )
  const result = runThingCorrespondence(
    { worldId: 'world-a', things: [], thingObservations: [] },
    [...first, ...second],
    '2026-01-02T00:00:00Z',
  )
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0].observationIds.length, 2)
})

test('a scan with no localToWorld keeps its session frame, as older worlds did', () => {
  const [detection] = thingLikesForScan(
    { scanId: 'scan-old', sessionId: null, capturedAt: null, localToWorld: null },
    [{ label: 'lamp', worldPos: { x: 1, y: 2, z: 3 } }],
  )
  assertEquals(detection.worldPos, { x: 1, y: 2, z: 3 })
})

test('only a scan calibrated against the Place frame takes part in Thing matching (D6)', () => {
  const table: Array<[string, { calibrationMethod?: 'two-point-ground' | 'ground-tap-compass' | 'known-distance'; calibrationStatus?: 'verified' | 'provisional' | 'uncalibrated' }, boolean]> = [
    ['two-point, verified', { calibrationMethod: 'two-point-ground', calibrationStatus: 'verified' }, true],
    ['two-point, provisional', { calibrationMethod: 'two-point-ground', calibrationStatus: 'provisional' }, true],
    ['one-point: its frame is its own tapped point', { calibrationMethod: 'ground-tap-compass', calibrationStatus: 'provisional' }, false],
    ['known-distance: a size, not a place in the Place', { calibrationMethod: 'known-distance', calibrationStatus: 'provisional' }, false],
    ['a scan that was never calibrated', { calibrationStatus: 'uncalibrated' }, false],
    ['a scan that says nothing about it', {}, false],
  ]
  for (const [what, scan, takesPart] of table) assertEquals(scanTakesPartInThingMatching(scan), takesPart, what)
})

test('the job says how many scans it left out, in plain words and only when there were some', () => {
  assertEquals(scansLeftOutNote(0), '')
  assertEquals(scansLeftOutNote(1), ' 1 scan was left out: it is not in the Place frame.')
  assertEquals(scansLeftOutNote(2), ' 2 scans were left out: they are not in the Place frame.')
  assertEquals(scansLeftOutNote(12), ' 12 scans were left out: they are not in the Place frame.')
  // A count that is not one says nothing rather than something false.
  for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assertEquals(scansLeftOutNote(count), '', String(count))
})

test('the job says how many sightings it left out because the scan could not measure them, only when there were some', () => {
  assertEquals(guessedSightingsNote(0), '')
  assertEquals(guessedSightingsNote(1), ' 1 sighting was left out: the scan could not measure where it stood.')
  assertEquals(guessedSightingsNote(3), ' 3 sightings were left out: the scan could not measure where they stood.')
  for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assertEquals(guessedSightingsNote(count), '', String(count))
})

test('only the fallback placement is a guess', () => {
  assertEquals(isGuessedPlacement('fallback'), true)
  for (const placement of ['scene-volume', 'scene-mesh', 'scene-plane', 'depth', 'hit-test', 'point-cloud', 'manual', undefined] as const) {
    assertEquals(isGuessedPlacement(placement), false, String(placement))
  }
})

// ── Facts, descriptions and the AI label (0.2.2) ─────────────────────────────

const at = (x: number) => ({ x, y: 0, z: 0 })

test('a sidecar that names the GLB node gives the editor\'s id for it; an older one gets it rebuilt from the order', () => {
  const scan = { scanId: 'scan-a', sessionId: 'sess-a', capturedAt: null, localToWorld: null }
  const likes = thingLikesForScan(scan, [
    { label: 'chair', worldPos: at(0), objectId: 'chair_004' },
    { label: 'office chair', worldPos: at(1) },
  ])
  assertEquals(likes.map((l) => l.targetId), ['scan-a:chair_004:lod', 'scan-a:office_chair_002:lod'])
})

test('thingLikesForScan carries the AI label, the description and the facts, with vision as the source no sidecar named', () => {
  const [like] = thingLikesForScan({ scanId: 'scan-a', sessionId: null }, [{
    label: 'Gran\'s chair', aiLabel: 'chair', worldPos: at(0), description: 'blue armchair', facts: { massG: 7000, colors: ['blue'] },
  }])
  assertEquals(like!.aiLabel, 'chair')
  assertEquals(like!.description, 'blue armchair')
  assertEquals(like!.facts, { massG: 7000, colors: ['blue'] })
  assertEquals(like!.factSources, { colors: 'vision', massG: 'vision' })
})

test('a relabelled object is matched as what the vision model saw, and keeps the person\'s name on its sighting', () => {
  const first = runThingCorrespondence({ worldId: 'w', things: [], thingObservations: [] }, [{
    scanId: 'scan-a', sessionId: null, targetId: 'scan-a:chair_001:lod', label: 'chair', confidence: 0.9, worldPos: at(0),
  }], '2026-01-01T00:00:00Z')
  const second = runThingCorrespondence({ worldId: 'w', things: first.things, thingObservations: first.observations }, [{
    scanId: 'scan-b', sessionId: null, targetId: 'scan-b:chair_001:lod', label: 'Gran\'s reading seat', aiLabel: 'chair', confidence: 0.8, worldPos: at(0.2),
  }], '2026-01-02T00:00:00Z')
  assertEquals(second.things.length, 1, 'one Thing, not a new kind of thing for the relabel')
  const sighting = second.observations.find((o) => o.scanId === 'scan-b')!
  assertEquals(sighting.label, 'Gran\'s reading seat')
  assertEquals(sighting.canonicalLabel, 'chair')
})

test('observations keep their description and facts, and the Thing takes the merge of them', () => {
  const result = runThingCorrespondence({ worldId: 'w', things: [], thingObservations: [] }, [
    {
      scanId: 'scan-a', sessionId: null, targetId: 'a:sofa', label: 'sofa', confidence: 0.6, worldPos: at(0), observedAt: '2026-01-01T00:00:00Z',
      description: 'grey sofa', facts: { colors: ['grey'], massG: 40000, lengthMm: 2000 }, factSources: { colors: 'vision', massG: 'vision', lengthMm: 'vision' },
    },
    {
      scanId: 'scan-b', sessionId: null, targetId: 'b:sofa', label: 'sofa', confidence: 0.9, worldPos: at(0.1), observedAt: '2026-01-02T00:00:00Z',
      description: 'grey fabric sofa, three seats', facts: { colors: ['charcoal'], lengthMm: 2150 }, factSources: { colors: 'vision', lengthMm: 'measured' },
    },
    {
      scanId: 'scan-c', sessionId: null, targetId: 'c:sofa', label: 'sofa', confidence: 0.95, worldPos: at(0.05), observedAt: '2026-01-03T00:00:00Z',
      facts: { lengthMm: 1800, name: 'couch' }, factSources: { lengthMm: 'vision', name: 'user' },
    },
  ], '2026-01-03T00:00:00Z')
  assertEquals(result.things.length, 1)
  const thing = result.things[0]!
  assertEquals(thing.facts, { colors: ['charcoal'], massG: 40000, lengthMm: 2150, name: 'couch' })
  assertEquals(thing.factSources, { colors: 'vision', massG: 'vision', lengthMm: 'measured', name: 'user' })
  assertEquals(thing.description, 'grey fabric sofa, three seats', 'the most confident observation that has one')
  const sighting = result.observations.find((o) => o.scanId === 'scan-a')!
  assertEquals(sighting.description, 'grey sofa')
  assertEquals(sighting.facts, { colors: ['grey'], massG: 40000, lengthMm: 2000 })
})

test('mergeThingFacts: at equal rank the more confident observation wins, and a later one at equal confidence', () => {
  const obs = (observationId: string, confidence: number, observedAt: string, massG: number) => ({
    observationId, confidence, observedAt, facts: { massG }, factSources: { massG: 'vision' as const },
  })
  assertEquals(mergeThingFacts([obs('o1', 0.9, '2026-01-01', 10), obs('o2', 0.5, '2026-01-02', 20)])!.facts.massG, 10)
  assertEquals(mergeThingFacts([obs('o1', 0.7, '2026-01-01', 10), obs('o2', 0.7, '2026-01-02', 20)])!.facts.massG, 20)
  assertEquals(mergeThingFacts([{ observationId: 'o', confidence: 1, observedAt: null }]), undefined, 'no facts: none')
})

test('a person\'s facts survive a re-run: on the sighting when the sidecar no longer has them, and on the Thing', () => {
  const observation: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-1', scanId: 'scan-a', sessionId: null, targetId: 'a:lamp', label: 'lamp',
    canonicalLabel: 'lamp', confidence: 0.8, worldPos: at(0), observedAt: null, origin: 'matcher',
    facts: { name: 'reading lamp', massG: 3000 }, factSources: { name: 'user', massG: 'vision' },
  }
  const thing: Thing = {
    thingId: 'thing-1', worldId: 'w', canonicalLabel: 'lamp', representativeTargetId: 'a:lamp', position: at(0),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'], createdAt: '', updatedAt: '', origin: 'matcher',
    facts: { name: 'reading lamp', brand: 'Anglepoise' }, factSources: { name: 'user', brand: 'user' },
  }
  const result = runThingCorrespondence({ worldId: 'w', things: [thing], thingObservations: [observation] }, [{
    scanId: 'scan-a', sessionId: null, targetId: 'a:lamp', label: 'lamp', confidence: 0.8, worldPos: at(0),
    facts: { massG: 3500 }, factSources: { massG: 'vision' },
  }])
  const sighting = result.observations[0]!
  assertEquals(sighting.observationId, 'obs-1')
  assertEquals(sighting.facts, { massG: 3500, name: 'reading lamp' })
  assertEquals(sighting.factSources, { massG: 'vision', name: 'user' })
  assertEquals(result.things[0]!.facts, { massG: 3500, name: 'reading lamp', brand: 'Anglepoise' })
  assertEquals(result.things[0]!.factSources, { massG: 'vision', name: 'user', brand: 'user' })
})

test('a sighting with no facts and no description adds neither key', () => {
  const result = runThingCorrespondence({ worldId: 'w', things: [], thingObservations: [] }, [{
    scanId: 'scan-a', sessionId: null, targetId: 'a:plant', label: 'plant', worldPos: at(0),
  }])
  assertEquals('facts' in result.observations[0]!, false)
  assertEquals('description' in result.observations[0]!, false)
  assertEquals(result.things[0]!.facts, undefined)
  assertEquals(result.things[0]!.description, undefined)
})

// ── One scan's sightings are different objects (matching is one-to-one) ──────

const NOW = '2026-12-01T00:00:00Z'
const emptyWorld = (): { worldId: string; things: Thing[]; thingObservations: ThingObservation[] } => ({ worldId: 'w', things: [], thingObservations: [] })
const carried = (result: { things: Thing[]; observations: ThingObservation[] }) => ({ worldId: 'w', things: result.things, thingObservations: result.observations })

/** One sighting in one scan, `x` metres along the room. */
function seenAt(scanId: string, name: string, x: number, label = 'chair', observedAt = NOW) {
  return { scanId, sessionId: null, targetId: `${scanId}:${name}:lod`, label, confidence: 0.9, worldPos: at(x), observedAt }
}

test('an early repeat view reuses the later winning sighting across all six sidecar orders', () => {
  const known = runThingCorrespondence(emptyWorld(), [
    seenAt('visit-a', 'left', 0), seenAt('visit-a', 'right', .85),
  ], NOW)
  const [left, right] = known.things as [Thing, Thing]
  const repeat = seenAt('visit-b', 'left-edge', .12, 'office chair')
  const a = seenAt('visit-b', 'left', .02)
  const b = seenAt('visit-b', 'right', .86)
  for (const views of [[repeat, a, b], [repeat, b, a], [a, repeat, b], [b, repeat, a], [a, b, repeat], [b, a, repeat]]) {
    const next = runThingCorrespondence(carried(known), views, NOW)
    assertEquals(next.things.length, 2)
    const owner = (target: string) => next.observations.find(o => o.targetId === target)!.thingId
    assertEquals(owner(a.targetId), left.thingId)
    assertEquals(owner(b.targetId), right.thingId)
    assertEquals(owner(repeat.targetId), left.thingId)
    const ambiguity = next.artifacts.find(row => row.metadata.targetId === repeat.targetId)!
    assertEquals(ambiguity.metadata.candidates, [left.thingId, right.thingId])
    assertEquals(ambiguity.metadata.chosen, left.thingId)
    const replay = runThingCorrespondence(carried(next), [...views].reverse(), NOW)
    assertEquals(replay.observations.map(o => [o.observationId, o.thingId]), next.observations.map(o => [o.observationId, o.thingId]))
  }
})

test('a partial replay retains same-scan limits and leaves pinned observations intact', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenAt('same', 'left', 0)], NOW)
  first.observations[0]!.origin = 'user'
  for (const x of [.1, .55]) {
    const next = runThingCorrespondence(carried(first), [seenAt('same', 'other', x)], NOW)
    assertEquals(next.things.length, x <= THING_SAME_SCAN_RADIUS_M ? 1 : 2)
    assertEquals(next.observations.length, 2)
    assertEquals(next.observations[0], first.observations[0])
    assertEquals(next.observations[1]!.thingId === first.things[0]!.thingId, x <= THING_SAME_SCAN_RADIUS_M)
  }
})

test('preassigned sightings cannot absorb a distinct measured object even when its row comes first', () => {
  const view = (id: string, scan: string, x: number) => boxedSeen(scan, id, v3(x, 0, 0), v3(.1, .1, .1),
    { basis: 'scene-volume', label: 'cup' })
  const first = runThingCorrespondence(emptyWorld(), [view('a', 'visit-a', 0)], NOW)
  // Both sightings are within 15 cm of the original cup, but are 23 cm apart.
  const next = runThingCorrespondence(carried(first), [view('b', 'visit-b', -.13), view('a', 'visit-b', .10)], NOW)
  assertEquals(next.things.length, 2)
  assertEquals(next.observations.find(o => o.targetId === 'visit-b:a:lod')?.thingId, first.things[0]!.thingId)
  assert(next.observations.find(o => o.targetId === 'visit-b:b:lod')?.thingId !== first.things[0]!.thingId)
})

test('two chairs 0.5 m apart in one scan are two Things, not one that moved', () => {
  const result = runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 0.5)], NOW)
  assertEquals(result.things.length, 2)
  assertEquals(result.things.map((t) => t.changeKind), ['new', 'new'])
  assertEquals(result.observations.map((o) => o.thingId), result.things.map((t) => t.thingId))
})

test('four dining chairs 0.55 m apart are four Things, and a rescan keeps four', () => {
  const row = (scanId: string) => [0, 1, 2, 3].map((i) => seenAt(scanId, `chair_00${i + 1}`, i * 0.55))
  const first = runThingCorrespondence(emptyWorld(), row('scan-a'), NOW)
  assertEquals(first.things.length, 4)
  const second = runThingCorrespondence(carried(first), row('scan-b'), NOW)
  assertEquals(second.things.length, 4)
  assertEquals(second.observations.length, 8)
  assertEquals(second.things.map((t) => t.observationIds.length), [2, 2, 2, 2])
})

test('one chair seen again a few centimetres away in the same scan is still one Thing', () => {
  const result = runThingCorrespondence(emptyWorld(), [
    seenAt('scan-a', 'chair_001', 1.0),
    seenAt('scan-a', 'chair_002', 1.1),
    seenAt('scan-a', 'office_chair_003', 1.05, 'office chair'),
  ], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0]!.observationIds.length, 3)
})

test('a sighting between two known chairs goes to the nearer one, and no rescan makes another Thing', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 1.0)], NOW)
  assertEquals(first.things.length, 2)
  let world = carried(first)
  for (const scanId of ['scan-b', 'scan-c', 'scan-d']) {
    const result = runThingCorrespondence(world, [seenAt(scanId, 'chair_001', 0.4)], NOW)
    assertEquals(result.things.length, 2, `${scanId} made another Thing`)
    world = carried(result)
  }
  const [near, far] = first.things as [Thing, Thing]
  const scansOf = (thingId: string) => world.thingObservations.filter((o) => o.thingId === thingId).map((o) => o.scanId)
  assertEquals(scansOf(near.thingId), ['scan-a', 'scan-b', 'scan-c', 'scan-d'])
  assertEquals(scansOf(far.thingId), ['scan-a'])
})

test('an ambiguous sighting is still reported, nearest candidate first, with the Thing it was given to', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 1.0)], NOW)
  const result = runThingCorrespondence(carried(first), [seenAt('scan-b', 'chair_001', 0.6)], NOW)
  const flagged = result.artifacts.filter((a) => a.type === 'thing-ambiguity')
  assertEquals(flagged.length, 1)
  const [near, far] = first.things as [Thing, Thing]
  assertEquals(flagged[0]!.metadata['candidates'], [far.thingId, near.thingId])
  assertEquals(flagged[0]!.metadata['chosen'], far.thingId)
  assertEquals(result.things.length, 2)
})

test('two sightings of one scan never share a Thing beyond the capture\'s merge radius, a known Thing included', () => {
  // A known chair at 0. This scan sees two chairs, 0.1 m and 0.7 m from it and 0.6 m apart: both are inside the
  // match radius of the known one, and only the nearer is it.
  const first = runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0)], NOW)
  const result = runThingCorrespondence(carried(first), [seenAt('scan-b', 'chair_001', 0.1), seenAt('scan-b', 'chair_002', 0.7)], NOW)
  assertEquals(result.things.length, 2)
  const known = first.things[0]!
  assertEquals(
    result.observations.filter((o) => o.thingId === known.thingId).map((o) => o.targetId),
    ['scan-a:chair_001:lod', 'scan-b:chair_001:lod'],
  )
})

test('a pair of chairs an older run fused is split on the next run, each sighting keeping its id', () => {
  // What the old matcher stored for two chairs 0.5 m apart in one scan: one Thing holding both sightings.
  const thing: Thing = {
    thingId: 'thing-fused', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: 'scan-a:chair_001:lod', position: at(0),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1', 'obs-2'], createdAt: NOW, updatedAt: NOW,
    origin: 'matcher', changeKind: 'moved',
  }
  const sighting = (observationId: string, name: string, x: number): ThingObservation => ({
    observationId, thingId: 'thing-fused', scanId: 'scan-a', sessionId: null, targetId: `scan-a:${name}:lod`, label: 'chair',
    canonicalLabel: 'chair', confidence: 0.9, worldPos: at(x), observedAt: NOW, origin: 'matcher',
  })
  const stored = { worldId: 'w', things: [thing], thingObservations: [sighting('obs-1', 'chair_001', 0), sighting('obs-2', 'chair_002', 0.5)] }
  const result = runThingCorrespondence(stored, [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 0.5)], NOW)
  assertEquals(result.things.length, 2)
  assertEquals(result.observations.map((o) => o.observationId), ['obs-1', 'obs-2'])
  assertEquals(new Set(result.observations.map((o) => o.thingId)).size, 2)
  const kept = result.things.find((t) => t.thingId === 'thing-fused')!
  assertEquals(kept.observationIds, ['obs-1'])
  const other = result.things.find((t) => t.thingId !== 'thing-fused')!
  assertEquals(other.observationIds, ['obs-2'])
})

test('a second run over the same scans changes no identity', () => {
  const row = (scanId: string) => [0, 1, 2, 3].map((i) => seenAt(scanId, `chair_00${i + 1}`, i * 0.55))
  const first = runThingCorrespondence(emptyWorld(), [...row('scan-a'), ...row('scan-b')], NOW)
  const again = runThingCorrespondence(carried(first), [...row('scan-a'), ...row('scan-b')], NOW)
  assertEquals(again.things.map((t) => t.thingId), first.things.map((t) => t.thingId))
  assertEquals(again.observations.map((o) => [o.observationId, o.thingId]), first.observations.map((o) => [o.observationId, o.thingId]))
})

/** What an older run stored for two chairs of one scan 0.5 m apart: one Thing holding both sightings. */
function fusedPair(overrides: { representativeTargetId?: string; secondOrigin?: 'matcher' | 'user' } = {}) {
  const thing: Thing = {
    thingId: 'thing-fused', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: overrides.representativeTargetId ?? 'scan-a:chair_001:lod',
    position: at(0), firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1', 'obs-2'], createdAt: NOW, updatedAt: NOW,
    origin: 'matcher', changeKind: 'moved',
  }
  const sighting = (observationId: string, name: string, x: number, origin: 'matcher' | 'user'): ThingObservation => ({
    observationId, thingId: 'thing-fused', scanId: 'scan-a', sessionId: null, targetId: `scan-a:${name}:lod`, label: 'chair',
    canonicalLabel: 'chair', confidence: 0.9, worldPos: at(x), observedAt: NOW, origin,
  })
  return {
    worldId: 'w',
    things: [thing],
    thingObservations: [sighting('obs-1', 'chair_001', 0, 'matcher'), sighting('obs-2', 'chair_002', 0.5, overrides.secondOrigin ?? 'matcher')],
  }
}

test('splitting a fused pair leaves the sighting the Thing began with on it, whatever order the sidecar lists them in', () => {
  const stored = fusedPair({ representativeTargetId: 'scan-a:chair_002:lod' })
  const result = runThingCorrespondence(stored, [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 0.5)], NOW)
  assertEquals(result.things.length, 2)
  assertEquals(result.things.find((t) => t.thingId === 'thing-fused')!.observationIds, ['obs-2'])
  assertEquals(result.observations.find((o) => o.observationId === 'obs-1')!.thingId === 'thing-fused', false)
})

test('a sighting a person pinned to a Thing is not split off it', () => {
  const result = runThingCorrespondence(fusedPair({ secondOrigin: 'user' }), [seenAt('scan-a', 'chair_001', 0), seenAt('scan-a', 'chair_002', 0.5)], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0]!.observationIds, ['obs-1', 'obs-2'])
})

test('the same-scan radius is the capture\'s own merge radius, and narrower than the match radius', () => {
  // src/spatial/resolver.ts imports three.js and cannot be imported here, so the figure is read from its source.
  const source = readFileSync(new URL('../../../src/spatial/resolver.ts', import.meta.url), 'utf8')
  const found = /^const DEDUP_RADIUS_M = ([0-9.]+)/m.exec(source)
  assertEquals(found !== null, true, 'DEDUP_RADIUS_M is no longer declared as `const DEDUP_RADIUS_M = <metres>` in src/spatial/resolver.ts')
  assertEquals(THING_SAME_SCAN_RADIUS_M, Number(found![1]))
  assertEquals(THING_SAME_SCAN_RADIUS_M < THING_MATCH_RADIUS_M, true)
})

// ── A Thing is where it was last seen ────────────────────────────────────────

/** One sighting with its own capture time: `day` November 2026. */
function seenOn(scanId: string, name: string, x: number, day: number, label = 'chair') {
  return seenAt(scanId, name, x, label, `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`)
}

test('a chair that drifts 0.6 m between four scans is one Thing, and it is where the last scan saw it', () => {
  // Seen at 0, 0.6, 1.2 and 1.8 m, the Thing used to stay at 0, so the third sighting, 1.2 m from it, became a second chair.
  let world = emptyWorld()
  const positions: number[] = []
  for (const [i, scanId] of ['scan-a', 'scan-b', 'scan-c', 'scan-d'].entries()) {
    const result = runThingCorrespondence(world, [seenOn(scanId, 'chair_001', i * 0.6, 10 + i)], NOW)
    assertEquals(result.things.length, 1, `${scanId} made another Thing`)
    positions.push(result.things[0]!.position.x)
    world = carried(result)
  }
  assertEquals(positions.map((x) => Math.round(x * 10) / 10), [0, 0.6, 1.2, 1.8])
  assertEquals(world.things[0]!.lastSeenScanId, 'scan-d')
  assertEquals(world.things[0]!.firstSeenScanId, 'scan-a')
  assertEquals(world.things[0]!.changeKind, 'moved')
})

test('a sighting that moved between runs moves its Thing, and a run over the same sightings moves nothing', () => {
  // Re-matching after the scan was aligned again: its only sighting is 1.5 m from where it was.
  const first = runThingCorrespondence(emptyWorld(), [seenOn('scan-a', 'chair_001', 0, 10)], NOW)
  assertEquals(first.things[0]!.position, at(0))
  const again = runThingCorrespondence(carried(first), [seenOn('scan-a', 'chair_001', 1.5, 10)], NOW)
  assertEquals(again.things.length, 1)
  assertEquals(again.things[0]!.position, at(1.5))
  assertEquals(again.observations[0]!.worldPos, at(1.5))
  const settled = runThingCorrespondence(carried(again), [seenOn('scan-a', 'chair_001', 1.5, 10)], NOW)
  assertEquals(settled.things.map((t) => [t.thingId, t.position, t.lastSeenScanId, t.changeKind]), again.things.map((t) => [t.thingId, t.position, t.lastSeenScanId, t.changeKind]))
})

test('a Thing moved less than the minimum between two scans was matched, and more was moved, from where the scan before saw it', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenOn('scan-a', 'chair_001', 0, 10)], NOW)
  const nudged = runThingCorrespondence(carried(first), [seenOn('scan-b', 'chair_001', 0.1, 11)], NOW)
  assertEquals(nudged.things[0]!.changeKind, 'matched')
  const shifted = runThingCorrespondence(carried(nudged), [seenOn('scan-c', 'chair_001', 0.5, 12)], NOW)
  assertEquals(shifted.things[0]!.changeKind, 'moved')
  assertEquals(shifted.things[0]!.position, at(0.5))
  // Not from where it was first seen, which a Thing that drifted 0.1 m a time would pass.
  const slow = runThingCorrespondence(carried(shifted), [seenOn('scan-d', 'chair_001', 0.55, 13)], NOW)
  assertEquals(slow.things[0]!.changeKind, 'matched')
})

test('scans filed newest first leave a Thing where the newest scan saw it', () => {
  const result = runThingCorrespondence(emptyWorld(), [seenOn('scan-c', 'chair_001', 1.0, 12), seenOn('scan-b', 'chair_001', 0.5, 11), seenOn('scan-a', 'chair_001', 0, 10)], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0]!.position, at(1.0))
  assertEquals(result.things[0]!.lastSeenScanId, 'scan-c')
  assertEquals(result.things[0]!.changeKind, 'moved')
})

test('a Thing the latest scan saw twice, a few centimetres apart, is in the middle of the two', () => {
  const result = runThingCorrespondence(emptyWorld(), [
    seenOn('scan-a', 'chair_001', 0, 10),
    seenOn('scan-b', 'chair_001', 0.1, 11),
    seenOn('scan-b', 'chair_002', 0.3, 11),
  ], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(Math.abs(result.things[0]!.position.x - 0.2) < 1e-9, true)
})

test('a position a person gave a Thing is not taken from its sightings', () => {
  const placed: Thing = {
    thingId: 'thing-placed', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: 'scan-a:chair_001:lod', position: at(9),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'], createdAt: NOW, updatedAt: NOW, origin: 'user',
  }
  const obs: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-placed', scanId: 'scan-a', sessionId: null, targetId: 'scan-a:chair_001:lod', label: 'chair',
    canonicalLabel: 'chair', confidence: 0.9, worldPos: at(0), observedAt: NOW, origin: 'user',
  }
  const result = runThingCorrespondence({ worldId: 'w', things: [placed], thingObservations: [obs] }, [seenAt('scan-a', 'chair_001', 0)], NOW)
  assertEquals(result.things[0]!.position, at(9))
})

test('a Thing an older run left where it was first seen is put where its latest sighting is', () => {
  const stale: Thing = {
    thingId: 'thing-stale', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: 'scan-a:chair_001:lod', position: at(0),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1', 'obs-2'], createdAt: NOW, updatedAt: NOW, origin: 'matcher', changeKind: 'new',
  }
  const sighting = (observationId: string, scanId: string, x: number, observedAt: string): ThingObservation => ({
    observationId, thingId: 'thing-stale', scanId, sessionId: null, targetId: `${scanId}:chair_001:lod`, label: 'chair',
    canonicalLabel: 'chair', confidence: 0.9, worldPos: at(x), observedAt, origin: 'matcher',
  })
  const stored = {
    worldId: 'w', things: [stale],
    thingObservations: [sighting('obs-1', 'scan-a', 0, '2026-11-10T10:00:00Z'), sighting('obs-2', 'scan-b', 0.5, '2026-11-11T10:00:00Z')],
  }
  const result = runThingCorrespondence(stored, [seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 0.5, 11)], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0]!.thingId, 'thing-stale')
  assertEquals(result.things[0]!.position, at(0.5))
  assertEquals(result.things[0]!.lastSeenScanId, 'scan-b')
})

test('a scan placed again since the last run moves its Thing, and the Thing is reported moved from where the other scan saw it', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 0.05, 11)], NOW)
  assertEquals(first.things.length, 1)
  assertEquals(first.things[0]!.changeKind, 'matched')
  // The newer scan was aligned by hand: the same chair, 1.5 m on.
  const again = runThingCorrespondence(carried(first), [seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 1.5, 11)], NOW)
  assertEquals(again.things.length, 1)
  assertEquals(again.things[0]!.position, at(1.5))
  assertEquals(again.things[0]!.changeKind, 'moved')
  assertEquals(again.things[0]!.firstSeenScanId, 'scan-a')
  assertEquals(again.things[0]!.lastSeenScanId, 'scan-b')
})

// ── A position a capture guessed is no position ──────────────────────────────

/** One sighting whose position the capture guessed (nothing was hit, so it put the object a set distance along its ray). */
const guessedAt = (scanId: string, name: string, x: number, label = 'chair') => ({ ...seenAt(scanId, name, x, label), placement: 'fallback' as const })

test('thingLikesForScan carries where each position came from, and says nothing for a detection that did not say', () => {
  const likes = thingLikesForScan({ scanId: 'scan-a', sessionId: 's', capturedAt: NOW, localToWorld: null }, [
    { label: 'chair', worldPos: at(0), objectId: 'chair_001', placement: 'fallback' },
    { label: 'sofa', worldPos: at(2), objectId: 'sofa_001', placement: 'depth' },
    { label: 'lamp', worldPos: at(4), objectId: 'lamp_001' },
  ])
  assertEquals(likes.map((like) => like.placement), ['fallback', 'depth', undefined])
  assertEquals('placement' in likes[2]!, false)
})

test('a sighting the capture guessed the position of is set aside: no Thing is made of it, and the measured ones are matched as before', () => {
  const split = withoutGuessedSightings(emptyWorld(), [seenAt('scan-a', 'sofa_001', 3, 'sofa'), guessedAt('scan-a', 'chair_001', 6), seenAt('scan-a', 'lamp_001', 9, 'lamp')], NOW)
  assertEquals(split.detections.map((d) => d.targetId), ['scan-a:sofa_001:lod', 'scan-a:lamp_001:lod'])
  assertEquals(split.droppedThingIds, [])
  const result = runThingCorrespondence({ worldId: 'w', things: split.things, thingObservations: split.observations }, split.detections, NOW)
  assertEquals(result.things.map((t) => t.canonicalLabel).sort(), ['lamp', 'sofa'])
})

test('a guess cannot join a Thing a measured sighting made, move it, or be the Thing\'s position', () => {
  const first = runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0)], NOW)
  // The next walk could not measure the chair: it guessed it 0.4 m on.
  const split = withoutGuessedSightings(carried(first), [guessedAt('scan-b', 'chair_001', 0.4)], NOW)
  const result = runThingCorrespondence({ worldId: 'w', things: split.things, thingObservations: split.observations }, split.detections, NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.observations.length, 1)
  assertEquals(result.things[0]!.position, at(0))
  assertEquals(result.things[0]!.lastSeenScanId, 'scan-a')
})

test('a sighting an earlier run filed that this run\'s scan says was a guess is taken out, with the Thing only it held', () => {
  // What a world made before the placement was read looks like: the guess filed as a Thing, and as a second sighting of another.
  const filed = runThingCorrespondence(emptyWorld(), [
    seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 0.3, 11), seenOn('scan-b', 'rug_001', 5, 11, 'rug'),
  ], NOW)
  assertEquals([filed.things.length, filed.observations.length], [2, 3])
  const split = withoutGuessedSightings(carried(filed), [
    { ...seenOn('scan-b', 'chair_001', 0.3, 11), placement: 'fallback' as const },
    { ...seenOn('scan-b', 'rug_001', 5, 11, 'rug'), placement: 'fallback' as const },
    seenOn('scan-a', 'chair_001', 0, 10),
  ], NOW)
  assertEquals(split.droppedThingIds.length, 1, 'the rug was only ever a guess')
  assertEquals(split.things.map((t) => t.canonicalLabel), ['chair'])
  assertEquals(split.observations.map((o) => o.scanId), ['scan-a'])
  // The chair is where the measured sighting put it, and was last seen in the scan that measured it.
  assertEquals([split.things[0]!.position, split.things[0]!.lastSeenScanId, split.things[0]!.observationIds.length], [at(0), 'scan-a', 1])
  assertEquals(split.detections.map((d) => d.targetId), ['scan-a:chair_001:lod'])
})

test('a Thing a person made keeps standing when the only sighting of it was a guess', () => {
  const made: Thing = {
    thingId: 'thing-made', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: 'scan-a:chair_001:lod', position: at(0),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'], createdAt: NOW, updatedAt: NOW, origin: 'user',
  }
  const sighting: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-made', scanId: 'scan-a', sessionId: null, targetId: 'scan-a:chair_001:lod', label: 'chair',
    canonicalLabel: 'chair', confidence: 0.9, worldPos: at(2), observedAt: NOW, origin: 'matcher',
  }
  const split = withoutGuessedSightings({ things: [made], thingObservations: [sighting] }, [guessedAt('scan-a', 'chair_001', 2)], NOW)
  assertEquals(split.droppedThingIds, [])
  assertEquals(split.things.map((t) => t.thingId), ['thing-made'])
  assertEquals(split.things[0]!.position, at(0), 'where the person put it')
  assertEquals(split.observations, [])
})

test('with no guess in the scans, the world and the detections come back as they went in', () => {
  const world = carried(runThingCorrespondence(emptyWorld(), [seenAt('scan-a', 'chair_001', 0)], NOW))
  const detections = [seenAt('scan-b', 'chair_001', 0.1)]
  const split = withoutGuessedSightings(world, detections, NOW)
  assertEquals(split.things === world.things, true)
  assertEquals(split.observations === world.thingObservations, true)
  assertEquals(split.detections, detections)
  assertEquals(split.droppedThingIds, [])
})

// ── The size-relative rule and the review flag (wave 21, ticket 0001) ───────────────────────────────────────
//
// A sighting that has a box is the same object as a Thing whose representative (the sighting that made it) has one when their
// centres are closer than 0.6 of the mean of the boxes' longest sides, never under 0.15 m for two measured boxes or 0.75 m
// for any other pair, or when the boxes overlap. With either box missing the rule is the fixed radius, against where the
// Thing stands, as it always was. All in metres.

const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z })
const turnedBy = (deg: number): Quat => ({ x: 0, y: Math.sin((deg * Math.PI) / 360), z: 0, w: Math.cos((deg * Math.PI) / 360) })
const oriented = (center: Vec3, size: Vec3, basis: ObjectBox['basis'] = 'bbox-at-distance', yawDeg = 0): ObjectBox => ({ center, rotation: turnedBy(yawDeg), size, basis })

/** A sighting with a box in one scan: its position is the middle of its box. `day` is the day of November 2026 its scan was captured. */
function boxedSeen(scanId: string, name: string, center: Vec3, size: Vec3, extra: { label?: string; basis?: ObjectBox['basis']; confidence?: number; day?: number } = {}) {
  return {
    scanId, sessionId: null, targetId: `${scanId}:${name}:lod`, label: extra.label ?? 'sofa', confidence: extra.confidence ?? 0.9,
    worldPos: center, observedAt: `2026-11-${String(extra.day ?? 10).padStart(2, '0')}T10:00:00Z`, box: oriented(center, size, extra.basis),
  }
}

const SOFA_SIZE = v3(2.0, 0.85, 0.9)

/** A small deterministic generator, so a property test draws the same cases on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test("the rule's constants are the ticket's: 0.6 of the mean longest side, a spread limit of 1.5 sides, floors of 0.15 and 0.75 m", () => {
  assertEquals([MERGE_CENTER_FRACTION, REVIEW_SPREAD_FACTOR, THING_MOVED_MIN_M, THING_MATCH_RADIUS_M], [0.6, 1.5, 0.15, 0.75])
  assertEquals(longestSide({ size: v3(0.5, 0.9, 0.4) }), 0.9)
})

test('a desk sighting and one 0.5 m away with the same 1 m box (confidence 0.8) are one Thing, in metres', () => {
  const desk = (scanId: string, x: number, day: number) => boxedSeen(scanId, 'desk_001', v3(x, 0, 0), v3(1, 1, 1), { label: 'desk', confidence: 0.8, day })
  const result = runThingCorrespondence(emptyWorld(), [desk('scan-a', 0, 10), desk('scan-b', 0.5, 11)], NOW)
  assertEquals(result.things.length, 1)
  assertEquals(result.observations.length, 2)
})

test('two 2 m sofa sightings 1.1 m apart merge with estimated boxes, and stay two with no boxes, as before', () => {
  const sofa = (scanId: string, x: number, day: number) => boxedSeen(scanId, 'sofa_001', v3(x, 0.43, 1), SOFA_SIZE, { day })
  const withBoxes = runThingCorrespondence(emptyWorld(), [sofa('scan-a', 2.0, 10), sofa('scan-b', 3.1, 11)], NOW)
  assertEquals(withBoxes.things.length, 1, '0.6 of 2 m is 1.2 m, and 1.1 m is inside it')
  assertEquals(withBoxes.things[0]!.observationIds.length, 2)
  const bare = ({ box: _box, ...rest }: ReturnType<typeof sofa>) => rest
  const without = runThingCorrespondence(emptyWorld(), [bare(sofa('scan-a', 2.0, 10)), bare(sofa('scan-b', 3.1, 11))], NOW)
  assertEquals(without.things.length, 2, 'the fixed 0.75 m splits them')
})

test('two measured 0.5 m chairs 0.55 m apart stay two; with estimated boxes they merge, as they do today', () => {
  const chair = (scanId: string, x: number, basis: ObjectBox['basis'], day: number) => boxedSeen(scanId, 'chair_001', v3(x, 0.25, 0), v3(0.5, 0.5, 0.5), { label: 'chair', basis, day })
  const measured = runThingCorrespondence(emptyWorld(), [chair('scan-a', 0, 'scene-volume', 10), chair('scan-b', 0.55, 'scene-volume', 11)], NOW)
  assertEquals(measured.things.length, 2, 'under 0.6 x 0.5 = 0.3 m they are the same; at 0.55 m, with boxes that do not overlap, they are not')
  const estimated = runThingCorrespondence(emptyWorld(), [chair('scan-a', 0, 'bbox-at-distance', 10), chair('scan-b', 0.55, 'bbox-at-distance', 11)], NOW)
  assertEquals(estimated.things.length, 1, 'an estimated box is no nearer than the fixed 0.75 m')
  // One measured, one estimated is an estimated pair.
  const mixed = runThingCorrespondence(emptyWorld(), [chair('scan-a', 0, 'scene-mesh', 10), chair('scan-b', 0.55, 'manual', 11)], NOW)
  assertEquals(mixed.things.length, 1)
})

test('boxes that only touch are two objects, and boxes that overlap on every axis are one', () => {
  const at = (x: number, y = 0, z = 0, size = v3(1, 1, 1)) => oriented(v3(x, y, z), size, 'scene-volume')
  assertEquals(sameObjectBySize(at(0), at(1.0)), false, 'touching along x: 1.0 is not under half the sum of the sizes, which is 1.0')
  assertEquals(sameObjectBySize(at(0), at(0.99)), true, 'a hair of overlap on every axis')
  assertEquals(sameObjectBySize(at(0), at(0.99, 1.0)), false, 'overlapping on x and z but only touching on y')
  assertEquals(sameObjectBySize(at(0), at(0.5)), true, 'inside the reach of 0.6 as well')
  // A small box inside a big one's footprint, beyond the reach of their centres, is the overlap's: 1.9 m is over 0.6 x 2.25 = 1.35 m.
  assertEquals(sameObjectBySize(at(0, 0, 0, v3(4, 1, 1)), at(1.9, 0, 0, v3(0.5, 0.5, 0.5))), true)
  assertEquals(sameObjectBySize(at(0, 0, 0, v3(4, 1, 1)), at(2.3, 0, 0, v3(0.5, 0.5, 0.5))), false, 'outside both')
  // The distance is strict too: two small estimated boxes exactly the floor apart (0.75 m) are two objects, a hair under is one.
  const small = (x: number) => oriented(v3(x, 0, 0), v3(0.1, 0.1, 0.1))
  assertEquals(sameObjectBySize(small(0), small(0.75)), false)
  assertEquals(sameObjectBySize(small(0), small(0.7499)), true)
})

test("the overlap ignores rotation: a box turned any way is tested as an axis-aligned box of its own size", () => {
  const big = (yawDeg: number) => oriented(v3(0, 0, 0), v3(2, 1, 0.5), 'scene-volume', yawDeg)
  const near = oriented(v3(1.4, 0, 0.2), v3(1, 1, 1), 'scene-volume')
  for (const yawDeg of [0, 20, 45, 90, 135]) assertEquals(sameObjectBySize(big(yawDeg), near), true, `yaw ${yawDeg}`)
  const far = oriented(v3(1.6, 0, 0.2), v3(1, 1, 1), 'scene-volume')
  for (const yawDeg of [0, 45, 90]) assertEquals(sameObjectBySize(big(yawDeg), far), false, `yaw ${yawDeg}`)
})

test('the rule is symmetric, and a box that grows never un-merges a pair (random boxes)', () => {
  const next = mulberry32(5)
  const side = (): number => 0.1 + 3 * next()
  const bases: ObjectBox['basis'][] = ['scene-volume', 'scene-mesh', 'bbox-at-distance', 'manual']
  const random = (): ObjectBox => oriented(v3(3 * next(), 3 * next(), 3 * next()), v3(side(), side(), side()), bases[Math.floor(next() * bases.length)]!, 360 * next())
  const grown = (b: ObjectBox, by: number): ObjectBox => ({ ...b, size: v3(b.size.x + by, b.size.y + by, b.size.z + by) })
  let merged = 0
  for (let i = 0; i < 400; i++) {
    const a = random()
    const b = random()
    assertEquals(sameObjectBySize(a, b), sameObjectBySize(b, a), `trial ${i}`)
    if (sameObjectBySize(a, b)) {
      merged++
      assert(sameObjectBySize(grown(a, 0.4), b) && sameObjectBySize(a, grown(b, 0.4)), `trial ${i}: a bigger box un-merged them`)
    }
  }
  assert(merged > 20 && merged < 400, `the cases include both merges and splits (${merged} merged)`)
})

test('sightings do not chain: a Thing is tested on the sighting that made it, not where it has come to stand', () => {
  // A scan with two sightings, 0.7 and 1.4 m from a Thing seen earlier at 0: the nearer joins it, and 1.4 m is another, though
  // it is only 0.7 m from the one that joined.
  const first = runThingCorrespondence(emptyWorld(), [seenOn('scan-a', 'chair_001', 0, 10)], NOW)
  const second = runThingCorrespondence(carried(first), [seenOn('scan-b', 'chair_001', 0.7, 11), seenOn('scan-b', 'chair_002', 1.4, 11)], NOW)
  assertEquals(second.things.length, 2)
  assertEquals(second.things.filter((t) => t.observationIds.length === 2).length, 1)

  // With boxes, over three scans: 0.7 m is inside 0.75 m of the first sighting, and 1.4 m is not, however near the second it is.
  const view = (scanId: string, x: number, day: number) => boxedSeen(scanId, 'chair_001', v3(x, 0.5, 0), v3(1, 1, 1), { label: 'chair', day })
  const boxed = runThingCorrespondence(emptyWorld(), [view('scan-a', 0, 10), view('scan-b', 0.7, 11), view('scan-c', 1.4, 12)], NOW)
  assertEquals(boxed.things.map((t) => t.observationIds.length).sort(), [1, 2])
})

test('a sofa seen from three sides is one Thing: each view is tested on the first one', () => {
  // The middle of its box moves with what each view saw of it: 1.1 m either side of the first, 2.2 m from each other.
  const views = [['scan-a', 2.0, 10], ['scan-b', 3.1, 11], ['scan-c', 0.9, 12]] as const
  const withBoxes = runThingCorrespondence(emptyWorld(), views.map(([scanId, x, day]) => boxedSeen(scanId, 'sofa_001', v3(x, 0.43, 1), SOFA_SIZE, { day })), NOW)
  assertEquals(withBoxes.things.length, 1)
  assertEquals(withBoxes.observations.length, 3)
  assertEquals(withBoxes.things[0]!.representativeTargetId, 'scan-a:sofa_001:lod', 'the sighting that made it')
  const without = runThingCorrespondence(emptyWorld(), views.map(([scanId, x, day]) => seenOn(scanId, 'sofa_001', x, day, 'sofa')), NOW)
  assertEquals(without.things.length, 3, 'with no boxes the third is 2.2 m from where the second left it')
})

test('within a scan, boxed sightings stay anchored to the first view, including on replay', () => {
  const view = (x: number, i: number) => boxedSeen('scan-a', `sofa_${i}`, v3(x, 0.43, 1), SOFA_SIZE)
  // The last view overlaps the second but is too far from the first. It belongs to another sofa.
  const views = [0, 1.1, -1.1, 2.2].map(view)
  const first = runThingCorrespondence(emptyWorld(), views, NOW)
  assertEquals(first.things.map(t => t.observationIds.length), [3, 1])
  const again = runThingCorrespondence(carried(first), views, NOW)
  assertEquals(again.things.map(t => [t.thingId, t.observationIds]), first.things.map(t => [t.thingId, t.observationIds]))
})

test('omitting the first box from a partial pass cannot bridge two sofas', () => {
  const view = (x: number, i: number) => boxedSeen('scan-a', `sofa_${i}`, v3(x, .43, 1), SOFA_SIZE)
  const first = runThingCorrespondence(emptyWorld(), [view(0, 0), view(1.1, 1)], NOW)
  assertEquals(first.things.length, 1)
  const later = runThingCorrespondence(carried(first), [view(1.1, 1), view(2.2, 2)], NOW)
  assertEquals(later.things.map(t => t.observationIds.length), [2, 1])
  assertEquals(later.observations[0], first.observations[0])
})

test('within a scan, estimated chairs retain the capture radius and small measured objects stay distinct', () => {
  const chairs = [0, 0.55, 1.10, 1.65].map((x, i) => boxedSeen('s', `chair_${i}`, v3(x, 0.25, 0), v3(0.5, 0.5, 0.5), { label: 'chair' }))
  const cups = [0, 0.35].map((x, i) => boxedSeen('s', `cup_${i}`, v3(x, 1, 0), v3(0.2, 0.2, 0.2), { label: 'cup', basis: 'scene-mesh' }))
  assertEquals(runThingCorrespondence(emptyWorld(), chairs, NOW).things.length, 4)
  assertEquals(runThingCorrespondence(emptyWorld(), cups, NOW).things.length, 2)
})

test('adding measured boxes to a previously filed pair preserves its existing assignment', () => {
  const views = [0, 0.35].map((x, i) => boxedSeen('s', `cup_${i}`, v3(x, 1, 0), v3(0.2, 0.2, 0.2), { label: 'cup', basis: 'scene-mesh' }))
  const original = runThingCorrespondence(emptyWorld(), views.map(({ box: _box, ...view }) => view), NOW)
  assertEquals(original.things.length, 1)
  const enriched = runThingCorrespondence(carried(original), views, NOW)
  const replay = runThingCorrespondence(carried(enriched), views, NOW)
  for (const run of [enriched, replay]) {
    assertEquals(run.things.map(t => [t.thingId, t.position, t.observationIds]), original.things.map(t => [t.thingId, t.position, t.observationIds]))
    assert(run.things[0]!.review, 'keep the stored pair but flag the spread')
  }
})

test('a sighting with no box, or a Thing whose representative has none, is matched by the fixed radius against where the Thing stands', () => {
  const sofa = (scanId: string, x: number, day: number) => boxedSeen(scanId, 'sofa_001', v3(x, 0.43, 1), SOFA_SIZE, { day })
  const bare = ({ box: _box, ...rest }: ReturnType<typeof sofa>) => rest
  // A box on one side only: 1.1 m is outside 0.75 m, either way round.
  assertEquals(runThingCorrespondence(emptyWorld(), [sofa('scan-a', 2.0, 10), bare(sofa('scan-b', 3.1, 11))], NOW).things.length, 2)
  assertEquals(runThingCorrespondence(emptyWorld(), [bare(sofa('scan-a', 2.0, 10)), sofa('scan-b', 3.1, 11)], NOW).things.length, 2)
  assertEquals(runThingCorrespondence(emptyWorld(), [sofa('scan-a', 2.0, 10), bare(sofa('scan-b', 2.6, 11))], NOW).things.length, 1, '0.6 m is inside it')
})

test('thingCandidates tests each Thing on its representative\'s box when both have one, else on where it stands', () => {
  const things = [
    { canonicalLabel: 'sofa', position: v3(10, 0.4, 0), id: 'far-position, near representative' },
    { canonicalLabel: 'sofa', position: v3(0, 0.4, 0), id: 'near position, far representative' },
    { canonicalLabel: 'sofa', position: v3(0.5, 0.4, 0), id: 'no representative box' },
  ]
  const representatives = new Map<string, ObjectBox | undefined>([
    ['far-position, near representative', oriented(v3(0.4, 0.4, 0), SOFA_SIZE)],
    ['near position, far representative', oriented(v3(5, 0.4, 0), SOFA_SIZE)],
  ])
  const sighting = oriented(v3(0, 0.4, 0), SOFA_SIZE)
  const bySize = { box: sighting, representativeBox: (thing: { id: string }) => representatives.get(thing.id) }
  assertEquals(thingCandidates(things, 'sofa', v3(0, 0.4, 0), bySize).map((t) => t.id), ['far-position, near representative', 'no representative box'])
  // No box on the sighting: today's rule against where each Thing stands.
  assertEquals(thingCandidates(things, 'sofa', v3(0, 0.4, 0)).map((t) => t.id), ['near position, far representative', 'no representative box'])
})

test('a re-run over the same boxed sightings keeps every Thing and its sightings', () => {
  const sofa = (scanId: string, x: number, day: number) => boxedSeen(scanId, 'sofa_001', v3(x, 0.43, 1), SOFA_SIZE, { day })
  const sightings = [sofa('scan-a', 2.0, 10), sofa('scan-b', 3.1, 11), sofa('scan-c', 0.9, 12)]
  const once = runThingCorrespondence(emptyWorld(), sightings, NOW)
  const again = runThingCorrespondence(carried(once), sightings, NOW)
  assertEquals(again.things.map((t) => [t.thingId, t.observationIds, t.position, t.review]), once.things.map((t) => [t.thingId, t.observationIds, t.position, t.review]))
  assertEquals(again.observations.map((o) => [o.observationId, o.thingId, o.box]), once.observations.map((o) => [o.observationId, o.thingId, o.box]))
})

test('the box and the placement are stored on the observation, and an observation with neither has neither key', () => {
  const placed = { ...boxedSeen('scan-a', 'sofa_001', v3(2, 0.43, 1), SOFA_SIZE), placement: 'scene-volume' as const }
  const plain = seenAt('scan-a', 'chair_001', 0)
  const result = runThingCorrespondence(emptyWorld(), [placed, plain], NOW)
  const [sofa, chair] = ['sofa_001', 'chair_001'].map((name) => result.observations.find((o) => o.targetId === `scan-a:${name}:lod`)!)
  assertEquals(sofa!.box, placed.box)
  assertEquals(sofa!.placement, 'scene-volume')
  assertEquals(['box' in chair!, 'placement' in chair!], [false, false])
  assertEquals(result.things.some((t) => 'review' in t), false)
})

test('a detection\'s box goes through its scan\'s placement: moved, turned and scaled with it', () => {
  const placement = composeYUpTransform(v3(10, 0, -4), 90, 2)
  const local = oriented(v3(1, 0.43, 2), SOFA_SIZE, 'scene-volume', 30)
  const [like] = thingLikesForScan({ scanId: 'scan-a', sessionId: null, capturedAt: null, localToWorld: placement }, [{ label: 'sofa', worldPos: local.center, box: local, placement: 'scene-volume' }])
  const out = like!.box!
  assertEquals(out.center, transformPoint(placement, local.center))
  for (const [axis, side] of [['x', 4.0], ['y', 1.7], ['z', 1.8]] as const) assert(Math.abs(out.size[axis] - side) < 1e-9, `${axis}: ${out.size[axis]} is not ${side}`)
  assertEquals(out.basis, 'scene-volume')
  assertEquals(like!.placement, 'scene-volume')
  // The box's own x axis is where the placement's linear part takes it, with the scale divided out.
  const along = rotateVectorByQuat(out.rotation, v3(1, 0, 0))
  const own = rotateVectorByQuat(local.rotation, v3(1, 0, 0))
  const expected = v3(
    (placement[0]! * own.x + placement[4]! * own.y + placement[8]! * own.z) / 2,
    (placement[1]! * own.x + placement[5]! * own.y + placement[9]! * own.z) / 2,
    (placement[2]! * own.x + placement[6]! * own.y + placement[10]! * own.z) / 2,
  )
  for (const axis of ['x', 'y', 'z'] as const) assert(Math.abs((along as Vec3)[axis] - expected[axis]) < 1e-9, `${axis}: ${(along as Vec3)[axis]} is not ${expected[axis]}`)
  // No localToWorld: the scan's own frame, as before.
  const [same] = thingLikesForScan({ scanId: 'scan-a', sessionId: null }, [{ label: 'sofa', worldPos: local.center, box: local }])
  assertEquals(same!.box!.size, SOFA_SIZE)
})

test('a carried box agrees with moving its eight corners (random boxes and placements, full 3D turns)', () => {
  const next = mulberry32(7)
  const between = (lo: number, hi: number): number => lo + (hi - lo) * next()
  for (let trial = 0; trial < 200; trial++) {
    const half = between(0, Math.PI)
    const box: ObjectBox = {
      center: v3(between(-5, 5), between(0, 2), between(-5, 5)), rotation: { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) },
      size: v3(between(0.1, 3), between(0.1, 2), between(0.1, 3)), basis: 'bbox-at-distance',
    }
    const axis = [between(-1, 1), between(-1, 1), between(-1, 1)]
    const norm = Math.hypot(axis[0]!, axis[1]!, axis[2]!)
    const angle = between(0, 2 * Math.PI)
    const q: Quat = { x: axis[0]! * Math.sin(angle / 2) / norm, y: axis[1]! * Math.sin(angle / 2) / norm, z: axis[2]! * Math.sin(angle / 2) / norm, w: Math.cos(angle / 2) }
    const scale = between(0.5, 2)
    const { x, y, z, w } = q
    const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)]
    const matrix = [r[0]! * scale, r[1]! * scale, r[2]! * scale, 0, r[3]! * scale, r[4]! * scale, r[5]! * scale, 0, r[6]! * scale, r[7]! * scale, r[8]! * scale, 0, between(-20, 20), between(-3, 3), between(-20, 20), 1]
    const [like] = thingLikesForScan({ scanId: 's', sessionId: null, localToWorld: matrix }, [{ label: 'sofa', worldPos: box.center, box }])
    const out = like!.box!
    for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
      const offset = rotateVectorByQuat(box.rotation, v3(sx * box.size.x, sy * box.size.y, sz * box.size.z)) as Vec3
      const moved = transformPoint(matrix, v3(box.center.x + offset.x, box.center.y + offset.y, box.center.z + offset.z))
      const turned = rotateVectorByQuat(out.rotation, v3(sx * out.size.x, sy * out.size.y, sz * out.size.z)) as Vec3
      for (const axisName of ['x', 'y', 'z'] as const) {
        assert(Math.abs(out.center[axisName] + turned[axisName] - moved[axisName]) < 1e-9, `trial ${trial} corner ${sx} ${sy} ${sz} ${axisName}`)
      }
    }
  }
})

test('a box that cannot be carried is left off, and the sighting is matched as one with no box', () => {
  const box = oriented(v3(1, 0.5, 1), v3(1, 1, 1))
  const input = [{ label: 'sofa', worldPos: box.center, box }]
  const scanWith = (localToWorld: number[]) => thingLikesForScan({ scanId: 's', sessionId: null, localToWorld }, input)[0]!
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  assert(scanWith(identity).box)
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const stretched = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const broken = [...identity]
  broken[5] = Number.NaN
  // Equal axis lengths do not imply a rotation. The second unit vector here is oblique to the first.
  const shear = [1, 0, 0, 0, 0.6, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const perspective = [...identity]
  perspective[3] = 0.1
  for (const matrix of [mirror, stretched, broken, shear, perspective]) {
    const like = scanWith(matrix)
    assertEquals('box' in like, false)
  }
  // A malformed matrix is no placement at all: the scan keeps its own frame, with its box.
  assert(thingLikesForScan({ scanId: 's', sessionId: null, localToWorld: [1, 0, 0] }, input)[0]!.box)
})

test('the sidecar\'s obb reaches the matcher as the sighting\'s box, with how it was placed', () => {
  const entries = readSidecarDetections([
    { label: 'sofa', worldPos: v3(2, 0.43, 1), confidence: 0.9, placement: 'scene-volume', obb: { center: v3(2, 0.43, 1), rotation: turnedBy(0), size: SOFA_SIZE, basis: 'scene-volume' } },
    { label: 'chair', worldPos: v3(0, 0.45, 0), confidence: 0.8, placement: 'depth', obb: { center: v3(0, 0.45, 0), rotation: turnedBy(0), size: v3(0.5, 0, 0.5), basis: 'scene-volume' } },
    { label: 'lamp', worldPos: v3(1, 1, 1), confidence: 0.7 },
  ])
  const likes = thingLikesForScan({ scanId: 'scan-a', sessionId: null, capturedAt: NOW }, entries.map((e) => ({
    label: e.label, confidence: e.confidence, worldPos: e.worldPos, ...(e.obb ? { box: e.obb } : {}), ...(e.placement ? { placement: e.placement } : {}),
  })))
  assertEquals(likes[0]!.box!.size, SOFA_SIZE)
  assertEquals(likes[0]!.placement, 'scene-volume')
  assertEquals('box' in likes[1]!, false, 'a box with a side of zero is not read (readObjectBox)')
  assertEquals(likes[1]!.placement, 'depth')
  assertEquals(['box' in likes[2]!, 'placement' in likes[2]!], [false, false])
})

test('the stored job and the agent\'s in-memory pass both hand the matcher the sidecar\'s box and its placement', () => {
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const facts = readFileSync(new URL('../../../server/agent_mcp/place_facts.ts', import.meta.url), 'utf8')
  const body = (source: string, name: string): string => {
    const start = source.indexOf(`function ${name}(`)
    assert(start >= 0, `${name} is not in the source`)
    return source.slice(start, source.indexOf('\n}\n', start))
  }
  assert(body(main, 'detectionsFromMeta').includes('box: detection.obb') && body(main, 'detectionsFromMeta').includes('placement: detection.placement'), 'server/main.ts detectionsFromMeta')
  assert(body(facts, 'sightingsOf').includes('box: d.obb') && body(facts, 'sightingsOf').includes('placement: d.placement'), 'server/agent_mcp/place_facts.ts sightingsOf')
})

// ── The review flag ────────────────────────────────────────────────────────────────────────────────────────

test('review is set when the sightings spread over more than 1.5 times the representative\'s longest side, and not at the limit', () => {
  const sight = (name: string, x: number, size?: Vec3) => ({ targetId: `s:${name}:lod`, worldPos: v3(x, 0, 0), ...(size ? { box: oriented(v3(x, 0, 0), size) } : {}) })
  const thing = { representativeTargetId: 's:a:lod' }
  const near = (review: ReturnType<typeof reviewOf>, spreadM: number, limitM: number): void => {
    assert(review !== undefined, 'a review was expected')
    assertEquals(review.reason, 'member-spread')
    assert(Math.abs(review.spreadM - spreadM) < 1e-9 && Math.abs(review.limitM - limitM) < 1e-9, JSON.stringify(review))
  }
  // A 1 m box: the limit is 1.5 m.
  assertEquals(reviewOf(thing, [sight('a', 0, v3(1, 0.5, 0.5)), sight('b', 1.5, v3(1, 0.5, 0.5))]), undefined, 'exactly at the limit is within it')
  near(reviewOf(thing, [sight('a', 0, v3(1, 0.5, 0.5)), sight('b', 1.51, v3(1, 0.5, 0.5))]), 1.51, 1.5)
  // The spread is between any two, not from the representative.
  near(reviewOf(thing, [sight('a', 0, v3(1, 0.5, 0.5)), sight('b', 0.9, v3(1, 1, 1)), sight('c', -0.9, v3(1, 1, 1))]), 1.8, 1.5)
  // No box on the representative: 1.5 x 0.75 m.
  assertEquals(reviewOf(thing, [sight('a', 0), sight('b', 1.1)]), undefined)
  near(reviewOf(thing, [sight('a', 0), sight('b', 1.2)]), 1.2, 1.125)
  // The middle of a sighting's box when it has one, else its position.
  const offset = { targetId: 's:b:lod', worldPos: v3(0, 0, 0), box: oriented(v3(2, 0, 0), v3(1, 1, 1)) }
  assertEquals(reviewOf(thing, [sight('a', 0, v3(1, 1, 1)), offset])?.spreadM, 2)
  // A Thing seen once has nothing to spread, and a sighting set that names no representative falls back to the fixed radius.
  assertEquals(reviewOf(thing, [sight('a', 0, v3(1, 1, 1))]), undefined)
  assertEquals(reviewOf({ representativeTargetId: 'gone' }, [sight('a', 0, v3(5, 5, 5)), sight('b', 1.2, v3(5, 5, 5))])?.limitM, 1.125)
})

test('a chair that drifts 0.6 m between four scans is flagged for review, and unflagged when the scans that spread it go', () => {
  let world = emptyWorld()
  for (const [i, scanId] of ['scan-a', 'scan-b', 'scan-c', 'scan-d'].entries()) {
    world = carried(runThingCorrespondence(world, [seenOn(scanId, 'chair_001', i * 0.6, 10 + i)], NOW))
  }
  const [chair] = world.things
  assertEquals(world.things.length, 1)
  assertEquals(chair!.review?.reason, 'member-spread')
  assert(Math.abs(chair!.review!.spreadM - 1.8) < 1e-9 && chair!.review!.limitM === 1.125, JSON.stringify(chair!.review))
  // Nothing else about it changed: it is still one Thing, where the last scan saw it.
  assertEquals([Math.round(chair!.position.x * 10) / 10, chair!.lastSeenScanId], [1.8, 'scan-d'])

  // A run over the same sightings flags it again, the same.
  const again = runThingCorrespondence(world, ['scan-a', 'scan-b', 'scan-c', 'scan-d'].map((scanId, i) => seenOn(scanId, 'chair_001', i * 0.6, 10 + i)), NOW)
  assertEquals(again.things.map((t) => [t.thingId, t.review]), world.things.map((t) => [t.thingId, t.review]))

  // The two scans that are left are 0.6 m apart, within the limit: the flag goes with the sightings that spread it.
  const kept = pruneThingsToScans(world, new Set(['scan-a', 'scan-b']), NOW)
  assertEquals('review' in kept.things[0]!, false)

  // A flag left on a Thing whose sightings are within their limit is taken off by the next run.
  const tight = runThingCorrespondence(emptyWorld(), [seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 0.6, 11)], NOW)
  const flagged = { ...carried(tight), things: tight.things.map((t) => ({ ...t, review: { reason: 'member-spread' as const, spreadM: 9, limitM: 1 } })) }
  const cleared = runThingCorrespondence(flagged, [seenOn('scan-a', 'chair_001', 0, 10), seenOn('scan-b', 'chair_001', 0.6, 11)], NOW)
  assertEquals('review' in cleared.things[0]!, false)
})

test('a world with no boxes comes back with no box, no placement and no review on a Thing that stays within its limit', () => {
  const sightings = [seenAt('scan-a', 'sofa_001', 0, 'sofa', '2026-11-10T10:00:00Z'), seenAt('scan-b', 'sofa_001', 0.3, 'sofa', '2026-11-11T10:00:00Z'), seenAt('scan-a', 'chair_001', 3)]
  const result = runThingCorrespondence(emptyWorld(), sightings, NOW)
  for (const thing of result.things) assertEquals('review' in thing, false)
  for (const observation of result.observations) assertEquals(['box' in observation, 'placement' in observation], [false, false])
  const stored = JSON.parse(JSON.stringify(carried(result))) as ReturnType<typeof emptyWorld>
  const again = runThingCorrespondence(stored, sightings, NOW)
  assertEquals(again.things.map((t) => [t.thingId, t.observationIds, t.position]), result.things.map((t) => [t.thingId, t.observationIds, t.position]))
})
