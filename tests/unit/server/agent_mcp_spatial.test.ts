/** A measured, furnished room exercised through the real MCP SDK, without login, disk or model calls. */
import { test } from 'node:test'
import { triangulateSightings } from '../../../src/shared/triangulate-sightings.ts'
import { chairWalk } from './spatial_candidate_fixture.ts'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { handleAgentMcpRequest, type PlaceSource } from '../../../server/agent_mcp/mcp_server.ts'
import { type ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import { findThing, spatialMap } from '../../../server/agent_mcp/spatial_map.ts'
import { boxGap, levelBox, validOutline } from '../../../server/agent_mcp/spatial_geometry.ts'
import { planSpace, roomRoute } from '../../../server/agent_mcp/spatial_planning.ts'
import { measured, near, relationsOf, roomBoundaries } from '../../../server/agent_mcp/spatial_queries.ts'
import { composeYUpTransform, identityMatrix } from '../../../src/world/geo.ts'
import type { FloorPlanFile, ScanManifest, WorldProject } from '../../../src/world/types.ts'

function detection(label: string, x: number, y: number, z: number, length: number, height: number, width: number) {
  const center = { x, y, z }
  return {
    label,
    placement: 'scene-volume',
    confidence: 0.92,
    worldPos: center,
    obb: { center, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: length, y: height, z: width }, basis: 'scene-volume' },
  }
}

function room(scanId = 'sim'): ScanInput {
  const scan = {
    scanId,
    projectId: 'apt',
    areaId: 'area-west',
    sessionId: 'sess-' + scanId,
    name: 'Lab',
    filename: scanId + '.glb',
    scaleKind: 'metric',
    localToWorld: identityMatrix(),
    capturedAt: '2026-12-14T06:00:00.000Z',
  } as ScanManifest
  const polygon: [number, number][] = [
    [0, 0],
    [5, 0],
    [5, -4],
    [0, -4],
    [0, 0],
  ]
  const walls = polygon.slice(0, 4).map(([x1, y1], i) => {
    const [x2, y2] = polygon[i + 1]!
    return { x1, y1, x2, y2, lengthM: Math.hypot(x2 - x1, y2 - y1), planeId: 'w' + i, bottomZ: 0, topZ: 2.6 }
  })
  const plan: Partial<FloorPlanFile> = {
    schemaVersion: 1,
    tool: 'scene-planes',
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    floorZ: 0,
    ceilingZ: 2.6,
    ceilingHeightM: 2.6,
    areaM2: 20,
    perimeterM: 18,
    wallCount: 4,
    walls,
    rooms: [{ polygon, areaM2: 20, method: 'scene-plane' }],
    openings: [{ kind: 'door', planeId: 'door1', x1: 2, y1: 0, x2: 3, y2: 0, widthM: 1, bottomZ: 0, topZ: 2.2, wallIndex: 0 }],
  }
  return {
    scan,
    floorPlan: { areaM2: 20, roomCount: 1, units: 'm', plan },
    minimumCameraY: 1.4,
    meta: {
      detections: [
        detection('desk', 1, 0.4, 2, 1, 0.8, 1),
        detection('cup', 1, 0.85, 2, 0.1, 0.1, 0.1),
        detection('chair', 4, 0.4, 2, 0.5, 0.8, 0.5),
        detection('chair', 4, 0.4, 3.4, 0.5, 0.8, 0.5),
      ],
    },
  }
}

function worldOf(scans: ScanInput[]) {
  return {
    worldId: 'apt',
    shareSlug: 'apt',
    projectId: 'apt',
    name: 'Apartment',
    scans: scans.map((s) => s.scan),
    things: [],
    thingObservations: [],
    editPatches: [],
    members: [],
    jobs: [],
  } as unknown as WorldProject
}

function graph(...scans: ScanInput[]) {
  return spatialMap(worldOf(scans), scans, [{ areaId: 'area-west', kind: 'room', name: 'Study', parentAreaId: null }])
}

test('a synthetic 5 by 4 m study has two distinct chairs, a supported cup and an object-to-box distance', () => {
  const f = graph(room()).frames[0]!
  assert.equal(f.rooms.length, 1)
  assert.equal(f.objects.length, 4)
  assert.equal(f.boundaries.length, 5)
  assert.equal(f.units, 'm')
  const cup = findThing(f, 'cup')!
  assert.equal(cup.room?.area?.name, 'Study')
  assert.equal(cup.last.capturedAt, '2026-12-14T06:00:00.000Z')
  assert.equal(findThing(f, 'chair'), undefined)
  assert.equal(measured(f, 'between', 'desk', 'chair').status, 'unknown')
  const relations = relationsOf(f, 'cup')
  assert.ok('relations' in relations)
  assert.ok(relations.relations.some((r) => r.relation === 'on' && r.label === 'desk'))
  const closest = near(f, 'cup', 0.25)
  assert.ok('neighbors' in closest)
  assert.equal(closest.neighbors[0]?.gap?.value, 0)
  const chair = f.objects.find((o) => o.object.label === 'chair' && o.object.position.value.z === 2)!
  const result = measured(f, 'between', 'desk', chair.object.id)
  assert.ok('between' in result && result.between)
  assert.equal(result.between.centreDistance.value, 3)
  assert.equal(result.between.gap?.value, 2.25)
  assert.equal(result.between.gap?.converted?.unit, 'ft')
  assert.equal(result.between.gap?.evidence.length, 2)
  assert.equal(result.between.gap?.basis, 'measured')
})

test('a metric plan gives an estimated free area, fit and independent doorway margins', () => {
  const f = graph(room()).frames[0]!
  const r = f.rooms[0]!
  const fit = planSpace(f, r, { lengthM: 1.2, widthM: 0.6, heightM: 1.5 })
  assert.ok('fit' in fit && fit.fit)
  assert.equal(fit.fit.fits, true)
  assert.equal(fit.fit.doors[0]?.passes, true)
  assert.equal(fit.fit.doors[0]?.widthMargin.value, 0.2)
  assert.ok(fit.space.freeFloor.value > 5 && fit.space.freeFloor.value < 20)
  const tall = planSpace(f, r, { lengthM: 1.2, widthM: 0.6, heightM: 3 })
  assert.ok('fit' in tall && tall.fit)
  assert.equal(tall.fit.fits, false)
  assert.equal(tall.fit.doors[0]?.passes, false)
  const close = planSpace(f, r, { lengthM: 1.2, widthM: 0.8, heightM: 1.5 })
  assert.ok('fit' in close && close.fit)
  assert.equal(close.fit.doors[0]?.passes, null)
  const incomplete = planSpace(f, { ...r, height: null }, { lengthM: 1, widthM: 0.5, heightM: 1 })
  assert.equal(incomplete.status, 'unknown')
})

test('a sealed doorway cannot snap past a barrier at either end or pass an upright item', () => {
  const input = room()
  input.floorPlan!.plan!.openings!.push({
    ...input.floorPlan!.plan!.openings![0]!,
    planeId: 'opposite',
    wallIndex: 2,
    y1: -4,
    y2: -4,
  })
  const a = 'sim:door:1',
    b = 'sim:door:2'
  const clear = graph(input).frames[0]!
  const path = roomRoute(clear, clear.rooms[0]!, a, b)
  assert.ok('route' in path)
  assert.ok(path.route.waypoints[0]!.z < 0.45)
  assert.ok(path.route.waypoints.at(-1)!.z > 3.55)

  for (const z of [0.09, 3.91]) {
    input.meta.detections = [detection('barrier', 2.5, 0.12, z, 5, 0.24, 0.1)]
    const f = graph(input).frames[0]!,
      r = f.rooms[0]!
    assert.equal(roomRoute(f, r, a, b).status, 'unknown')
    assert.equal(roomRoute(f, r, b, a).status, 'unknown')
    const answer = planSpace(f, r, { lengthM: 1.2, widthM: 0.6, heightM: 1.5 })
    assert.ok('fit' in answer && answer.fit)
    assert.equal(answer.fit.fits, true)
    assert.deepEqual(
      answer.fit.doors.map((d) => d.passes),
      z < 1 ? [null, true] : [true, null],
    )
  }
})

test('door approaches need measured jambs, floor-level openings and clearance for the radius', () => {
  const query = (input: ScanInput) => {
    const f = graph(input).frames[0]!
    return roomRoute(f, f.rooms[0]!, 'sim:door:1', 'desk').status
  }
  assert.equal(query(room()), 'estimated')
  for (const patch of [
    { planeId: '' },
    { x1: 2.2, x2: 2.8, widthM: 0.6 },
    { bottomZ: 0.2 },
    { x1: 0.01, x2: 0.95, y1: -0.09, y2: -0.09 },
  ]) {
    const input = room()
    Object.assign(input.floorPlan!.plan!.openings![0]!, patch)
    assert.equal(query(input), 'unknown', JSON.stringify(patch))
  }
  // Does not cross the centre line, but leaves less than 30 cm beside it.
  const near = room()
  ;(near.meta.detections as unknown[]).push(detection('plinth', 2.75, 0.1, 0.09, 0.1, 0.2, 0.1))
  assert.equal(query(near), 'unknown')
  // A divider perpendicular to the host wall also cannot be skipped.
  const divided = room()
  const wall = divided.floorPlan!.plan!.walls![0]!
  divided.floorPlan!.plan!.walls!.push({ ...wall, planeId: 'return', x1: 2.5, x2: 2.5, y2: -0.12, lengthM: 0.12 })
  assert.equal(query(divided), 'unknown')
})

test('planning rejects incomplete perimeter, floor, alignment or selected-room obstacle coverage', () => {
  const outside = room()
  outside.meta.detections = [detection('cabinet', 8, 0.5, 2, 1, 1, 1)]
  const partial = room()
  partial.floorPlan!.plan!.walls!.pop()
  const missing = room()
  missing.floorPlan!.plan!.missingCoverage = ['floor']
  const unaligned = room()
  unaligned.floorPlan!.plan!.poseSupport = { inside: 1, total: 4 }
  const unverified = room()
  unverified.floorPlan!.plan!.rooms![0]!.meshFit = { adjustedExtents: true, rescanEdge: 0 }
  for (const input of [outside, partial, missing, unaligned, unverified]) {
    const f = graph(input).frames[0]!,
      r = f.rooms[0]!
    assert.equal(planSpace(f, r).status, 'unknown')
    assert.equal(planSpace(f, r, { lengthM: 1, widthM: 0.5, heightM: 1 }).status, 'unknown')
    assert.equal(roomRoute(f, r, 'sim:door:1', 'desk').status, 'unknown')
  }
})

test('rotated, split measured walls support a doorway without bridging an unobserved gap', () => {
  const input = room()
  input.scan.calibrationMethod = 'two-point-ground'
  input.scan.calibrationStatus = 'verified'
  input.scan.localToWorld = composeYUpTransform({ x: -7, y: 1, z: 12 }, 34)
  const walls = input.floorPlan!.plan!.walls!
  const host = walls.shift()!
  walls.push({ ...host, x2: 2, lengthM: 2 }, { ...host, x1: 3, lengthM: 2, planeId: 'right' })
  const f = graph(input).frames[0]!
  assert.equal(roomRoute(f, f.rooms[0]!, 'desk', 'sim:door:1').status, 'estimated')
  walls.at(-1)!.x1 = 3.3
  const gap = graph(input).frames[0]!
  assert.equal(roomRoute(gap, gap.rooms[0]!, 'desk', 'sim:door:1').status, 'unknown')
})

test('unknown units, missing ceiling evidence and invalid requests cannot yield a positive fit', () => {
  const input = room()
  const item = { lengthM: 1.2, widthM: 0.6, heightM: 1.5 }
  const f = graph(input).frames[0]!,
    r = f.rooms[0]!
  assert.equal(planSpace(f, r, { ...item, lengthM: -1 }).status, 'unknown')
  assert.equal(planSpace(f, r, { ...item, clearanceM: Number.NaN }).status, 'unknown')
  input.floorPlan!.plan!.missingCoverage = ['ceiling']
  const noCeiling = graph(input).frames[0]!
  assert.equal(planSpace(noCeiling, noCeiling.rooms[0]!, item).status, 'unknown')
  assert.equal(planSpace(noCeiling, noCeiling.rooms[0]!).status, 'estimated')
  delete input.floorPlan!.plan!.units
  const unscaled = graph(input).frames[0]!
  assert.equal(planSpace(unscaled, unscaled.rooms[0]!).status, 'unknown')
})

test('a continuous wall blocks the route, and removing it yields a path between approach points', () => {
  const f = graph(room()).frames[0]!
  const r = f.rooms[0]!
  const id = f.objects.find((o) => o.object.label === 'chair')!.object.id
  const path = roomRoute(f, r, 'desk', id)
  assert.ok('route' in path)
  assert.ok(path.route.length.value > 0)
  assert.equal(path.route.length.basis, 'estimated')
  f.boundaries.push({
    kind: 'wall',
    id: 'partition',
    edge: [
      [2.5, 0],
      [2.5, 4],
    ],
    height: 2.5,
    basis: 'measured',
    scan: 'sim',
  })
  assert.equal(roomRoute(f, r, 'desk', id).status, 'unknown')
})

test('metric claims abstain on unknown scale, invalid camera height and missing footprints', () => {
  const s = room()
  s.scan.scaleKind = 'arbitrary'
  const f = graph(s).frames[0]!
  assert.equal(f.units, 'session')
  assert.equal(planSpace(f, f.rooms[0]!).status, 'unknown')
  assert.equal(near(f, 'cup', 1).status, 'unknown')
  const compare = measured(f, 'between', 'cup', 'desk')
  assert.ok('between' in compare && compare.between)
  assert.equal(compare.between.centreDistance.unit, 'session')
  assert.equal(compare.between.centreDistance.converted, undefined)
  const low = graph({ ...room(), minimumCameraY: -0.7 }).frames[0]!
  assert.equal(planSpace(low, low.rooms[0]!).status, 'unknown')
  const incomplete = room()
  const detections = incomplete.meta['detections'] as Record<string, unknown>[]
  delete detections[0]!.obb
  const empty = graph(incomplete).frames[0]!
  assert.equal(planSpace(empty, empty.rooms[0]!).status, 'unknown')
  assert.equal(near(empty, 'desk').status, 'available')
})

test('aligned, rotated scans carry room and object geometry through the same transform once', () => {
  const one = room('A'),
    two = room('B')
  one.scan.calibrationMethod = 'two-point-ground'
  one.scan.calibrationStatus = 'verified'
  one.scan.localToWorld = composeYUpTransform({ x: 10, y: 2, z: 15 }, 90)
  const m = graph(one, two)
  assert.equal(m.frames.length, 2)
  const placed = m.frames.find((f) => f.id === 'place')!
  assert.equal(placed.rooms[0]?.floorY, 2)
  const cup = findThing(placed, 'cup')!
  assert.equal(cup.room?.id, 'A:room:1')
  assert.equal(cup.box?.center.x, cup.object.position.value.x)
  assert.equal(measured(placed, 'between', 'desk', findThing(m.frames[1]!, 'cup')!.object.id).status, 'unknown')
})

test('a guessed camera projection has no world location and invalid boxes or boundaries cannot support geometry', () => {
  const s = room()
  s.meta = {
    frameTags: [{ index: 0, detections: [{ label: 'chair', confidence: 0.9, bbox: [0.1, 0.1, 0.5, 0.5] }] }],
    detections: [{ label: 'chair', placement: 'fallback', worldPos: { x: 0, y: 0, z: 1.5 } }],
  }
  const f = graph(s).frames[0]!
  assert.equal(f.objects.length, 0)
  assert.equal(measured(f, 'size', 'chair').status, 'unknown')
  assert.equal(planSpace(f, f.rooms[0]!).status, 'unknown')
  assert.equal(
    validOutline([
      [0, 0],
      [2, 2],
      [0, 2],
      [2, 0],
    ]),
    false,
  )
  assert.equal(levelBox({}), null)
  const box = detection('desk', 0, 0, 0, 3, 1, 0.4).obb
  const crossed = { ...box, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } }
  assert.equal(boxGap(levelBox(box)!, levelBox(crossed)!), 0)
})

async function clientFor(scans: ScanInput[], factsOnly = false, observationsCurrent?: PlaceSource['observationsCurrent']) {
  const source: PlaceSource = {
    observationsCurrent,
    async places() {
      return [worldOf(scans)]
    },
    keyExpiresAt: () => null,
    async scans() {
      return scans
    },
    async areas() {
      return []
    },
    async palette() {
      return null
    },
    async photo() {
      return null
    },
    async modelLinks() {
      return []
    },
    async scanModels() {
      return []
    },
    async redact(value) {
      return JSON.parse(JSON.stringify(value).replaceAll('Lab', '[redacted]'))
    },
  }
  const transport = new StreamableHTTPClientTransport(new URL('https://test.invalid/api/mcp'), {
    fetch: (url, init) => handleAgentMcpRequest(new Request(url, init), { source, factsOnly, photos: false, version: 'test' }),
  })
  const client = new Client({ name: 'spatial-qa', version: '1' })
  await client.connect(transport)
  return client
}

const toolNames = ['get_spatial_map', 'measure', 'objects_near', 'object_relations', 'free_space', 'will_it_fit', 'route']

test('MCP SDK validates and redacts every spatial result and exposes only read-only tools', async () => {
  const client = await clientFor([room()])
  try {
    const { tools } = await client.listTools()
    for (const name of toolNames) {
      const tool = tools.find((t) => t.name === name)
      assert.equal(tool?.annotations?.readOnlyHint, true)
      assert.ok(tool?.outputSchema)
    }
    const ask = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args })
      assert.ok(!res.isError, JSON.stringify(res.content))
      assert.ok(res.structuredContent)
      assert.ok(!JSON.stringify(res).includes('"Lab"'))
      return res.structuredContent as Record<string, any>
    }
    const map = await ask('get_spatial_map', {})
    assert.equal(map.frames[0].id, 'sim')
    assert.equal(map.frames[0].objectRecords, 4)
    assert.equal(map.frames[0].roomRecords, 1)
    assert.equal(map.items[0].room.outline.length, 4)
    assert.deepEqual(map.items.find((i: any) => i.boundary?.kind === 'door').boundary.start, { x: 2, z: 0 })
    assert.equal(map.nextOffset, null)
    const page = await ask('get_spatial_map', { limit: 1 })
    assert.equal(page.nextOffset, 1)
    const chair = map.items.find((it: any) => it.object?.label === 'chair').object
    assert.equal(chair.lastSeen.name, '[redacted]')
    const m = await ask('measure', { kind: 'room' })
    assert.equal(m.room.area.value, 20)
    assert.equal(m.room.ceilingHeight.value, 2.6)
    assert.equal((await ask('measure', { kind: 'size', object: 'desk' })).object.size.value.height, 0.8)
    assert.equal((await ask('measure', { kind: 'between', object: 'desk', other: 'door' })).boundary.length.value, 1)
    assert.equal((await ask('objects_near', { object: 'cup' })).neighbors[0].other.label, 'desk')
    assert.equal((await ask('object_relations', { object: 'cup', other: 'desk' })).relations[0].relation, 'on')
    assert.equal((await ask('free_space', {})).space.freeFloor.unit, 'm2')
    const doorId=map.items.find((i:any)=>i.boundary?.kind==='door').boundary.id
    const swing={doorId,hinge:'start',side:'right',travel:90,at:{x:2.24,z:.58},toleranceM:.02}
    const proposal={lengthM:.32,widthM:.32,heightM:.8}
    const hit=(await ask('will_it_fit',{...proposal,swing})).swing
    assert.deepEqual([hit.outcome,hit.blocker,hit.angleDegrees],['possible-contact','proposed-item',46.4])
    assert.equal((await ask('will_it_fit',{...proposal,swing:{...swing,doorId:'other'}})).swing.outcome,'unknown')
    assert.equal((await ask('will_it_fit',{...proposal,swing:{...swing,side:'slide'}})).swing.outcome,'no-swing')
    assert.equal((await ask('will_it_fit', { lengthM: 1.2, widthM: 0.6, heightM: 1.5 })).fit.fits, true)
    for (const clearanceM of [undefined, 0, 0.15]) {
      const { fit } = await ask('will_it_fit', { lengthM: 1.8, widthM: 0.6, heightM: 0.75, clearanceM })
      const reserved = fit.footprintWithClearance
      const bothSides = 2 * (clearanceM ?? 0.1)
      assert.equal(reserved.length.unit, 'm')
      assert.equal(reserved.width.unit, 'm')
      assert.ok(Math.abs(reserved.length.value - (1.8 + bothSides)) < 1e-6)
      assert.ok(Math.abs(reserved.width.value - (0.6 + bothSides)) < 1e-6)
    }
    assert.equal((await ask('route', { from: 'desk', to: chair.id })).route.length.unit, 'm')
    assert.equal((await ask('measure', { object: 'chair', kind: 'size' })).status, 'unknown')
    assert.equal((await client.callTool({ name: 'will_it_fit', arguments: { lengthM: 1, widthM: -2, heightM: 1 } })).isError, true)
  } finally {
    await client.close()
  }
})

test('facts-only access hides spatial tools and frames from separate walks require explicit selection', async () => {
  const limited = await clientFor([room()], true)
  try {
    const { tools } = await limited.listTools()
    assert.equal(
      tools.some((t) => toolNames.includes(t.name)),
      false,
    )
    const result = await limited.callTool({ name: 'get_spatial_map', arguments: {} }).catch(() => null)
    assert.ok(!result || result.isError)
    const geometry = await limited.callTool({ name: 'measure', arguments: { kind: 'boundaries' } }).catch(() => null)
    assert.ok(!geometry || geometry.isError)
  } finally {
    await limited.close()
  }
  const client = await clientFor([room('A'), room('B')])
  try {
    await client.listTools()
    const unframed = await client.callTool({ name: 'measure', arguments: { kind: 'room' } })
    assert.equal((unframed.structuredContent as Record<string, unknown>)['status'], 'unknown')
    const outlines = await client.callTool({ name: 'measure', arguments: { kind: 'boundaries', room: 'A:room:1' } })
    assert.equal((outlines.structuredContent as Record<string, unknown>)['status'], 'unknown')
    const framed = await client.callTool({ name: 'measure', arguments: { kind: 'room', frameId: 'B' } })
    assert.equal((framed.structuredContent as Record<string, unknown>)['status'], 'available')
  } finally {
    await client.close()
  }
})

test('the SDK only loads proposals by explicit request and refuses stale photo evidence before returning geometry', async () => {
  const input = room()
  const { frames, tags } = chairWalk()
  const [chair] = triangulateSightings(frames, tags)
  let reads = 0
  let current = true
  input.photoTags = tags
  input.loadPhotoCandidates = async () => {
    reads++
    return [{ ...chair!, scanId: input.scan.scanId, id: 'pc-' + 'f'.repeat(32) }]
  }
  const client = await clientFor([input], false, async () => current)
  try {
    await client.listTools()
    const query = (includeCandidates: boolean) => client.callTool({ name: 'get_spatial_map', arguments: { includeCandidates } })
    const off = await query(false)
    assert.equal(reads, 0)
    assert.ok(!JSON.stringify(off).includes('photo-triangulation'))
    const on = await query(true)
    assert.equal(reads, 1)
    assert.ok(!on.isError, JSON.stringify(on.content))
    const map = on.structuredContent as Record<string, any>
    assert.equal(map.frames[0].objectRecords, 4)
    const proposal = map.items.find((it: any) => it.candidate)?.candidate
    assert.equal(proposal.status, 'needs-review')
    assert.equal(proposal.position.confidence, 'low')
    assert.equal(proposal.uncertainty.unit, 'm')
    assert.equal(proposal.observations.length, 4)
    assert.ok(!JSON.stringify(on).includes('data:image'))
    current = false
    const gone = await query(true)
    assert.ok(gone.isError)
    assert.ok(!JSON.stringify(gone).includes('photo-triangulation'))
  } finally {
    await client.close()
  }
})

test('runtime room planes yield metric dimensions without a floor-plan job and no planning claims from the floor alone', () => {
  const input = room('quest')
  input.floorPlan = null
  const corners = [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ]
  const plane = (label: string, y: number) => ({
    id: label,
    semanticLabel: label,
    pose: { position: { x: 0, y, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    outline: corners.map(([x, z]) => [x, y, z]),
  })
  input.meta.sceneGraph = { source: 'webxr', floorY: 0, ceilingY: 2.6, planes: [plane('floor', 0), plane('ceiling', 2.6)] }
  const f = graph(input).frames[0]!
  const r = f.rooms[0]!
  assert.equal(r.source, 'scene-planes')
  const result = measured(f, 'room')
  assert.ok('room' in result && result.room)
  assert.equal(result.room.area.value, 20)
  assert.equal(result.room.ceilingHeight?.value, 2.6)
  assert.equal(planSpace(f, r).status, 'unknown')
})

test('conflicting, provisional and rejected transforms keep measurements in local coordinates', () => {
  const a = room('A'),
    b = room('B')
  for (const { scan } of [a, b]) {
    scan.calibrationMethod = 'two-point-ground'
    scan.calibrationStatus = 'verified'
    scan.calibrationFrameId = 'frame-' + scan.scanId
    scan.localToWorld = composeYUpTransform({ x: 10, y: 1, z: 3 }, 90)
  }
  const split = graph(a, b)
  assert.deepEqual(
    split.frames.map((f) => f.id),
    ['A', 'B'],
  )
  assert.equal(findThing(split.frames[0]!, 'cup')?.object.position.value.x, 1)
  a.scan.calibrationStatus = 'provisional'
  assert.equal(graph(a).frames[0]?.id, 'A')
  b.scan.projectTransformRejected = 'outside the known frame'
  assert.equal(graph(b).frames[0]?.id, 'B')
})

test('measure boundaries pages one room in its selected frame with endpoint, length and fit evidence', async () => {
  const input = room()
  const plan = input.floorPlan!.plan!
  plan.openings!.push({ ...plan.openings![0]!, kind: 'window', planeId: 'window', x1: 4, x2: 3, y1: 0.105, y2: 0.105 })
  const client = await clientFor([input])
  try {
    const read = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'measure', arguments: { kind: 'boundaries', ...args } })
      assert.ok(!result.isError, JSON.stringify(result.content))
      return result.structuredContent as Record<string, any>
    }
    const first = await read({ limit: 4 })
    assert.equal(first.room.id, 'sim:room:1')
    assert.equal(first.frameId, 'sim')
    assert.equal(first.segments.length, 4)
    assert.equal(first.nextOffset, 4)
    assert.equal(first.segments[0].kind, 'wall')
    assert.equal(first.segments[0].length.value, 5)
    assert.equal(first.segments[0].height.value, 2.6)
    assert.equal(first.segments[0].outlineEdge, 0)
    assert.equal(first.segments[0].measurementUncertainty, null)
    const second = await read({ room: first.room.id, offset: first.nextOffset })
    assert.equal(second.nextOffset, null)
    assert.equal(second.segments.length, 2)
    const [door, window] = second.segments
    assert.equal(door.kind, 'door')
    assert.deepEqual(door.start, { x: 2, z: 0 })
    assert.deepEqual(door.end, { x: 3, z: 0 })
    assert.equal(door.length.value, 1)
    assert.equal(door.length.basis, 'measured')
    assert.equal(door.length.confidence, 'medium')
    assert.deepEqual(door.length.evidence, ['sim'])
    assert.equal(window.outlineDeviation.value, 0.105)
    assert.equal(window.outlineDeviation.unit, 'm')
    assert.equal(window.outlineDeviation.basis, 'estimated')
    assert.equal(window.start.z, -0.105)
    assert.equal((await read({ room: 'missing' })).status, 'unknown')
    const badPage = await client.callTool({ name: 'measure', arguments: { kind: 'boundaries', limit: 51 } })
    assert.equal(badPage.isError, true)
  } finally {
    await client.close()
  }
})

test('room segments omit shared sides, neighbouring openings, interior partitions and corner stubs', () => {
  const input = room()
  const plan = input.floorPlan!.plan!
  plan.rooms!.push({ method: 'scene-plane', areaM2: 12, polygon: [[5, 0], [8, 0], [8, -4], [5, -4]] })
  const door = plan.openings![0]!
  plan.openings!.push(
    { ...door, planeId: 'other', x1: 6, x2: 7 },
    { ...door, planeId: 'shared', x1: 5, x2: 5, y1: -2, y2: -1 },
    { ...door, planeId: 'deep', x1: 1, x2: 3, y1: -1, y2: -1 },
    { ...door, planeId: 'stub', x1: 1, x2: 1, y1: 0, y2: -0.09 },
    { ...door, planeId: 'outside', x1: -0.11, x2: -0.01 },
    { ...door, planeId: 'overhang', x1: 4, x2: 6 },
  )
  const frame = graph(input).frames[0]!
  assert.equal(roomBoundaries(frame).status, 'unknown')
  assert.equal(roomBoundaries(frame, 'Study').status, 'unknown')
  const left = roomBoundaries(frame, 'sim:room:1')
  assert.ok('segments' in left)
  assert.deepEqual(left.segments.map((b) => b.id), ['sim:wall:1', 'sim:wall:3', 'sim:wall:4', 'sim:door:1'])
  const right = roomBoundaries(frame, 'sim:room:2')
  assert.ok('segments' in right)
  assert.deepEqual(right.segments.map((b) => b.id), ['sim:door:2'])
  frame.boundaries = []
  assert.equal(roomBoundaries(frame, 'sim:room:1').status, 'unknown')
})

test('coincident aligned visits retain separate segments and transform endpoints only once', () => {
  const a = room('A'), b = room('B')
  for (const { scan } of [a, b]) {
    scan.calibrationMethod = 'two-point-ground'
    scan.calibrationStatus = 'verified'
    scan.localToWorld = composeYUpTransform({ x: 10, y: 2, z: 15 }, 90)
  }
  const f = graph(a, b).frames[0]!
  assert.equal(f.id, 'place')
  assert.equal(roomBoundaries(f).status, 'unknown')
  const reply = roomBoundaries(f, 'B:room:1')
  assert.ok('segments' in reply)
  assert.equal(reply.segments.length, 5)
  assert.ok(reply.segments.every((segment) => segment.scan === 'B'))
  const door = reply.segments.find((segment) => segment.kind === 'door')!
  assert.deepEqual(door.start, { x: 10, z: 13 })
  assert.deepEqual(door.end, { x: 10, z: 12 })
  assert.deepEqual(door.length.evidence, ['B'])
})

test('unscaled plans use session units, without metric association margins or invented walls', () => {
  const input = room()
  const plan = input.floorPlan!.plan!
  plan.units = 'session'
  plan.openings![0]!.y1 = 0.04
  const out = roomBoundaries(graph(input).frames[0]!, 'Study')
  assert.ok('segments' in out)
  assert.equal(out.segments.length, 4)
  for (const { length, outlineDeviation, kind } of out.segments) {
    assert.equal(kind, 'wall')
    assert.equal(length.unit, 'session')
    assert.equal(length.basis, 'estimated')
    assert.equal(length.confidence, 'low')
    assert.equal(length.converted, undefined)
    assert.equal(outlineDeviation.unit, 'session')
  }
  plan.rooms = []
  assert.equal(roomBoundaries(graph(input).frames[0]!).status, 'unknown')
})

test('a dense room plan with too many possible edge matches is rejected before matching', () => {
  const frame = graph(room()).frames[0]!
  const polygon = Array.from({ length: 160 }, (_, i): [number, number] => [Math.cos(i * Math.PI / 80), Math.sin(i * Math.PI / 80)])
  frame.rooms = Array.from({ length: 100 }, (_, i) => ({ ...frame.rooms[0]!, id: 'test-' + i, polygon }))
  frame.boundaries = Array.from({ length: 512 }, () => frame.boundaries[0]!)
  const result = roomBoundaries(frame, 'test-1')
  assert.equal(result.status, 'unknown')
  assert.match(result.notes[0]!, /split/i)
})

test('a saved mesh gap directs Ask and MCP to the same dashed side, until more evidence arrives', async () => {
  const { sceneBrief } = await import('../../../server/agent_mcp/scene_brief.ts')
  const { savedFacts, sceneTurn } = await import('../../../server/scene_agent/scene.ts')
  const { evidenceAnswer } = await import('../../../server/scene_agent/evidence.ts')
  const { renderFloorPlanSvg } = await import('../../../server/floor_plan_svg.ts')
  const input = room()
  const plan = input.floorPlan!.plan! as FloorPlanFile
  plan.disclaimer = 'Synthetic room estimate.'
  const side = { adjustedExtents:true, rescanEdge:2 }
  Object.assign(plan.rooms[0]!, { meshFit:side })
  const inspect = () => savedFacts(sceneBrief(worldOf([input]), [input]), 1)
  const gap = inspect()
  assert.match(renderFloorPlanSvg(plan), /class="rescan-edge"/)
  assert.equal(gap.context.readiness.unverifiedEdges, 1)
  assert.match(evidenceAnswer(gap, 'What should I scan next?')!.answer, /dashed.*both ends/)
  assert.ok(sceneTurn(gap, async () => true).actions().some(a => a.id === 'plan'))
  for (const invalid of [4, -1, .5, NaN]) {
    side.rescanEdge = invalid
    assert.doesNotMatch(renderFloorPlanSvg(plan), /rescan-edge/)
    assert.equal(inspect().context.readiness.unverifiedEdges, undefined)
  }
  Object.assign(plan.rooms[0]!, {meshFit:{adjustedExtents:true}})
  assert.doesNotMatch(renderFloorPlanSvg(plan), /rescan-edge/)
  assert.doesNotMatch(evidenceAnswer(inspect(), 'What should I scan next?')!.answer, /dashed|resolved|verified/)
})
