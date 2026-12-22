/**
 * Where things are and what changed (server/agent_mcp/place_queries.ts), on a fixture Place: a living room scanned on
 * 1 and 20 November, both scans placed in the Place, and a kitchen scanned once, on a walk nowhere near the living room.
 *
 * Between the two living-room scans a lamp moved 0.5 m, a drill went (the second walk passed it without seeing it) and
 * a plant appeared (the first walk passed its spot without seeing it). The sofa stayed.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'

import { placeObjects, type ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import {
  areaAndBelow,
  areaList,
  changesSince,
  countsByArea,
  findArea,
  findObjects,
  PART_OF_A_WORD,
  inventoryByArea,
  placeIndex,
  scanArea,
  type TextFacts,
} from '../../../server/agent_mcp/place_queries.ts'
import type { PlaceArea, ScanManifest } from '../../../src/world/types.ts'

const AREAS: PlaceArea[] = [
  { areaId: 'area-home', name: 'Home', kind: 'site', parentAreaId: null },
  { areaId: 'area-ground', name: 'Ground floor', kind: 'floor', parentAreaId: 'area-home', floorId: 'floor-1' },
  { areaId: 'area-living', name: 'Living room', kind: 'room', parentAreaId: 'area-ground', floorId: 'floor-1', roomId: 'room-living' },
  { areaId: 'area-kitchen', name: 'Kitchen', kind: 'room', parentAreaId: 'area-ground', floorId: 'floor-1', roomId: 'room-kitchen' },
  { areaId: 'area-garden', name: 'Garden', kind: 'outdoor', parentAreaId: 'area-home' },
]

function placedScan(scanId: string, capturedAt: string, areaId: string | null): ScanManifest {
  return {
    scanId, projectId: 'p1', areaId, sessionId: `sess-${scanId}`, name: `${scanId} walk`, filename: `${scanId}.glb`, glbUrl: `/scans/${scanId}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, accuracyM: null, geoDistanceM: null,
    capturedAt, pointCount: null, detectionCount: null, layerIndex: [], status: 'ready',
    localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    calibrationMethod: 'two-point-ground', calibrationStatus: 'verified', scaleKind: 'metric',
  } as unknown as ScanManifest
}

const d = (label: string, x: number, y: number, z: number, placement: string, extra: Record<string, unknown> = {}) =>
  ({ label, confidence: 0.8, worldPos: { x, y, z }, placement, objectId: `${label}_${x}_${z}`.replace(/\./g, 'p'), ...extra })

/** A walk along the living room: x from 0 to 4 m at z = 0. */
const LIVING_WALK = Array.from({ length: 9 }, (_, i) => ({ x: i * 0.5, z: 0 }))

const DRILL_FACTS = {
  facts: { name: 'cordless drill', category: 'tools', brand: 'DeWalt', model: 'DCD771', condition: 'good', estimatedValue: 120, currency: 'usd', massG: 1800 },
  factSources: { name: 'vision', category: 'vision', brand: 'vision', model: 'user', condition: 'vision', estimatedValue: 'vision', currency: 'vision', massG: 'vision' },
}

const S1: ScanInput = {
  scan: placedScan('s1', '2026-11-01T18:00:00.000Z', 'area-living'),
  meta: {
    detections: [
      d('sofa', 1, 0.4, 1, 'scene-volume', { facts: { lengthMm: 2200, estimatedValue: 900, currency: 'USD' }, factSources: { lengthMm: 'measured', estimatedValue: 'user', currency: 'user' } }),
      d('lamp', 3, 1, 1, 'depth'),
      d('drill', 2, 0.5, 0.5, 'depth', DRILL_FACTS),
    ],
  },
  cameraPath: LIVING_WALK,
}
const S2: ScanInput = {
  scan: placedScan('s2', '2026-11-20T18:00:00.000Z', 'area-living'),
  meta: {
    detections: [
      d('sofa', 1, 0.4, 1, 'scene-volume'),
      d('lamp', 3.5, 1, 1, 'depth'),
      d('potted plant', 0.5, 0.3, 0.5, 'hit-test'),
    ],
  },
  cameraPath: LIVING_WALK,
}
/** The kitchen, scanned once, on a walk 20 m from the living room. */
const S3: ScanInput = {
  scan: placedScan('s3', '2026-11-21T18:00:00.000Z', null),
  meta: { roomId: 'room-kitchen', detections: [d('kettle', 21, 1, 0, 'depth', { facts: { estimatedValue: 40, currency: 'EUR' }, factSources: { estimatedValue: 'vision', currency: 'vision' } })] },
  cameraPath: [{ x: 20, z: 0 }, { x: 22, z: 0 }],
}

const SCANS = [S1, S2, S3]
const WORLD = { worldId: 'world-home', things: [], thingObservations: [] }

function place() {
  const facts = placeObjects(WORLD, SCANS)
  return { ...facts, index: placeIndex(SCANS, AREAS) }
}

test("a scan's Area: its own, else the room, else the floor it was filed under before Areas existed", () => {
  assertEquals(scanArea(S1, AREAS)?.areaId, 'area-living')
  assertEquals(scanArea(S3, AREAS)?.areaId, 'area-kitchen', 'by its roomId')
  assertEquals(scanArea({ ...S3, meta: { floorId: 'floor-1' } }, AREAS)?.areaId, 'area-ground', 'by its floorId')
  // A Place saved before Areas existed has them derived as area-<roomId> (withDerivedAreas, server/wp-a-projects.ts).
  assertEquals(scanArea({ ...S3, meta: { roomId: 'r9' } }, [{ areaId: 'area-r9', name: 'Den', kind: 'room' }])?.areaId, 'area-r9')
  assertEquals(scanArea({ ...S3, meta: {} }, AREAS), null)
  assertEquals(scanArea({ ...S1, scan: { ...S1.scan, areaId: 'area-gone' } }, AREAS), null, 'an Area that no longer exists is none')
})

test('an Area is found by its id or its name, and holds the Areas under it', () => {
  assertEquals(findArea(AREAS, 'AREA-KITCHEN')?.name, 'Kitchen')
  assertEquals(findArea(AREAS, 'living room')?.areaId, 'area-living')
  assertEquals(findArea(AREAS, 'living')?.areaId, 'area-living', 'part of its name')
  assertEquals(findArea(AREAS, 'attic'), null)
  assertEquals([...areaAndBelow(AREAS, findArea(AREAS, 'Ground floor')!)].sort(), ['area-ground', 'area-kitchen', 'area-living'])
  assertEquals(areaList(AREAS)[2], { area: 'area-living', name: 'Living room', kind: 'room', parent: 'area-ground' })
})

// A Place stored with an Area named ['Den'] is served with that Area unnamed (withTextNames, server/wp-a-projects.ts).
test('an Area with no name is listed with an empty one, while a look-up by name still finds the others', () => {
  const unnamed = { areaId: 'area-den', kind: 'room', parentAreaId: 'area-ground' } as unknown as PlaceArea
  const areas = [unnamed, ...AREAS]
  assertEquals(findArea(areas, 'kitchen')?.areaId, 'area-kitchen')
  assertEquals(findArea(areas, 'itch')?.areaId, 'area-kitchen', 'part of a name, past the unnamed Area')
  assertEquals(findArea(areas, 'area-den'), unnamed, 'by its id')
  assertEquals(findArea(areas, 'attic'), null, 'nothing is named that: the unnamed Area matches no name')
  assertEquals(areaList(areas)[0], { area: 'area-den', name: '', kind: 'room', parent: 'area-ground' })
})

test('find_object: by its label (a couch is a sofa), its brand, or every word of the question', () => {
  const { things, index } = place()
  const drill = findObjects(things, 'drill', index)
  assertEquals(drill.map((o) => [o.label, o.area?.name, o.lastSeen.scan, o.lastSeen.capturedAt, o.matchedOn]), [['drill', 'Living room', 's1', '2026-11-01T18:00:00.000Z', ['label']]])
  assertEquals([drill[0]!.position.value, drill[0]!.position.basis, drill[0]!.position.method], [{ x: 2, y: 0.5, z: 0.5 }, 'measured', 'depth'])
  assertEquals(drill[0]!.position.evidence, drill[0]!.observations)
  assertEquals(findObjects(things, 'DeWalt', index).map((o) => [o.label, o.matchedOn]), [['drill', ['brand']]])
  assertEquals(findObjects(things, 'couch', index).map((o) => o.label), ['sofa'])
  assertEquals(findObjects(things, 'cordless drill', index).map((o) => [o.label, o.matchedOn]), [['drill', ['name']]])
  assertEquals(findObjects(things, 'tools good', index).length, 0, 'condition is not searched')
  assertEquals(findObjects(things, 'kettles', index).map((o) => o.area?.name), ['Kitchen'], 'a plural finds one')
  assertEquals(findObjects(things, 'red mug', index), [])
  assertEquals(findObjects(things, '  ', index), [])
})

test('find_object: an object carries the facts inventory gives it, so its brand needs no second call, and none when it has none', () => {
  const { things, index } = place()
  const [drill] = findObjects(things, 'drill', index)
  const wanted: TextFacts = {
    brand: { value: 'DeWalt', basis: 'estimated' },
    model: { value: 'DCD771', basis: 'user' },
    condition: { value: 'good', basis: 'estimated' },
  }
  assertEquals(drill!.facts, wanted)
  assertEquals(drill!.facts, inventoryByArea(things, index, false)[0]!.objects.find((o) => o.label === 'drill')!.facts, 'the same facts, the same code')
  // The brand and the model are shown whichever way the object was found, and matchedOn says which field the question hit.
  assertEquals(findObjects(things, 'DeWalt', index).map((o) => [o.matchedOn, o.facts?.brand]), [[['brand'], wanted.brand]])
  assertEquals(findObjects(things, 'DCD771', index).map((o) => [o.matchedOn, o.facts?.model]), [[['model'], wanted.model]])
  assertEquals(findObjects(things, 'dewalt drill', index).map((o) => o.matchedOn), [['brand', 'label']])
  // Nothing but text facts: no value, weight or name of what it is called.
  assert(!/estimatedValue|massG|"mass"|"value":120|USD|1800/.test(JSON.stringify(drill)), JSON.stringify(drill))
  // An object with no such facts has no `facts` key, not an empty one.
  const [lamp] = findObjects(things, 'lamp', index)
  assertEquals(Object.hasOwn(lamp!, 'facts'), false)
  const [sofa] = findObjects(things, 'sofa', index)
  assertEquals(Object.hasOwn(sofa!, 'facts'), false, 'a sofa with a length and a value, but no text fact')
})

test('find_object: a fact that is blank is no fact, and one a person set says so', () => {
  const scans: ScanInput[] = [{
    scan: placedScan('b', '2026-11-22T18:00:00.000Z', 'area-living'),
    meta: { detections: [
      d('radio', 0, 0.4, 0, 'depth', { facts: { brand: '   ', model: '' }, factSources: { brand: 'vision', model: 'vision' } }),
      d('kettle', 2, 0.4, 0, 'depth', { facts: { subcategory: 'electric kettle', brand: 'Russell Hobbs' }, factSources: { subcategory: 'vision', brand: 'vision' } }),
    ] },
    cameraPath: LIVING_WALK,
  }]
  const editPatches = [{ patchId: 'p1', worldId: 'world-home', scope: 'object' as const, scanId: 'b', targetId: 'b:kettle_2_0:lod', facts: { brand: 'Dualit' }, createdAt: '2026-11-23T09:00:00Z' }]
  const { things } = placeObjects({ ...WORLD, editPatches }, scans)
  const index = placeIndex(scans, AREAS)
  assertEquals(Object.hasOwn(findObjects(things, 'radio', index)[0]!, 'facts'), false)
  assertEquals(findObjects(things, 'kettle', index)[0]!.facts, { subcategory: { value: 'electric kettle', basis: 'estimated' }, brand: { value: 'Dualit', basis: 'user' } })
})

test('find_object: a renamed object is still its kind, the asked-for one comes first, and part of a word is a marked last resort (OPENREALITY-03, MCP-05)', () => {
  const scans: ScanInput[] = [{
    scan: placedScan('k', '2026-11-22T18:00:00.000Z', 'area-living'),
    meta: { detections: [d('chair', 0, 0.4, 0, 'depth'), d('chair', 2, 0.4, 0, 'depth', { facts: { colors: ['red'] }, factSources: { colors: 'vision' } }), d('cupboard', 4, 0.4, 0, 'depth'), d('smartphone', 1, 0.4, 1, 'depth')] },
    cameraPath: LIVING_WALK,
  }]
  const editPatches = [{ patchId: 'p1', worldId: 'world-home', scope: 'object' as const, scanId: 'k', targetId: 'k:chair_0_0:lod', label: "Gran's rocker", createdAt: '2026-11-23T09:00:00Z' }]
  const { things } = placeObjects({ ...WORLD, editPatches }, scans)
  const index = placeIndex(scans, AREAS)
  const found = (query: string) => findObjects(things, query, index).map((o) => [o.label, o.matchedOn])
  assertEquals(found('chairs').map(([label]) => label).sort(), ["Gran's rocker", 'chair'])
  assertEquals(found("gran's rocker"), [["Gran's rocker", ['label']]])
  // The red chair is what was asked for; the other is only the same kind of thing.
  assertEquals(found('red chair').map(([label]) => label), ['chair', "Gran's rocker"])
  assertEquals(found('cup'), [], 'a cupboard is not a cup')
  assertEquals(found('phone'), [['smartphone', [`label${PART_OF_A_WORD}`]]])
})

test('find_object: where it was seen last, in the scan that saw it last', () => {
  const { things, index } = place()
  const [lamp] = findObjects(things, 'lamp', index)
  assertEquals([lamp!.lastSeen.scan, lamp!.position.value.x, lamp!.sightings], ['s2', 3.5, 2])
})

test('what changed since the 10th: the lamp moved 0.5 m, the drill went, the plant appeared', () => {
  const { things, index, placementOf } = place()
  const changes = changesSince(things, SCANS, Date.parse('2026-11-10'), index, placementOf)
  assertEquals([changes.since, changes.scansSince.map((s) => s.scan), changes.scansBefore], ['2026-11-10T00:00:00.000Z', ['s2', 's3'], 1])
  const by = Object.fromEntries(changes.changes.map((c) => [c.label, c]))
  // The label canon files a potted plant as a plant.
  assertEquals(Object.keys(by).sort(), ['drill', 'lamp', 'plant'])
  const lamp = by['lamp']!
  assertEquals([lamp.change, lamp.at.scan, lamp.movedBy?.value, lamp.movedBy?.unit, lamp.movedBy?.basis, lamp.movedBy?.method], ['moved', 's2', 0.5, 'm', 'measured', 'between-sightings'])
  assertEquals(lamp.movedBy?.evidence.length, 2, 'the sighting before and the one after')
  const drill = by['drill']!
  assertEquals([drill.change, drill.at.scan, drill.confidence, drill.area?.name], ['removed', 's2', 'low', 'Living room'])
  assertEquals(drill.evidence[1], 's2', 'the scan that walked past without seeing it')
  assertEquals([by['plant']!.change, by['plant']!.at.scan, by['plant']!.evidence[1]], ['new', 's2', 's1'])
  assert(changes.notes.some((n) => n.includes('1 object was seen for the first time in parts of the Place no earlier scan walked near')), changes.notes.join(' | '))
})

test('what changed: a thing that moved or appeared and then went is gone, and one gone before the date is no change since it (MCP-06)', () => {
  // A walk of the living room on the 25th finds only the sofa.
  const s4: ScanInput = { scan: placedScan('s4', '2026-11-25T18:00:00.000Z', 'area-living'), meta: { detections: [d('sofa', 1, 0.4, 1, 'scene-volume')] }, cameraPath: LIVING_WALK }
  const scans = [...SCANS, s4]
  const { things, placementOf } = placeObjects(WORLD, scans)
  const since = (date: string) => Object.fromEntries(changesSince(things, scans, Date.parse(date), placeIndex(scans, AREAS), placementOf).changes.map((c) => [c.label, c]))

  const tenth = since('2026-11-10')
  assertEquals(Object.keys(tenth).sort(), ['drill', 'lamp', 'plant'])
  assertEquals([tenth['lamp']!.change, tenth['lamp']!.at.scan, tenth['lamp']!.movedBy?.value, tenth['lamp']!.evidence.length], ['removed', 's4', 0.5, 3])
  assertEquals([tenth['plant']!.change, tenth['plant']!.at.scan, tenth['plant']!.movedBy], ['removed', 's4', undefined])
  assertEquals([tenth['drill']!.change, tenth['drill']!.at.scan], ['removed', 's2'])

  // Since the 22nd the lamp and the plant went; the drill was gone before then, and the lamp's move was before then.
  const later = since('2026-11-22')
  assertEquals(Object.keys(later).sort(), ['lamp', 'plant'])
  assertEquals([later['lamp']!.change, later['lamp']!.at.scan, later['lamp']!.movedBy], ['removed', 's4', undefined])
})

test('what changed: nothing to compare before the first placed scan or after the last', () => {
  const { things, index, placementOf } = place()
  const early = changesSince(things, SCANS, Date.parse('2026-10-01'), index, placementOf)
  assertEquals([early.changes.length, early.scansBefore], [0, 0])
  assert(early.notes.some((n) => n.includes('made before then')))
  const late = changesSince(things, SCANS, Date.parse('2026-12-01'), index, placementOf)
  assertEquals([late.changes.length, late.scansSince.length], [0, 0])
  assert(late.notes.some((n) => n.includes('made since then')))
})

test('what changed: a scan not placed in the Place is never compared', () => {
  const unplaced = { ...S2, scan: { ...S2.scan, calibrationMethod: undefined, calibrationStatus: undefined } as unknown as ScanManifest }
  const scans = [S1, unplaced]
  const { things, placementOf } = placeObjects(WORLD, scans)
  const changes = changesSince(things, scans, Date.parse('2026-11-10'), placeIndex(scans, AREAS), placementOf)
  assertEquals(changes.changes, [])
  assertEquals(changes.scansSince, [])
})

test('inventory: facts by Area with their basis; values only when they are shared', () => {
  const { things, index } = place()
  const without = inventoryByArea(things, index, false)
  assertEquals(without.map((a) => [a.area?.name ?? null, a.count.value]), [['Living room', 4], ['Kitchen', 1]])
  assert(!JSON.stringify(without).includes('"value":120') && without.every((a) => a.value === undefined), 'no value anywhere')
  const drill = without[0]!.objects.find((o) => o.label === 'drill')!
  assertEquals(drill.facts, {
    brand: { value: 'DeWalt', basis: 'estimated' },
    model: { value: 'DCD771', basis: 'user' },
    condition: { value: 'good', basis: 'estimated' },
  })
  assertEquals([drill.mass?.value, drill.mass?.unit, drill.mass?.basis, drill.mass?.method], [1.8, 'kg', 'estimated', 'vision-model'])
  assertEquals(drill.value, undefined)

  const withValues = inventoryByArea(things, index, true)
  const living = withValues[0]!
  const valueOf = (label: string) => living.objects.find((o) => o.label === label)!.value
  assertEquals([valueOf('drill')?.value, valueOf('drill')?.unit, valueOf('drill')?.basis], [120, 'USD', 'estimated'])
  assertEquals([valueOf('sofa')?.value, valueOf('sofa')?.basis, valueOf('sofa')?.method], [900, 'user', 'entered'])
  assertEquals(living.value?.map((v) => [v.value, v.unit, v.basis, v.method]), [[1020, 'USD', 'estimated', 'sum-of-values']])
  assertEquals(withValues[1]!.value?.map((v) => [v.value, v.unit]), [[40, 'EUR']], 'one total per currency')
})

test('count_objects: by Area, then by label', () => {
  const { things, index } = place()
  const counts = countsByArea(things, index)
  // The lamp that moved 0.5 m is one object, and so are the two sightings of the sofa.
  assertEquals(counts.map((c) => [c.area?.name, c.count.value, c.byLabel.map((l) => [l.label, l.count.value])]), [
    ['Living room', 4, [['drill', 1], ['lamp', 1], ['plant', 1], ['sofa', 1]]],
    ['Kitchen', 1, [['kettle', 1]]],
  ])
  assertEquals([counts[0]!.count.unit, counts[0]!.count.basis, counts[0]!.count.method], ['objects', 'estimated', 'thing-count'])
})
