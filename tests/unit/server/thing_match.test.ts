import { assertEquals } from './assert.ts'
import { assertThrows } from './assert.ts'
import {
  MAX_THINGS_PER_WORLD,
  mergeThingFacts,
  normalizeThingLabel,
  runThingCorrespondence,
  scansLeftOutNote,
  scanTakesPartInThingMatching,
  thingLikesForScan,
} from '../../../server/thing_match.ts'
import type { Thing, ThingObservation } from '../../../src/world/types.ts'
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
