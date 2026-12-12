import { assertEquals } from './assert.ts'
import { assertThrows } from './assert.ts'
import {
  MAX_THINGS_PER_WORLD,
  mergeThingFacts,
  normalizeThingLabel,
  runThingCorrespondence,
  guessedSightingsNote,
  isGuessedPlacement,
  scansLeftOutNote,
  scanTakesPartInThingMatching,
  THING_MATCH_RADIUS_M,
  THING_SAME_SCAN_RADIUS_M,
  thingLikesForScan,
  withoutGuessedSightings,
} from '../../../server/thing_match.ts'
import type { Thing, ThingObservation } from '../../../src/world/types.ts'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('normalizes common object synonyms', () => {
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
