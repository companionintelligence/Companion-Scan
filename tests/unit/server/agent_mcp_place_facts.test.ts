/**
 * What the agent MCP server tells an agent about a Place (server/agent_mcp/place_facts.ts): objects after repeat
 * sightings merge, floor area by the best method a scan has, seating, colours and materials.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { test } from 'node:test'

import {
  brightenFrame,
  colorName,
  countFigure,
  dominantColors,
  estimateFloorArea,
  estimateSeating,
  filterObjects,
  objectsCalled,
  labelCounts,
  objectColors,
  objectMaterials,
  type PlaceObject,
  placeObjects,
  type ScanInput,
  scanFootprintM2,
  sizeFigure,
  SQFT_PER_M2,
  walkEnds,
} from '../../../server/agent_mcp/place_facts.ts'
import { EVIDENCE_MAX, figure, METHODS, type SizeValue } from '../../../server/agent_mcp/answer_contract.ts'
import { changesSince, findObjects, placeIndex } from '../../../server/agent_mcp/place_queries.ts'
import { normalizeThingLabel, runThingCorrespondence, thingLikesForScan } from '../../../server/thing_match.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import type { EditPatch, ScanManifest, Thing, ThingObservation, WorldProject } from '../../../src/world/types.ts'

function scanManifest(overrides: Partial<ScanManifest> & Pick<ScanManifest, 'scanId'>): ScanManifest {
  return {
    projectId: null,
    sessionId: `sess-${overrides.scanId}`,
    name: overrides.scanId,
    filename: `${overrides.scanId}.glb`,
    glbUrl: `/scans/${overrides.scanId}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: '2026-11-29T21:00:00.000Z',
    pointCount: null,
    detectionCount: null,
    layerIndex: [],
    status: 'ready',
    localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    // A WebXR capture: its unit is a metre.
    scaleKind: 'metric',
    ...overrides,
  } as ScanManifest
}

/** A scan placed in the Place frame (thing matching takes part only for these). */
const placed = (scanId: string) => scanManifest({ scanId, calibrationMethod: 'two-point-ground', calibrationStatus: 'verified' })

function detection(label: string, x: number, z: number, extra: Record<string, unknown> = {}) {
  return { label, confidence: 0.8, worldPos: { x, y: 0.4, z }, placement: 'depth', ...extra }
}

const LIVING_ROOM = [
  // One chair seen three times, a few centimetres apart.
  detection('chair', 1.0, 1.0, { facts: { colors: ['Red'], materials: ['fabric', 'wood'] }, factSources: { colors: 'vision', materials: 'vision' } }),
  detection('chair', 1.1, 1.05),
  detection('office chair', 1.05, 0.95),
  // Another chair across the room.
  detection('chair', 3.0, 1.0, { facts: { colors: ['black'], materials: ['metal'] }, factSources: { colors: 'vision', materials: 'vision' } }),
  // A sofa the vision model sized at 2.4 m long.
  detection('couch', 0.0, 3.0, { description: 'red sofa', facts: { name: 'red sofa', colors: ['red'], materials: ['fabric'], lengthMm: 2400, widthMm: 900 }, factSources: { name: 'vision', colors: 'vision', materials: 'vision', lengthMm: 'vision', widthMm: 'vision' } }),
  detection('table', 2.0, 2.0, { facts: { colors: ['brown'], materials: ['wood'] }, factSources: { colors: 'vision', materials: 'vision' } }),
  // Placed by a guess, not a hit: counted apart, never as an object.
  detection('chair', 6.0, 0.0, { placement: 'fallback' }),
]

const world = (things: Thing[] = [], thingObservations: ThingObservation[] = []): Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'> =>
  ({ worldId: 'world-home', things, thingObservations })

/** A rectangle's outline on the floor: x from `left` to `right`, z from `near` to `far`. */
const rect = (left: number, right: number, near: number, far: number): Array<[number, number]> => [[left, near], [right, near], [right, far], [left, far]]

test('repeat sightings of one object merge, and a guessed position is counted apart', () => {
  const scan: ScanInput = { scan: scanManifest({ scanId: 'scan-living' }), meta: { detections: LIVING_ROOM } }
  const { objects, unplacedSightings, scansOutsidePlaceFrame, notes } = placeObjects(world(), [scan])
  assertEquals(labelCounts(objects).map((l) => [l.label, l.count.value, l.count.unit]), [['chair', 2, 'objects'], ['sofa', 1, 'objects'], ['table', 1, 'objects']])
  const chairs = objects.filter((o) => o.label === 'chair').sort((a, b) => b.sightings - a.sightings)
  assertEquals(chairs.map((c) => c.sightings), [3, 1])
  assertEquals(chairs[0]!.observations.length, 3, 'each sighting is named')
  assertEquals(chairs[0]!.colors, ['red'], 'colours are lower-cased')
  assertEquals(chairs[0]!.position.frame, 'scan', 'a scan not placed in the Place keeps its own frame')
  assertEquals(unplacedSightings, { chair: 1 })
  assertEquals(scansOutsidePlaceFrame, ['scan-living'])
  assert(notes.some((n) => n.includes('1 sighting was left out')), notes.join(' | '))
  const sofa = objects.find((o) => o.label === 'sofa')!
  assertEquals(sofa.size?.value, { length: 2.4, width: 0.9 })
  assertEquals([sofa.size?.unit, sofa.size?.basis, sofa.size?.method, sofa.size?.confidence], ['m', 'estimated', 'vision-model', 'low'])
  assertEquals(sofa.size?.evidence, sofa.observations)
  assertEquals(sofa.name, 'red sofa')
  // Placed by a depth reading: measured, a point on its surface rather than its middle.
  assertEquals([sofa.position.basis, sofa.position.method, sofa.position.confidence, sofa.position.unit], ['measured', 'depth', 'medium', 'm'])
})

test('only an unambiguous reviewed binding joins the legacy object to its scene ID', () => {
  const input = {scan:scanManifest({scanId:'scan-test'}),meta:{detections:[detection('chair',1,1,{objectId:'chair_001'})]}}
  const binding = {scanId:'scan-test',objectId:'chair_001',thingId:'thing-sg-review',label:'blue chair',revision:1}
  const match = (bindings: typeof binding[]) => placeObjects({...world(),sceneGraph:{
    bindings,revision:1,events:[],relations:[],annotations:[],
  }},[input]).objects[0]!.sceneId
  assertEquals(match([binding]),binding.thingId)
  assertEquals(match([{...binding,scanId:'other'}]),undefined)
  assertEquals(match([binding,{...binding,thingId:'other'}]),undefined)
})

test('ids stay the same from one request to the next, though the matcher runs again for each', () => {
  const scan: ScanInput = { scan: scanManifest({ scanId: 'scan-living' }), meta: { detections: LIVING_ROOM } }
  const first = placeObjects(world(), [scan]).objects
  const again = placeObjects(world(), [scan]).objects
  assertEquals(again.map((o) => [o.id, o.observations]), first.map((o) => [o.id, o.observations]))
  assert(first.every((o) => /^thing-[0-9a-f]{16}$/.test(o.id)), first.map((o) => o.id).join(' '))
  assertEquals(new Set(first.map((o) => o.id)).size, first.length)
})

/** A scan's sofa as the sidecar writes it: a position, and the box the capture estimated for it (`obb`). */
const sofaSeen = (x: number, withBox: boolean) => detection('sofa', x, 1, withBox
  ? { obb: { center: { x, y: 0.4, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 2.0, y: 0.85, z: 0.9 }, basis: 'bbox-at-distance' }, placement: 'scene-plane' }
  : {})

test('one scan of a sofa from three sides contributes one sofa to the Place count (ticket 0001)', () => {
  const scan: ScanInput = { scan: placed('scan-a'), meta: { detections: [2, 3.1, 0.9].map(x => sofaSeen(x, true)) } }
  const { objects } = placeObjects(world(), [scan])
  assertEquals(labelCounts(objects).map(line => [line.label, line.count.value]), [['sofa', 1]])
  assertEquals(objects[0]!.sightings, 3)
})

test('a sofa seen from two sides is one object when both sightings have a box, and two when they have none (ticket 0001)', () => {
  const scans = (withBox: boolean): ScanInput[] => [
    { scan: scanManifest({ ...placed('scan-a'), capturedAt: '2026-11-10T10:00:00.000Z' }), meta: { detections: [sofaSeen(2.0, withBox)] } },
    { scan: scanManifest({ ...placed('scan-b'), capturedAt: '2026-11-11T10:00:00.000Z' }), meta: { detections: [sofaSeen(3.1, withBox)] } },
  ]
  const boxed = placeObjects(world(), scans(true)).objects
  assertEquals(boxed.length, 1, '1.1 m is inside 0.6 of a 2 m box')
  assertEquals(boxed[0]!.sightings, 2)
  assertEquals(placeObjects(world(), scans(false)).objects.length, 2, 'with no box the fixed 0.75 m splits them')
  // The ids do not change from one request to the next under the new rule either.
  const again = placeObjects(world(), scans(true)).objects
  assertEquals(again.map((o) => [o.id, o.observations]), boxed.map((o) => [o.id, o.observations]))
  assert(/^thing-[0-9a-f]{16}$/.test(boxed[0]!.id), boxed[0]!.id)
})

/** A stored chair and table, the chair flagged for review (its sightings spread wider than one chair allows). */
function flaggedChair(): Pick<WorldProject, 'worldId' | 'things' | 'thingObservations'> {
  const thing = (thingId: string, label: string, extra: Partial<Thing> = {}): Thing => ({
    thingId, worldId: 'world-home', canonicalLabel: label, representativeTargetId: `scan-a:${label}_001:lod`, position: { x: 1, y: 0.4, z: 2 },
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: [`obs-${thingId}`], createdAt: '2026-11-29T21:00:00.000Z', updatedAt: '2026-11-29T21:00:00.000Z',
    origin: 'matcher', ...extra,
  })
  const sighting = (thingId: string, label: string): ThingObservation => ({
    observationId: `obs-${thingId}`, thingId, scanId: 'scan-a', sessionId: 'sess-scan-a', targetId: `scan-a:${label}_001:lod`, label, canonicalLabel: label,
    confidence: 0.9, worldPos: { x: 1, y: 0.4, z: 2 }, observedAt: null, origin: 'matcher',
  })
  return world(
    [thing('thing-chair', 'chair', { review: { reason: 'member-spread', spreadM: 1.8, limitM: 1.125 } }), thing('thing-table', 'table')],
    [sighting('thing-chair', 'chair'), sighting('thing-table', 'table')],
  )
}

test('an object that needs review says so, and a count that includes it is low confidence (ticket 0001)', () => {
  const a: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('lamp', 5, 5)] } }
  const { objects, notes } = placeObjects(flaggedChair(), [a])
  assertEquals(objects.map((o) => [o.label, o.needsReview]).sort(), [['chair', true], ['table', false]])
  const [chair, table] = [objects.find((o) => o.label === 'chair')!, objects.find((o) => o.label === 'table')!]
  assertEquals([countFigure([chair]).confidence, countFigure([table]).confidence], ['low', 'medium'])
  assertEquals(countFigure(objects).confidence, 'low', 'one object that needs review makes the count of them all low')
  assertEquals(labelCounts(objects).map((l) => [l.label, l.count.confidence]), [['chair', 'low'], ['table', 'medium']])
  assertEquals(countFigure(objects).value, 2, 'it is still counted: the flag only says how far to trust the count')
  assert(notes.some((n) => n.startsWith('1 object needs review: its sightings are spread wider than its size allows')), notes.join(' | '))
  // Seats go by the same count.
  assertEquals(estimateSeating(objects).seats.confidence, 'low')
  // find_object lists it with the flag.
  assertEquals(findObjects(placeObjects(flaggedChair(), [a]).things, 'chair', placeIndex([a], [])).map((found) => [found.label, found.needsReview]), [['chair', true]])
  assertEquals(findObjects(placeObjects(flaggedChair(), [a]).things, 'table', placeIndex([a], [])).map((found) => [found.label, found.needsReview]), [['table', false]])
})

test('objects of a world with no flag do not need review, and the count keeps its confidence', () => {
  const scan: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('chair', 1, 1)] } }
  const { objects, notes } = placeObjects(world(), [scan])
  assertEquals(objects.map((o) => o.needsReview), [false])
  assertEquals(countFigure(objects).confidence, 'medium')
  assert(!notes.some((n) => n.includes('needs review') || n.includes('need review')), notes.join(' | '))
})

test("the merge note states the rule by size, and the count's method says how objects were merged (ticket 0001)", () => {
  const scan: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('chair', 1, 1)] } }
  const note = placeObjects(world(), [scan]).notes.find((n) => n.startsWith('Objects come from a small vision model'))
  assert(note !== undefined)
  assert(note.includes("within 0.6 of their boxes' mean longest side (at least 0.75 m for an estimated box) or their boxes overlap, and within 0.75 m when either has no box"), note)
  assert(note.includes('Within one scan, the estimated floor and the fallback radius are 0.4 m'), note)
  assert(!note.includes('merge only within 0.75 m'), note)
  assertEquals(METHODS['thing-count'], 'objects after repeat sightings of one kind were merged, by size or overlapping boxes')
})

test('two scans outside the Place frame are counted on their own, and the answer says so', () => {
  const a: ScanInput = { scan: scanManifest({ scanId: 'scan-a' }), meta: { detections: [detection('chair', 0, 0)] } }
  const b: ScanInput = { scan: scanManifest({ scanId: 'scan-b' }), meta: { detections: [detection('chair', 0, 0)] } }
  const { objects, notes } = placeObjects(world(), [a, b])
  assertEquals(objects.length, 2)
  assert(notes.some((n) => n.includes('counted twice')), notes.join(' | '))
})

test('scans placed in the Place are matched together, through their placement', () => {
  const shifted = { ...placed('scan-b'), localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.2, 0, 0, 1] }
  const a: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('chair', 1.0, 1.0)] } }
  const b: ScanInput = { scan: shifted, meta: { detections: [detection('chair', 0.9, 1.0)] } }
  const { objects } = placeObjects(world(), [a, b])
  assertEquals(objects.length, 1, 'the same chair seen by two placed scans is one object')
  assertEquals(objects[0]!.sightings, 2)
  assertEquals(objects[0]!.position.frame, 'place')
  assertEquals(objects[0]!.scanIds.sort(), ['scan-a', 'scan-b'])
})

test('objects from more than one frame may be one object counted twice, so their count is low confidence', () => {
  const a: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('chair', 1, 1)] } }
  const b: ScanInput = { scan: scanManifest({ scanId: 'scan-b' }), meta: { detections: [detection('chair', 1, 1)] } }
  const { objects, notes } = placeObjects(world(), [a, b])
  assertEquals([countFigure(objects).value, countFigure(objects).confidence], [2, 'low'])
  assertEquals(countFigure(objects.filter((o) => o.position.frame === 'place')).confidence, 'medium')
  assert(notes.some((n) => n.includes('apart from the placed ones') && n.includes('counted twice')), notes.join(' | '))
})

test("a world's stored Things stand for its placed scans", () => {
  const thing: Thing = {
    thingId: 'thing-1', worldId: 'world-home', canonicalLabel: 'sofa', representativeTargetId: 'scan-a:sofa_001:lod',
    position: { x: 1, y: 0.4, z: 2 }, firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'],
    createdAt: '2026-11-29T21:00:00.000Z', updatedAt: '2026-11-29T21:00:00.000Z', origin: 'matcher',
    facts: { colors: ['green'], materials: ['leather'] },
  }
  const obs: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-1', scanId: 'scan-a', sessionId: 'sess-scan-a', targetId: 'scan-a:sofa_001:lod',
    label: 'sofa', canonicalLabel: 'sofa', confidence: 0.9, worldPos: { x: 1, y: 0.4, z: 2 }, observedAt: null, origin: 'matcher',
  }
  const a: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('chair', 5, 5)] } }
  const { objects } = placeObjects(world([thing], [obs]), [a])
  assertEquals(objects.map((o) => [o.id, o.label, o.colors, o.position.frame, o.observations]), [['thing-1', 'sofa', ['green'], 'place', ['obs-1']]])
})

test('a stored Thing is where it was last seen, with the basis of the sighting that put it there', () => {
  const thing: Thing = {
    thingId: 'thing-1', worldId: 'world-home', canonicalLabel: 'sofa', representativeTargetId: 'scan-a:sofa_001:lod',
    // The matcher keeps a Thing where it was first seen, even when a later scan saw it moved.
    position: { x: 1, y: 0.4, z: 2 }, firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-b', observationIds: ['obs-1', 'obs-2'],
    createdAt: '2026-11-01T21:00:00.000Z', updatedAt: '2026-11-20T21:00:00.000Z', origin: 'matcher', changeKind: 'moved',
  }
  const sighting = (observationId: string, scanId: string, x: number, observedAt: string): ThingObservation => ({
    observationId, thingId: 'thing-1', scanId, sessionId: `sess-${scanId}`, targetId: `${scanId}:sofa_001:lod`,
    label: 'sofa', canonicalLabel: 'sofa', confidence: 0.9, worldPos: { x, y: 0.4, z: 2 }, observedAt, origin: 'matcher',
  })
  const a: ScanInput = { scan: { ...placed('scan-a'), capturedAt: '2026-11-01T21:00:00.000Z' }, meta: { detections: [detection('sofa', 1, 2, { objectId: 'sofa_001', placement: 'hit-test' })] } }
  const b: ScanInput = { scan: { ...placed('scan-b'), capturedAt: '2026-11-20T21:00:00.000Z' }, meta: { detections: [detection('sofa', 3, 2, { objectId: 'sofa_001', placement: 'scene-volume' })] } }
  const { objects } = placeObjects(world([thing], [sighting('obs-2', 'scan-b', 3, '2026-11-20T21:00:00.000Z'), sighting('obs-1', 'scan-a', 1, '2026-11-01T21:00:00.000Z')]), [b, a])
  const sofa = objects[0]!
  assertEquals(sofa.position.value, { x: 3, y: 0.4, z: 2 })
  assertEquals([sofa.position.basis, sofa.position.method, sofa.position.confidence, sofa.position.evidence], ['measured', 'scene-volume', 'high', ['obs-2']])
  assertEquals(sofa.observations, ['obs-1', 'obs-2'], 'oldest first')
})

test('a stored sighting whose scan no longer says how it was placed is an estimate', () => {
  const thing: Thing = {
    thingId: 'thing-1', worldId: 'world-home', canonicalLabel: 'lamp', representativeTargetId: 'scan-a:lamp_001:lod',
    position: { x: 1, y: 0.4, z: 2 }, firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'],
    createdAt: '2026-11-01T21:00:00.000Z', updatedAt: '2026-11-01T21:00:00.000Z', origin: 'matcher',
  }
  const obs: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-1', scanId: 'scan-a', sessionId: null, targetId: 'scan-a:lamp_001:lod',
    label: 'lamp', canonicalLabel: 'lamp', confidence: 0.9, worldPos: { x: 1, y: 0.4, z: 2 }, observedAt: null, origin: 'matcher',
  }
  const { objects } = placeObjects(world([thing], [obs]), [{ scan: placed('scan-a'), meta: {} }])
  assertEquals([objects[0]!.position.basis, objects[0]!.position.method, objects[0]!.position.confidence], ['estimated', 'unrecorded', 'low'])
})

test('a placed scan that no stored Thing holds yet is named, so its objects are not silently missing', () => {
  const thing: Thing = {
    thingId: 'thing-1', worldId: 'world-home', canonicalLabel: 'sofa', representativeTargetId: 'scan-a:sofa_001:lod',
    position: { x: 1, y: 0.4, z: 2 }, firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: ['obs-1'],
    createdAt: '2026-11-29T21:00:00.000Z', updatedAt: '2026-11-29T21:00:00.000Z', origin: 'matcher',
  }
  const obs: ThingObservation = {
    observationId: 'obs-1', thingId: 'thing-1', scanId: 'scan-a', sessionId: 'sess-scan-a', targetId: 'scan-a:sofa_001:lod',
    label: 'sofa', canonicalLabel: 'sofa', confidence: 0.9, worldPos: { x: 1, y: 0.4, z: 2 }, observedAt: null, origin: 'matcher',
  }
  const a: ScanInput = { scan: placed('scan-a'), meta: { detections: [detection('sofa', 1, 2)] } }
  const b: ScanInput = { scan: placed('scan-b'), meta: { detections: [detection('chair', 4, 4)] } }
  const { notes } = placeObjects(world([thing], [obs]), [a, b])
  assert(notes.some((n) => n.startsWith('1 placed scan was added after')), notes.join(' | '))
})

/** What the Understand step stores for these scans: every sidecar detection with a position, as main.ts's stored job files them. */
function understand(...inputs: ScanInput[]) {
  const result = runThingCorrespondence(world(), inputs.flatMap((input) => thingLikesForScan(input.scan, readSidecarDetections(input.meta['detections']))))
  return world(result.things, result.observations)
}

test('after the Understand step, a sighting placed by guess is still no object, and is counted apart once (F4)', () => {
  const a: ScanInput = {
    scan: { ...placed('scan-a'), capturedAt: '2026-11-10T18:00:00.000Z' },
    meta: { detections: [detection('sofa', 1, 2), detection('remote control', 6, 0, { placement: 'fallback' }), detection('person', 2, 2)] },
    cameraPath: [{ x: 0, z: 0 }, { x: 6, z: 0 }],
  }
  const stored = understand(a)
  assert(stored.things.length >= 3, 'the stored job keeps the guessed sighting and the person')
  const { objects, unplacedSightings, notes } = placeObjects(stored, [a])
  assertEquals(objects.map((o) => o.label), ['sofa'], 'as before the step: neither the guess nor the person is an object')
  assertEquals(unplacedSightings, { [normalizeThingLabel('remote control')]: 1 }, 'counted apart, and only there')
  assert(notes.some((n) => n.includes('1 sighting was left out')), notes.join(' | '))

  // Nothing is called gone for having been guessed: a later walk past the guessed spot finds no object to miss there.
  const b: ScanInput = { scan: { ...placed('scan-b'), capturedAt: '2026-11-20T18:00:00.000Z' }, meta: { detections: [detection('sofa', 1, 2)] }, cameraPath: a.cameraPath }
  const both = understand(a, b)
  const facts = placeObjects(both, [a, b])
  const changes = changesSince(facts.things, [a, b], Date.parse('2026-11-15'), placeIndex([a, b], []), facts.placementOf)
  assertEquals(changes.changes, [])
})

test('after the Understand step, a stored Thing seen once by guess and once measured is where it was measured (F4)', () => {
  const a: ScanInput = { scan: { ...placed('scan-a'), capturedAt: '2026-11-10T18:00:00.000Z' }, meta: { detections: [detection('lamp', 3, 1)] } }
  const b: ScanInput = { scan: { ...placed('scan-b'), capturedAt: '2026-11-20T18:00:00.000Z' }, meta: { detections: [detection('lamp', 3.2, 1.1, { placement: 'fallback' })] } }
  const stored = understand(a, b)
  assertEquals(stored.things.length, 1, 'the matcher merged the guess into the measured lamp')
  const { objects } = placeObjects(stored, [a, b])
  assertEquals(objects.map((o) => [o.label, o.sightings, o.scanIds, o.position.value, o.position.method]), [['lamp', 1, ['scan-a'], { x: 3, y: 0.4, z: 1 }, 'depth']])
})

test('floor area: the note gives the reason the scans are not added up, not one that does not hold (F7)', () => {
  const plan = (scanId: string, name: string, areaM2: number): ScanInput => ({ scan: { ...placed(scanId), name }, meta: {}, floorPlan: { areaM2, roomCount: 1, units: 'm' } })
  // All three placed in the Place; the hall was walked by phone, with no floor planes, so it has only its footprint.
  const hall: ScanInput = { scan: { ...placed('hall'), name: 'Hall walk' }, meta: { detections: [] }, cameraPath: Array.from({ length: 21 }, (_, i) => ({ x: i * 0.1, z: 0 })) }
  const area = estimateFloorArea([plan('living', 'Living room walk', 21), hall, plan('kitchen', 'Kitchen walk', 10.5)])
  assertEquals([area.area?.value, area.combined], [21, 'largest'])
  const note = area.notes.find((n) => n.includes('not added up'))
  assert(note !== undefined, area.notes.join(' | '))
  assert(!note.includes('not all placed'), note)
  assert(note.includes('"Living room walk"') && note.includes('"Hall walk"') && note.includes('footprint'), note)

  // Scans that are not all placed say that, and only that.
  const loose = estimateFloorArea([plan('living', 'Living room walk', 21), { ...plan('den', 'Den walk', 9), scan: scanManifest({ scanId: 'den', name: 'Den walk' }) }])
  const looseNote = loose.notes.find((n) => n.includes('not added up'))!
  assert(looseNote.includes('not all placed') && !looseNote.includes('footprint'), looseNote)
})

let seq = 0
function obj(label: string, size?: SizeValue, extra: Partial<PlaceObject> = {}): PlaceObject {
  const id = `${label}-${++seq}`
  const evidence = [`obs-${id}`]
  return {
    id, label, category: 'furniture', sightings: 1, needsReview: false, observations: evidence, scanIds: ['s'],
    position: { ...figure({ x: 0, y: 0, z: 0 }, 'm', 'measured', 'depth', 'medium', evidence), frame: 'scan' },
    colors: [], materials: [],
    ...(size ? { size: figure(size, 'm', 'estimated', 'vision-model', 'low', evidence) } : {}),
    ...extra,
  }
}

test('seating: one per chair, a sofa by its length, else 3; beds are listed apart', () => {
  const objects = [obj('chair'), obj('chair'), obj('chair'), obj('sofa', { length: 2.4, width: 0.9 }), obj('sofa'), obj('bed'), obj('table')]
  const seating = estimateSeating(objects, 30)
  assertEquals(seating.seats.value, 3 + 4 + 3)
  assertEquals([seating.seats.unit, seating.seats.basis, seating.seats.method], ['seats', 'estimated', 'seat-rule'])
  assertEquals(seating.seats.evidence.length, 5, 'the sightings of the five seating objects')
  assertEquals(seating.byType.map((l) => [l.label, l.objects.value, l.seats.value]), [['sofa', 2, 7], ['chair', 3, 3]])
  assertEquals(seating.beds.value, 1)
  assertEquals([seating.guests, seating.enough, seating.shortBy?.value], [30, 'no', 20])
  assertEquals(estimateSeating(objects, 8).enough, 'yes')
  assertEquals(estimateSeating(objects).guests, undefined, 'no guest count, no verdict')
})

test('seating: an implausible length falls back to the default', () => {
  assertEquals(estimateSeating([obj('sofa', { length: 40 })]).seats.value, 3)
  assertEquals(estimateSeating([obj('sofa', { length: 0.3 })]).seats.value, 3)
  assertEquals(estimateSeating([obj('bench', { length: 1.25 })]).seats.value, 2)
})

test('size: the weakest source among its sides is its basis', () => {
  assertEquals(sizeFigure({ lengthMm: 2000, heightMm: 800 }, { lengthMm: 'measured', heightMm: 'measured' }, ['o1'])?.basis, 'measured')
  assertEquals(sizeFigure({ lengthMm: 2000, heightMm: 800 }, { lengthMm: 'user', heightMm: 'measured' }, ['o1'])?.basis, 'user')
  const mixed = sizeFigure({ lengthMm: 2000, heightMm: 800 }, { lengthMm: 'measured', heightMm: 'vision' }, ['o1'])
  assertEquals([mixed?.basis, mixed?.method, mixed?.confidence], ['estimated', 'vision-model', 'low'])
  assertEquals(sizeFigure({ colors: ['red'] }, {}, ['o1']), undefined, 'no side, no size')
})

test('evidence lists at most EVIDENCE_MAX ids and says how many more there are', () => {
  const many = Array.from({ length: EVIDENCE_MAX + 5 }, () => obj('chair'))
  const count = countFigure(many)
  assertEquals([count.value, count.evidence.length, count.evidenceOmitted], [EVIDENCE_MAX + 5, EVIDENCE_MAX, 5])
  assertEquals(countFigure(many.slice(0, 2)).evidenceOmitted, undefined)
})

test('floor area: a floor plan wins, in m² and ft²', () => {
  const scan: ScanInput = { scan: scanManifest({ scanId: 's1' }), meta: {}, floorPlan: { areaM2: 82.4, roomCount: 3, disclaimer: 'Not a survey plan.', units: 'm' } }
  const area = estimateFloorArea([scan])
  assertEquals([area.area?.value, area.area?.unit, area.area?.method, area.area?.basis, area.area?.confidence], [82.4, 'm2', 'floor-plan', 'measured', 'medium'])
  assertEquals(area.area?.converted, { value: Math.round(82.4 * SQFT_PER_M2), unit: 'ft2' })
  assertEquals([area.area?.evidence, area.combined], [['s1'], 'one-scan'])
  assert(area.notes.includes('Not a survey plan.'))
})

test("floor area: a plan's units decide its basis, and a plan in the point cloud's units is no area", () => {
  const plan = (units: 'm' | 'm-estimated' | 'session' | 'cloud' | undefined): ScanInput =>
    ({ scan: scanManifest({ scanId: 's1', name: 'Den' }), meta: {}, floorPlan: { areaM2: 20, roomCount: 1, ...(units ? { units } : {}) } })
  assertEquals([estimateFloorArea([plan('m-estimated')]).area?.basis, estimateFloorArea([plan('m-estimated')]).area?.confidence], ['estimated', 'medium'])
  const session = estimateFloorArea([{ ...plan('session'), scan: scanManifest({ scanId: 's1', name: 'Den', scaleKind: undefined }) }])
  assertEquals([session.area?.value, session.area?.unit, session.area?.basis, session.area?.confidence, session.area?.converted], [20, 'session', 'estimated', 'low', undefined])
  assert(session.notes.some((n) => n.startsWith('"Den" records no unit known to be a metre')), session.notes.join(' | '))
  assert(estimateFloorArea([plan('session')]).notes.some((n) => n.includes('older than the scan\'s calibration')))
  const cloud = estimateFloorArea([plan('cloud')])
  assertEquals(cloud.area, null)
  assert(cloud.notes.some((n) => n.includes("point cloud's own units")), cloud.notes.join(' | '))
  assertEquals(estimateFloorArea([plan(undefined)]).area?.basis, 'estimated', 'a plan that does not say its units is not taken as measured')
})

test("floor area: the runtime's floor planes are summed", () => {
  const meta = { sceneGraph: { planes: [
    { semanticLabel: 'floor', areaM2: 20 }, { semanticLabel: 'floor', areaM2: 12.5 }, { semanticLabel: 'wall', areaM2: 9 },
  ] } }
  const area = estimateFloorArea([{ scan: scanManifest({ scanId: 's1' }), meta }])
  assertEquals([area.area?.value, area.area?.method, area.area?.basis, area.area?.confidence], [32.5, 'room-planes', 'measured', 'high'])
})

test('floor area: with only a walk, the footprint is a low-confidence figure that says what it is', () => {
  const path = Array.from({ length: 41 }, (_, i) => ({ x: i * 0.1, z: 0 }))
  const area = estimateFloorArea([{ scan: scanManifest({ scanId: 's1' }), meta: { detections: [] }, cameraPath: path }])
  assertEquals([area.area?.method, area.area?.basis, area.area?.confidence], ['scan-footprint', 'estimated', 'low'])
  // A 4 m walk with 1 m either side: about 4 × 2 plus the two half-discs at its ends (π m²).
  assertAlmostEquals(area.area!.value, 8 + Math.PI, 1.5)
  assert(area.notes.some((n) => n.startsWith('Rough')))
})

test('floor area: scans not placed together are not added up; the largest is given', () => {
  const a: ScanInput = { scan: scanManifest({ scanId: 'a', name: 'Ground floor' }), meta: {}, floorPlan: { areaM2: 60, roomCount: 4, units: 'm' } }
  const b: ScanInput = { scan: scanManifest({ scanId: 'b', name: 'Kitchen again' }), meta: {}, floorPlan: { areaM2: 15, roomCount: 1, units: 'm-estimated' } }
  const area = estimateFloorArea([a, b])
  assertEquals([area.area?.value, area.combined, area.area?.evidence], [60, 'largest', ['a']])
  assert(area.notes.some((n) => n.includes('"Ground floor"') && n.includes('not added up')))
  const together = estimateFloorArea([
    { ...a, scan: { ...placed('a') }, floorPlan: { ...a.floorPlan!, outlines: [rect(0, 10, 0, 6)] } },
    { ...b, scan: { ...placed('b') }, floorPlan: { ...b.floorPlan!, outlines: [rect(20, 25, 0, 3)] } },
  ])
  assertEquals([together.area?.value, together.combined, together.area?.method], [75, 'sum', 'sum-of-scans'], 'placed scans with plans are summed')
  assertEquals([together.area?.basis, together.area?.evidence], ['estimated', ['a', 'b']], 'the weakest part decides the basis')
  assertEquals(together.perScan.map((s) => [s.scan, s.area.value]), [['a', 60], ['b', 15]])
})

/** `localToWorld` of a scan that stands `x` metres along the Place's x axis. */
const shifted = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]

test('floor area: floor two placed scans both cover is counted once, and such a sum is not called measured (MCP-03)', () => {
  const plan = (scanId: string, outline: Array<[number, number]>, areaM2: number, x = 0): ScanInput =>
    ({ scan: { ...placed(scanId), name: scanId, localToWorld: shifted(x) }, meta: {}, floorPlan: { areaM2, roomCount: 1, units: 'm', outlines: [outline] } })
  // One 8 m by 5 m flat, scanned three times.
  const thrice = estimateFloorArea([plan('a', rect(0, 8, 0, 5), 40), plan('b', rect(0, 8, 0, 5), 40), plan('c', rect(0, 8, 0, 5), 40)])
  assertEquals([thrice.area?.value, thrice.combined, thrice.area?.method], [40, 'largest', 'floor-plan'])
  assert(thrice.notes.some((n) => n.includes('less than 1 m² of floor it does not have')), thrice.notes.join(' | '))
  // The second scan's own frame starts 6 m along the Place: 2 m by 5 m of it is floor the first has.
  const overlapping = estimateFloorArea([plan('a', rect(0, 8, 0, 5), 40), plan('b', rect(0, 6, 0, 5), 30, 6)])
  assertEquals([overlapping.area?.value, overlapping.combined, overlapping.area?.basis, overlapping.area?.confidence], [60, 'sum', 'estimated', 'low'])
  assert(overlapping.notes.some((n) => n.includes('less the 10 m²')), overlapping.notes.join(' | '))
  // Two rooms side by side add up as before, as measured as their plans.
  const apart = estimateFloorArea([plan('a', rect(0, 8, 0, 5), 40), plan('b', rect(0, 6, 0, 5), 30, 8)])
  assertEquals([apart.area?.value, apart.combined, apart.area?.basis, apart.area?.confidence], [70, 'sum', 'measured', 'medium'])
  // Without an outline there is no telling which floor a scan covers, so it is not added.
  const blind = estimateFloorArea([plan('a', rect(0, 8, 0, 5), 40), { scan: placed('b'), meta: {}, floorPlan: { areaM2: 30, roomCount: 1, units: 'm' } }])
  assertEquals([blind.area?.value, blind.combined], [40, 'largest'])
  assert(blind.notes.some((n) => n.includes('records no floor outline')), blind.notes.join(' | '))
})

test("floor area: the runtime's floor planes are compared where they stand in the Place (MCP-03)", () => {
  const scan = (scanId: string, x: number): ScanInput => ({
    scan: placed(scanId),
    meta: { sceneGraph: { planes: [{ semanticLabel: 'floor', areaM2: 12, pose: { position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, polygon: [[-2, -1.5], [2, -1.5], [2, 1.5], [-2, 1.5]] }] } },
  })
  assertEquals(estimateFloorArea([scan('a', 0), scan('b', 0)]).area?.value, 12)
  assertEquals(estimateFloorArea([scan('a', 0), scan('b', 2)]).area?.value, 18)
  assertEquals(estimateFloorArea([scan('a', 0), scan('b', 10)]).area?.value, 24)
})

test('a scan whose unit is not known to be a metre gives positions and areas in session units, never measured (OPENREALITY-01)', () => {
  const walk = Array.from({ length: 9 }, (_, i) => ({ x: i * 0.5, z: 0 }))
  const detections = [detection('sofa', 1, 1, { placement: 'hit-test' }), detection('table', 3, 1, { placement: 'hit-test' })]
  const room = (scanId: string, extra: Partial<ScanManifest>, more: Partial<ScanInput> = {}): ScanInput =>
    ({ scan: scanManifest({ scanId, ...extra }), meta: { detections }, cameraPath: walk, ...more })
  for (const scaleKind of ['arbitrary', undefined] as const) {
    const scans = [room('walk', { scaleKind })]
    const { objects, unitNotes } = placeObjects(world(), scans)
    assertEquals(objects.map((o) => [o.position.unit, o.position.basis]), [['session', 'estimated'], ['session', 'estimated']])
    const why = scaleKind === 'arbitrary' ? 'recorded that its unit is not a metre' : 'records no unit known to be a metre'
    assert(unitNotes.some((n) => n.startsWith(`"walk" ${why}`)), unitNotes.join(' | '))
    const area = estimateFloorArea(scans)
    assertEquals([area.area?.unit, area.area?.basis, area.area?.converted], ['session', 'estimated', undefined])
    assert(area.notes.some((n) => n.includes(why)), area.notes.join(' | '))
  }
  // The unit the source resolved (from the keyframes) holds over the manifest's silence, and an estimate of metres is one.
  const estimate = placeObjects(world(), [room('walk', { scaleKind: undefined }, { scaleKind: 'estimated-metric' })])
  assertEquals(estimate.objects.map((o) => [o.position.unit, o.position.basis]), [['m', 'estimated'], ['m', 'estimated']])
  assertEquals(estimate.unitNotes, [])
  // One frame takes the weakest unit of its scans, and square metres are not added to session units.
  const metric = room('phone-a', { calibrationMethod: 'two-point-ground', calibrationStatus: 'verified' })
  const responsive = room('phone-b', { calibrationMethod: 'two-point-ground', calibrationStatus: 'verified', scaleKind: 'arbitrary' })
  const together = placeObjects(world(), [metric, responsive])
  assertEquals([...new Set(together.objects.map((o) => o.position.unit))], ['session'])
  assert(together.unitNotes.some((n) => n.startsWith('The Place frame takes the weakest unit')), together.unitNotes.join(' | '))
  const area = estimateFloorArea([metric, responsive])
  assertEquals([area.combined, area.area?.unit, area.area?.evidence], ['largest', 'm2', ['phone-a']])
  assert(area.notes.some((n) => n.includes('not known to be in square metres')), area.notes.join(' | '))
})

test("a deleted scan's sightings take its facts with them, though the world's file still holds them (MCP-02)", () => {
  const walk = (scanId: string, minute: number, extra: Record<string, unknown> = {}): ScanInput => ({
    scan: { ...placed(scanId), capturedAt: `2026-11-29T21:0${minute}:00.000Z` },
    meta: { detections: [detection('lamp', 1, 1, extra)] },
  })
  const kept = walk('kept', 0)
  const gone = walk('gone', 1, { facts: { name: 'brass lamp', colors: ['gold'] }, factSources: { name: 'vision', colors: 'vision' } })
  const matched = runThingCorrespondence(
    { worldId: 'world-home', things: [], thingObservations: [] },
    [kept, gone].flatMap((input) => thingLikesForScan(input.scan, readSidecarDetections(input.meta['detections']))),
  )
  const stored = { worldId: 'world-home', things: matched.things, thingObservations: matched.observations }
  assertEquals(placeObjects(stored, [kept, gone]).objects[0]!.name, 'brass lamp')
  const [lamp] = placeObjects(stored, [kept]).objects
  assertEquals([lamp!.name, lamp!.colors, lamp!.sightings, lamp!.scanIds], [undefined, [], 1, ['kept']])
  assertEquals(placeObjects(stored, []).objects, [])
})

test('floor area: nothing to measure says so', () => {
  const area = estimateFloorArea([{ scan: scanManifest({ scanId: 's1' }), meta: {} }])
  assertEquals([area.area, area.combined], [null, 'none'])
})

test('footprint: the line of sight to a placed object counts, an object far from the walk does not', () => {
  const path = [{ x: 0, z: 0 }]
  const alone = scanFootprintM2(path, [])
  const withObject = scanFootprintM2(path, [{ x: 3, z: 0 }])
  assert(withObject > alone + 2, `${withObject} vs ${alone}`)
  assertEquals(scanFootprintM2(path, [{ x: 9, z: 0 }]), alone, 'beyond reach: probably another room')
  assertEquals(scanFootprintM2([], [{ x: 1, z: 1 }]), 0)
})

test('colours: names for common room colours', () => {
  assertEquals(colorName(250, 250, 248), 'white')
  assertEquals(colorName(118, 79, 52), 'brown')
  assertEquals(colorName(18, 18, 22), 'black')
  assertEquals(colorName(185, 45, 40), 'red')
})

test('colours: the palette of a mostly white frame with a dark brown quarter', () => {
  const pixels = new Uint8Array(100 * 3)
  for (let i = 0; i < 100; i++) {
    const [r, g, b] = i < 75 ? [246, 244, 240] : [72, 46, 30]
    pixels.set([r, g, b], i * 3)
  }
  const swatches = dominantColors(pixels, 4)
  assertEquals(swatches.map((s) => s.name), ['white', 'dark brown'])
  assertAlmostEquals(swatches[0]!.share, 0.75, 0.001)
  assertEquals(dominantColors(new Uint8Array(0)), [])
})

test('people and hands are not contents of the Place', () => {
  const scan: ScanInput = { scan: scanManifest({ scanId: 's' }), meta: { detections: [detection('hand', 0, 0, { facts: { materials: ['skin'] }, factSources: { materials: 'vision' } }), detection('person', 1, 1), detection('chair', 2, 2)] } }
  const { objects, notes } = placeObjects(world(), [scan])
  assertEquals(objects.map((o) => o.label), ['chair'])
  assert(notes.some((n) => n.startsWith('2 sightings of people or hands')), notes.join(' | '))
})

test('a dim frame is brightened before its colours are read, a bright one is left alone', () => {
  const dim = new Uint8Array([60, 50, 40, 30, 25, 20])
  const lifted = brightenFrame(dim)
  // The brighter pixel's luma is about 51, so the gain would be 4.2: capped at 3, the same for every channel.
  assertEquals([...lifted], [180, 150, 120, 90, 75, 60])
  assert(colorName(180, 150, 120) !== colorName(60, 50, 40), 'a lamp-lit wall stops reading as dark brown')
  // A warm frame lifts only until its strongest channel would clip: 200 × 1.275 = 255, so red stays the most red.
  assertEquals([...brightenFrame(new Uint8Array([200, 120, 60, 200, 120, 60]))], [255, 153, 77, 255, 153, 77])
  const bright = new Uint8Array([240, 240, 240, 200, 200, 200])
  assertEquals([...brightenFrame(bright)], [...bright])
  assertEquals(brightenFrame(new Uint8Array(0)).length, 0)
})

test('colours and materials are counted per object, with examples, and objects filter by them', () => {
  const objects = [
    obj('chair', undefined, { colors: ['red'], materials: ['fabric', 'wood'], name: 'dining chair' }),
    obj('table', undefined, { colors: ['brown'], materials: ['wood'], category: 'furniture' }),
    obj('lamp', undefined, { colors: ['black'], materials: ['metal'], category: 'lighting' }),
  ]
  assertEquals(objectMaterials(objects).map((m) => [m.value, m.objects.value]), [['wood', 2], ['fabric', 1], ['metal', 1]])
  assertEquals(objectMaterials(objects)[0]!.objects.evidence, [...objects[0]!.observations, ...objects[1]!.observations])
  assertEquals(objectMaterials(objects)[0]!.examples, ['dining chair', 'table'])
  assertEquals(objectColors(objects).byCategory['lighting']!.map((c) => c.value), ['black'])
  assertEquals(filterObjects(objects, { material: 'WOOD' }).map((o) => o.label), ['chair', 'table'])
  assertEquals(filterObjects(objects, { label: 'dining' }).map((o) => o.label), ['chair'], 'a label filter also matches the name')
  assertEquals(filterObjects(objects, { color: 'black', category: 'light' }).map((o) => o.label), ['lamp'])
})

test('a label query takes whole words or the same kind, singular or plural (OPENREALITY-02, MCP-05, OR-VERIFY-02)', () => {
  const named = (label: string, name?: string, extra: Partial<PlaceObject> = {}) => obj(label, undefined, { ...(name ? { name } : {}), ...extra })
  const objects = [
    named('bin'), named('cabinet'), named('cabinet', 'kitchen cabinet'), named('can'), named('candle'), named('mat'), named('mattress'),
    named('cup'), named('cupboard'), named('cupboard'), named('door', 'front door'), named('chair', 'outdoor chair', { colors: ['red'] }),
    named('table', 'bedside table'), named('table', 'coffee table'), named('lamp', 'table lamp'), named('bed'), named('shelf'),
    named('bookshelf'), named('sofa', 'velvet couch'), named('tv'), named('plant', 'fern in white pot'),
    named("Gran's rocker", undefined, { kind: 'chair' }),
  ]
  const count = (label: string) => filterObjects(objects, { label }).length
  const counts = (labels: string[]) => Object.fromEntries(labels.map((label) => [label, count(label)]))
  // Part of a word is not the word.
  assertEquals(counts(['bin', 'cup', 'can', 'mat', 'door', 'bed']), { bin: 1, cup: 1, can: 1, mat: 1, door: 1, bed: 1 })
  // A table lamp is a lamp, and a renamed chair is still a chair.
  assertEquals(counts(['table', 'lamp', 'chair', 'seat', 'fern']), { table: 2, lamp: 1, chair: 2, seat: 2, fern: 1 })
  assertEquals(counts(['bins', 'Cups', 'doors', 'tables', 'shelves', 'bookshelves', 'couches', 'settee', 'TVs', 'television', 'plants']),
    { bins: 1, Cups: 1, doors: 1, tables: 2, shelves: 1, bookshelves: 1, couches: 1, settee: 1, TVs: 1, television: 1, plants: 1 })
  // The other words of a label have to be there too, in its name or colours; a word that names no thing is looked for as written.
  assertEquals(counts(['front door', 'back door', 'red chairs', 'office chair', 'kitchen cabinets', 'kitchen', "gran's rocker"]),
    { 'front door': 1, 'back door': 0, 'red chairs': 1, 'office chair': 0, 'kitchen cabinets': 1, kitchen: 1, "gran's rocker": 1 })
  assertEquals(objectsCalled(objects, 'office chair').sameNoun.length, 2)
  assertEquals(count('  '), objects.length, 'a blank label filters nothing')
})

test("an object's edits in the editor hold: its ids are the editor's even after a guessed sighting, and a deleted one is gone", () => {
  // The first sighting is a guess, left out of matching; the ids still number every sighting, as the GLB's boxes do.
  const scan: ScanInput = {
    scan: scanManifest({ scanId: 'scan-den' }),
    meta: { detections: [detection('chair', 6, 0, { placement: 'fallback' }), detection('chair', 1, 1), detection('couch', 0, 3), detection('lamp', 3, 3)] },
  }
  const patches = [
    { patchId: 'p1', worldId: 'world-home', scope: 'object', scanId: 'scan-den', targetId: 'scan-den:chair_002:lod', label: 'Reading chair', createdAt: '2026-12-08T09:00:01Z' },
    { patchId: 'p2', worldId: 'world-home', scope: 'object', scanId: 'scan-den', targetId: 'scan-den:chair_002:lod', facts: { category: 'Collectibles' }, createdAt: '2026-12-08T09:00:02Z' },
    { patchId: 'p3', worldId: 'world-home', scope: 'object', scanId: 'scan-den', targetId: 'scan-den:lamp_004:lod', visible: false, createdAt: '2026-12-08T09:00:03Z' },
  ] as WorldProject['editPatches']
  const { objects, unplacedSightings } = placeObjects({ ...world(), editPatches: patches }, [scan])
  assertEquals(objects.map((o) => [o.label, o.kind, o.category, o.categorySource, o.labelSource]), [
    ['Reading chair', 'chair', 'Collectibles', 'person', 'person'],
    ['sofa', 'sofa', 'Furniture', 'suggested', 'scan'],
  ])
  assertEquals(unplacedSightings, { chair: 1 })
  assertEquals(labelCounts(objects).map((line) => [line.label, line.count.value]), [['chair', 1], ['sofa', 1]])
  assertEquals(estimateSeating(objects).byType.map((line) => [line.label, line.objects.value]), [['sofa', 1], ['chair', 1]])
  assertEquals(filterObjects(objects, { label: 'chair' }).length, 1, 'a label filter finds it by its kind too')
})

// ── What a person did, over two walks ───────────────────────────────────────

/** Two placed walks a day apart. The second walk's frame sits 5 m south of the Place's. */
function twoWalks() {
  const south = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]
  const at = { chair: [1, 1], lamp: [3, 1], dog: [1, 3], tv: [3, 3], rug: [5, 5] } as const
  const items = Object.keys(at) as Array<keyof typeof at>
  const walks = [
    { scanId: 'walk-a', capturedAt: '2026-12-08T08:00:00.000Z', localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], offsetZ: 0 },
    { scanId: 'walk-b', capturedAt: '2026-12-09T08:00:00.000Z', localToWorld: south, offsetZ: 5 },
  ]
  const scans: ScanInput[] = walks.map((walk) => ({
    scan: scanManifest({ scanId: walk.scanId, capturedAt: walk.capturedAt, localToWorld: walk.localToWorld, calibrationMethod: 'two-point-ground', calibrationStatus: 'verified' }),
    meta: { detections: items.map((item) => detection(item, at[item][0], at[item][1] - walk.offsetZ, { objectId: `${item}_001` })) },
    // Each walk goes past everything in the room.
    cameraPath: [{ x: 2, z: 2 - walk.offsetZ }, { x: 4, z: 4 - walk.offsetZ }],
  }))
  const things: Thing[] = items.map((item) => ({
    thingId: `thing-${item}`, worldId: 'world-home', canonicalLabel: item, representativeTargetId: `walk-a:${item}_001:lod`,
    position: { x: at[item][0], y: 0.4, z: at[item][1] }, firstSeenScanId: 'walk-a', lastSeenScanId: 'walk-b', observationIds: [`obs-${item}-a`, `obs-${item}-b`],
    createdAt: walks[0]!.capturedAt, updatedAt: walks[1]!.capturedAt, origin: 'matcher',
  }))
  const thingObservations: ThingObservation[] = things.flatMap((thing) => walks.map((walk) => ({
    observationId: `obs-${thing.canonicalLabel}-${walk.scanId === 'walk-a' ? 'a' : 'b'}`, thingId: thing.thingId, scanId: walk.scanId, sessionId: `sess-${walk.scanId}`,
    targetId: `${walk.scanId}:${thing.canonicalLabel}_001:lod`, label: thing.canonicalLabel, canonicalLabel: thing.canonicalLabel,
    confidence: 0.8, worldPos: thing.position, observedAt: walk.capturedAt, origin: 'matcher' as const,
  })))
  return { things, thingObservations, scans }
}

const edit = (patchId: string, targetId: string, fields: Partial<EditPatch>): EditPatch => ({
  patchId, worldId: 'world-home', scope: 'object', scanId: targetId.split(':')[0]!, targetId, createdAt: '2026-12-10T08:00:00Z', ...fields,
})

test('only visible sightings contribute to review and count confidence in stored and in-memory answers', () => {
  const chair = (id: string, x: number, side: number): ScanInput => ({
    scan: placed(id),
    meta: { detections: [detection('chair', x, 1, {
      objectId: 'chair_001', placement: 'scene-plane',
      obb: { center: { x, y: 0.4, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: side, y: side, z: side }, basis: 'bbox-at-distance' },
    })] },
  })
  const stored = (scans: ScanInput[]) => {
    const result = runThingCorrespondence(world(), scans.flatMap(({ scan, meta }) => thingLikesForScan(scan,
      readSidecarDetections(meta['detections']).map((d) => ({ ...d, box: d.obb })))))
    return world(result.things, result.observations)
  }
  const scans = [chair('walk-a', 0, 0.2), chair('walk-b', 0.6, 0.2)]
  const hideB = edit('hide-b', 'walk-b:chair_001:lod', { visible: false })
  for (const source of [world(), stored(scans)]) {
    const answer = placeObjects({ ...source, editPatches: [hideB] }, scans)
    assertEquals(answer.objects.map((o) => [o.sightings, o.needsReview]), [[1, false]])
    assertEquals(countFigure(answer.objects).confidence, 'medium')
    assertEquals(estimateSeating(answer.objects).seats.confidence, 'medium')
    assert(!answer.notes.some((note) => note.includes('needs review')))
    assertEquals(findObjects(answer.things, 'chair', placeIndex(scans, [])).map((o) => o.needsReview), [false])
    assertEquals(placeObjects(source, scans).objects.map((o) => [o.sightings, o.needsReview]), [[2, true]], 'hiding does not mutate the stored flag')
  }
  // A sidecar now marks the outlier as a guess. Its old stored observation is omitted, just like a hidden one.
  const guess = { scan: placed('walk-b'), meta: { detections: [detection('chair', 0.6, 1, { objectId: 'chair_001', placement: 'fallback' })] } }
  assertEquals(placeObjects(stored(scans), [scans[0]!, guess]).objects.map((o) => [o.sightings, o.needsReview]), [[1, false]])

  // Hiding the representative can also expose an over-merge. The first visible box is now the one that sets the limit.
  const wider = [chair('walk-first', 0, 1), ...scans]
  const hideFirst = edit('hide-first', 'walk-first:chair_001:lod', { visible: false })
  for (const source of [world(), stored(wider)]) {
    assertEquals(placeObjects(source, wider).objects.map((o) => [o.sightings, o.needsReview]), [[3, false]])
    const shown = placeObjects({ ...source, editPatches: [hideFirst] }, wider)
    assertEquals(shown.objects.map((o) => [o.sightings, o.needsReview]), [[2, true]])
    assertEquals(countFigure(shown.objects).confidence, 'low')
  }
})

test('an agent hears what a person did on any walk: the name and brand, the deletions, and where they moved it', () => {
  const { things, thingObservations, scans } = twoWalks()
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 6, 0.4, 2, 1]
  const editPatches = [
    edit('p1', 'walk-a:chair_001:lod', { label: 'Reading chair', facts: { brand: 'Ercol' } }),
    edit('p2', 'walk-a:dog_001:lod', { visible: false }),
    edit('p3', 'walk-b:dog_001:lod', { visible: false }),
    edit('p4', 'walk-b:lamp_001:lod', { visible: false }),
    edit('p5', 'walk-a:tv_001:lod', { transform: { matrix, scanPosition: { x: 6, y: 0.4, z: 2 } } }),
  ]
  const placedObjects = placeObjects({ worldId: 'world-home', things, thingObservations, editPatches }, scans)
  const byLabel = new Map(placedObjects.objects.map((object) => [object.label, object]))
  assertEquals([...byLabel.keys()].sort(), ['Reading chair', 'lamp', 'rug', 'tv'])
  assertEquals(findObjects(placedObjects.things, 'ercol chair', placeIndex(scans, [])).map((found) => found.label), ['Reading chair'])
  const lamp = byLabel.get('lamp')!
  assertEquals([lamp.sightings, lamp.observations, lamp.scanIds], [1, ['obs-lamp-a'], ['walk-a']])
  const tv = byLabel.get('tv')!
  assertEquals([tv.position.value, tv.position.basis, tv.position.method, tv.position.frame], [{ x: 6, y: 0.4, z: 2 }, 'user', 'manual', 'place'])
  // Nobody moved the rug: it is where the newest walk measured it.
  assertEquals([byLabel.get('rug')!.position.value, byLabel.get('rug')!.position.basis], [{ x: 5, y: 0.4, z: 5 }, 'measured'])
})

test('a sighting a person hid still shows that its walk saw something there: the object is not called gone or new', () => {
  const { things, thingObservations, scans } = twoWalks()
  const hidden = [edit('p1', 'walk-b:chair_001:lod', { visible: false }), edit('p2', 'walk-a:lamp_001:lod', { visible: false })]
  const placedObjects = placeObjects({ worldId: 'world-home', things, thingObservations, editPatches: hidden }, scans)
  const changes = changesSince(placedObjects.things, scans, Date.parse('2026-12-09T00:00:00Z'), placeIndex(scans, []), placedObjects.placementOf, placedObjects.scansNotMatched)
  assertEquals(changes.changes, [])
})

test('an object the capture could only guess at counts once a person has moved it to where it is', () => {
  const { scans } = twoWalks()
  const walk = { ...scans[0]!, meta: { detections: [detection('chair', 1, 1, { objectId: 'chair_001', placement: 'fallback' })] } }
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0.4, 3, 1]
  const moved = [edit('p1', 'walk-a:chair_001:lod', { transform: { matrix, scanPosition: { x: 2, y: 0.4, z: 3 } } })]
  const stored = twoWalks()
  const matched = { things: stored.things.slice(0, 1), thingObservations: stored.thingObservations.filter((o) => o.thingId === 'thing-chair' && o.scanId === 'walk-a') }
  for (const world of [{ things: [], thingObservations: [] }, matched]) {
    assertEquals(placeObjects({ worldId: 'world-home', ...world, editPatches: [] }, [walk]).objects, [])
    const [chair] = placeObjects({ worldId: 'world-home', ...world, editPatches: moved }, [walk]).objects
    assertEquals([chair!.label, chair!.position.value, chair!.position.basis], ['chair', { x: 2, y: 0.4, z: 3 }, 'user'])
  }
  // The headset moves the Thing alone, with no patch on the object: it counts just the same.
  const headset = [edit('p2', 'thing-chair', { scope: 'thing', scanId: 'walk-a', originTargetId: 'walk-a:chair_001:lod', transform: { position: { x: 4, y: 0.4, z: 1 } } })]
  const [put] = placeObjects({ worldId: 'world-home', ...matched, editPatches: headset }, [walk]).objects
  assertEquals([put!.position.value, put!.position.basis], [{ x: 4, y: 0.4, z: 1 }, 'user'])
})

/** One save of a walk, as the scanner writes it: all it has seen so far, under the camera-frame session of this save. */
function save(scanId: string, minute: number, detections: unknown[], extra: { autoSaved?: boolean; placed?: boolean } = {}): ScanInput {
  const scan = extra.placed ? placed(scanId) : scanManifest({ scanId })
  return { scan: { ...scan, capturedAt: `2026-11-29T21:${String(minute).padStart(2, '0')}:00.000Z` }, meta: { detections, autoSaved: extra.autoSaved ?? true } }
}

const chairs = (count: number, z: number) => Array.from({ length: count }, (_, i) => detection('chair', i * 1.5, z))

test('the autosaves of one walk are counted once, though each save has its own camera-frame session (MCP-04)', () => {
  const first = [...chairs(8, 0), detection('mug', 0, 9, { placement: 'fallback' }), detection('person', 1, 9)]
  const then = [...first, detection('sofa', 0, 4)]
  const saves = [save('a', 0, first), save('b', 1, then), save('c', 2, [...then, detection('lamp', 4, 4)], { autoSaved: false })]
  assertEquals([...walkEnds(saves)], [['b', 'c'], ['a', 'c']])
  const { objects, unplacedSightings, notes } = placeObjects(world(), saves)
  assertEquals(labelCounts(objects).map((l) => [l.label, l.count.value, l.count.confidence]), [['chair', 8, 'medium'], ['lamp', 1, 'medium'], ['sofa', 1, 'medium']])
  assertEquals(unplacedSightings, { mug: 1 })
  assert(notes.some((n) => n.startsWith('2 autosaves were saved again')), notes.join(' | '))
  assert(notes.some((n) => n.startsWith('1 sighting of a person')), notes.join(' | '))
  assert(!notes.some((n) => n.includes('counted twice')), notes.join(' | '))
  const seating = estimateSeating(objects, 12)
  assertEquals([seating.seats.value, seating.seatsAtLeast, seating.enough], [11, undefined, 'no'])
  // The same files with no autosave among them are three walks, as before.
  assertEquals(countFigure(placeObjects(world(), saves.map((s) => ({ ...s, meta: { ...s.meta, autoSaved: false } }))).objects).confidence, 'low')
})

test('an autosave no later save holds is counted on its own, and so is one of a save that is only placed where it is not', () => {
  // Two walks of the same room measure the same chairs a little differently: neither holds the other.
  const two = [save('a', 0, chairs(2, 0)), save('b', 1, chairs(2, 0.01))]
  assertEquals([walkEnds(two).size, placeObjects(world(), two).objects.length], [0, 4])
  // Half of a save's sightings are not most of them.
  assertEquals(walkEnds([save('a', 0, chairs(4, 0)), save('b', 1, [...chairs(2, 0), ...chairs(2, 7)])]).size, 0)
  // One camera-frame session is one walk, whatever moved in it.
  const one = two.map((s) => ({ ...s, scan: { ...s.scan, sessionId: 'sess-walk' } }))
  assertEquals([...walkEnds(one)], [['a', 'b']])
  assertEquals(placeObjects(world(), one).objects.length, 2)
})

test('an autosave that is not placed adds nothing to the placed save that holds it (MCP-04)', () => {
  const saves = [save('a', 0, chairs(2, 0)), save('b', 1, [...chairs(2, 0), detection('lamp', 4, 4)], { placed: true })]
  const { objects, notes, scansOutsidePlaceFrame } = placeObjects(world(), saves)
  assertEquals(objects.map((o) => [o.label, o.position.frame]), [['chair', 'place'], ['chair', 'place'], ['lamp', 'place']])
  assertEquals(scansOutsidePlaceFrame, ['a'])
  assert(!notes.some((n) => n.includes('not placed in this Place')), notes.join(' | '))
  // Until the Understand step has matched the save, its stored Things hold nothing it saw, so the autosave is all there is.
  const other = save('z', 0, [detection('table', 9, 9)], { placed: true, autoSaved: false })
  const stored = understand(other)
  assertEquals(placeObjects(stored, [other, ...saves]).objects.map((o) => o.label), ['chair', 'chair', 'table'])
})

test('what a person did to an earlier autosave holds for the walk it belongs to', () => {
  const found = [detection('chair', 1, 1, { objectId: 'chair_001' }), detection('lamp', 4, 4, { objectId: 'lamp_001' })]
  const saves = [save('a', 0, found), save('b', 1, found)]
  const editPatches = [edit('p1', 'a:chair_001:lod', { label: 'Reading chair' })]
  assertEquals(placeObjects({ ...world(), editPatches }, saves).objects.map((o) => [o.label, o.sightings]), [['lamp', 2], ['Reading chair', 2]])
})

test('seating: seats that walks outside the Place frame may have counted twice make the verdict unsure (MCP-04)', () => {
  const { objects } = placeObjects(world(), [save('a', 0, chairs(8, 0)), save('b', 1, chairs(8, 0.02))])
  const seating = estimateSeating(objects, 12)
  assertEquals([seating.seats.value, seating.seatsAtLeast?.value, seating.enough, seating.shortBy], [16, 8, 'unsure', undefined])
  assertEquals([estimateSeating(objects, 8).enough, estimateSeating(objects, 20).enough, estimateSeating(objects, 20).shortBy?.value], ['yes', 'no', 4])
})

test('reviewed chairs stay separate after matching and rejoin only on explicit link', () => {
  const scanId = 'scan-chairs'
  const input = {scan:scanManifest({scanId}),meta:{detections:[
    detection('chair', 1, 1, {objectId:'a',facts:{colors:['red']}}),
    detection('chair', 1.1, 1, {objectId:'b',facts:{colors:['blue']}}),
  ]}}
  const a = {scanId,objectId:'a',thingId:'thing-sg-chair-a',label:'chair',revision:1}
  const b = {...a,objectId:'b',thingId:'thing-sg-chair-b'}
  const match = (bindings:typeof a[],separated:{scanId:string,objectId:string}[]=[]) => placeObjects({...world(),sceneGraph:{
    revision:1,events:[],relations:[],annotations:[],bindings,separated,
  }},[input]).objects
  assertEquals(match([]).length,1)
  const split = match([], [{scanId,objectId:'b'}])
  assertEquals(split.map(o=>o.sightings), [1,1])
  assertEquals(split.map(o=>o.colors.join(',')).sort(),['blue','red'])
  assertEquals(match([a,b]).map(o=>o.sceneId).sort(),[a.thingId,b.thingId])
  input.meta.detections[1]!.worldPos.x = 3
  assertEquals(match([a,b]).map(o=>o.id).sort(), match([]).map(o=>o.id).sort())
  assertEquals(match([a,{...b,thingId:a.thingId}]).map(o=>[o.sightings,o.sceneId]),[[2,a.thingId]])
})
