import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { questCamera, questRoom } from '../../../server/quest_room.ts'
import { buildScenePlan, scenePlanSource } from '../../../server/floor_plan.ts'
import { estimateFloorArea, type ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import { spatialMap } from '../../../server/agent_mcp/spatial_map.ts'
import { identityMatrix } from '../../../src/world/geo.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))
type Pair = [number, number]
const bounds: Pair[] = [[-0.3, 0.2], [4.3, 0.2], [4.3, -3.2], [-0.3, -3.2]]
const shape: Pair[] = [[0, 0], [4, 0], [4, -2], [2, -2], [2, -3], [0, -3]]
function walls(polygon: Pair[]) {
  return polygon.map(([x, z], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length]!
    return { label: 'Wall', boundary: 'extent', corners: [[x, 0, z], [u, 0, v], [u, 2.5, v], [x, 2.5, z]] }
  })
}
function captured(wallPlanes = walls(shape), boundary = 'extent') {
  const floor = { label: 'Floor', boundary, corners: bounds.map(([x, z]) => [x, 0, z]) }
  const room = { ...fixture.finalize.room, planes: [floor, ...wallPlanes] }
  const sceneGraph = questRoom(room, [questCamera(fixture.meta)])
  if (typeof sceneGraph === 'string') throw new Error(sceneGraph)
  return { sceneGraph }
}
const plan = (meta: Record<string, unknown>) => buildScenePlan(scenePlanSource(meta)!)

test('Quest floor extent uses an unambiguous wall loop in any order and winding, preserving a recess', () => {
  const shuffled = walls(shape).reverse()
  shuffled[2]!.corners.reverse()
  shuffled[1]!.corners[0]![0]! += 0.01
  shuffled[1]!.corners[3]![0]! += 0.01
  const result = plan(captured(shuffled))
  assert.equal(result.rooms[0]?.method, 'wall-loop')
  assert.equal(result.areaM2, 10)
  assert.equal(result.perimeterM, 14)
  assert.match(result.disclaimer, /Estimated/)
})

test('Quest contour, WebXR and legacy floor polygons retain their own outline', () => {
  const { sceneGraph } = captured()
  for (const meta of [captured(undefined, 'contour'), { sceneGraph: { ...sceneGraph, source: 'webxr' } },
    { sceneGraph: { ...sceneGraph, planes: sceneGraph.planes.map(p => ({ ...p, boundary: undefined })) } }]) {
    const result = plan(meta)
    assert.equal(result.rooms[0]?.method, 'scene-plane')
    assert.equal(result.areaM2, 15.64)
  }
})

test('Quest bounds with unclosed, duplicate, disconnected, crossing or unrelated walls supply no area', () => {
  const left: Pair[] = [[0, 0], [1, 0], [1, -1], [0, -1]]
  const right: Pair[] = left.map(([x, z]) => [x + 2, z])
  for (const lines of [[], walls(shape).slice(1), [...walls(shape), walls(shape)[0]!],
    [...walls(left), ...walls(right)], walls([[0,0],[2,-2],[2,0],[0,-2]]),
    walls(left.map(([x,z]) => [x + 9, z]))]) {
    const result = plan(captured(lines))
    assert.equal(result.areaM2, null)
    assert.equal(result.perimeterM, null)
    assert.equal(result.floorZ, 0)
    assert.ok(result.missingCoverage?.includes('walls'))
    assert.match(result.disclaimer, /Rescan/)
  }
})

test('MCP never reuses a padded area from a raw Quest extent or an older derived plan', () => {
  const scan = { scanId: 'a', filename: 'a.glb', name: 'Study', scaleKind: 'metric', localToWorld: identityMatrix() } as ScanManifest
  const world = { scans: [scan], things: [], thingObservations: [], editPatches: [] } as unknown as WorldProject
  const stale = { areaM2: 15.64, roomCount: 1, plan: plan(captured(undefined, 'contour')) }
  for (const floorPlan of [null, stale]) {
    const input: ScanInput = { scan, floorPlan, meta: captured() }
    const estimate = estimateFloorArea([input])
    assert.equal(estimate.area?.value, 10)
    assert.equal(estimate.area?.basis, 'estimated')
    assert.equal(spatialMap(world, [input], []).frames[0]!.rooms[0]?.basis, 'estimated')
    const partial = { ...input, meta: captured(walls(shape).slice(1)) }
    assert.equal(estimateFloorArea([partial]).area, null)
    assert.equal(spatialMap(world, [partial], []).frames[0]!.rooms.length, 0)
  }
})

test('an unusable cloud plan cannot turn a Quest bounding rectangle into a measured area', () => {
  const scan = { scanId: 'a', filename: 'a.glb', scaleKind: 'metric' } as ScanManifest
  const meta = captured(walls(shape).slice(1))
  const input: ScanInput = { scan, meta, floorPlan: {
    areaM2: 20, roomCount: 1, units: 'cloud', plan: { ...plan(meta), tool: 'floor-plan-worker' },
  } }
  assert.equal(estimateFloorArea([input]).area, null)
  const usable: ScanInput = { ...input, floorPlan: { ...input.floorPlan!, units: 'm' } }
  assert.equal(estimateFloorArea([usable]).area?.value, 20)
})

// The floor and ceiling planes are absent. Only the mesh supplies horizontal returns.
// The mesh reaches 3.2 of the room's 4 metres, so its own outline cannot supply the area.
function meshRoom(wallPlanes = walls(shape), reach = 3.2) {
  const room = { ...fixture.finalize.room, planes: wallPlanes }
  const sceneGraph = questRoom(room, [questCamera(fixture.meta)])
  if (typeof sceneGraph === 'string') throw new Error(sceneGraph)
  const slab = (y: number) => [0, y, 0, reach, y, 0, reach, y, -2, 0, y, -2]
  const roomMesh = {
    epoch: room.epoch, positions: [...slab(0.01), ...slab(2.49)],
    indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 1, 5],
  }
  return { sceneGraph, roomMesh }
}

test('Quest mesh and closed walls recover the recess without horizontal plane annotations', () => {
  const meta = meshRoom()
  const result = plan(meta)
  assert.equal(result.areaM2, 10)
  assert.equal(result.perimeterM, 14)
  assert.equal(result.rooms[0]?.method, 'wall-loop')
  assert.equal(result.rooms[0]?.polygon.length, 6)
  assert.equal(result.rooms[0]?.planeId, undefined)
  assert.equal(result.section?.source, 'mesh')
  assert.equal(result.ceilingHeightM, 2.48)
  assert.equal(result.floorZ, 0.01)
  assert.match(result.disclaimer, /Estimated.*mesh/)
  assert.equal(meta.sceneGraph.floorY, null)
  const scan = { scanId: 'a', filename: 'a.glb', scaleKind: 'metric' } as ScanManifest
  const input: ScanInput = { scan, meta, floorPlan: { areaM2: 10, roomCount: 1, units: 'm', plan: result } }
  assert.equal(estimateFloorArea([input]).area?.basis, 'estimated')
  const observed = plan({ ...captured(undefined, 'contour'), roomMesh: meta.roomMesh })
  assert.equal(observed.rooms[0]?.method, 'scene-plane')
  assert.equal(observed.areaM2, 15.64)
  assert.equal(observed.floorZ, 0)
})

test('unsupported walls, surfaces or epochs never manufacture a floor or ceiling', () => {
  const { roomMesh, sceneGraph } = meshRoom()
  const short = meshRoom(undefined, 0.1)
  short.roomMesh.indices = Array(100).fill(short.roomMesh.indices).flat()
  const shifted = roomMesh.positions.map((x, i) => i % 3 === 0 ? x + 3 : x)
  const high = walls(shape)
  for (const vertex of high[0]!.corners) vertex[1]! += 0.2
  const mixed = structuredClone(sceneGraph)
  mixed.planes[0]!.epoch = mixed.epoch + 1
  for (const meta of [
    { sceneGraph }, short, meshRoom(walls(shape).slice(1)), meshRoom(high), { sceneGraph: mixed, roomMesh },
    { sceneGraph, roomMesh: { ...roomMesh, epoch: roomMesh.epoch + 1 } },
    { sceneGraph, roomMesh: { ...roomMesh, positions: shifted } },
    { sceneGraph, roomMesh: { ...roomMesh, indices: roomMesh.indices.slice(0, 6) } },
    { sceneGraph: { ...sceneGraph, source: 'webxr' }, roomMesh },
  ]) {
    const result = plan(meta)
    assert.equal(result.areaM2, null)
    assert.equal(result.floorZ, null)
    assert.equal(result.ceilingZ, null)
    assert.equal(result.rooms.length, 0)
    assert.deepEqual(result.missingCoverage, ['floor', 'ceiling', 'walls'])
  }
})

// The SDK may pad all the walls beyond both horizontal levels, even though
// independent triangles cover those levels and run up the wall faces.
function nativeShell() {
  const loop: Pair[] = [[0, 0], [4, 0], [4, -2], [0, -2]]
  const records = walls(loop)
  for (const { corners } of records) {
    for (const p of corners) p[1] = p[1] ? 3.8 : -0.25
  }
  for (const p of records[0]!.corners) if (p[0] === 4) p[0] += 0.12
  const meta = meshRoom(records, 4)
  meta.roomMesh.indices.length = 12
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    meta.roomMesh.indices.push(i, j, i + 4, j, i + 4, j + 4)
  }
  return { meta, records }
}

test('measured vertical returns can corroborate padded Quest wall extents and trim a crossing', () => {
  const { meta } = nativeShell()
  const raw = structuredClone(meta)
  const result = plan(meta)
  assert.equal(result.areaM2, 8)
  assert.equal(result.rooms[0]?.method, 'wall-loop')
  assert.equal(result.ceilingHeightM, 2.48)
  assert.match(result.disclaimer, /extent/i)
  assert.deepEqual(result.rooms[0]?.meshFit, { adjustedExtents: true })
  assert.deepEqual(meta, raw)
})

test('never pad across a break, silently trim a contour or trust only horizontal returns', () => {
  const { meta, records } = nativeShell()
  const noVertical = structuredClone(meta)
  noVertical.roomMesh.indices.length = 12
  const mixed = structuredClone(meta)
  mixed.sceneGraph.planes[0]!.boundary = 'contour'
  const missingWall = structuredClone(meta)
  missingWall.roomMesh.indices.length -= 6
  const stale = structuredClone(meta)
  stale.roomMesh.epoch++
  const gap = structuredClone(records)
  for (const p of gap[0]!.corners) if (p[0]! > 4) p[0] = 3.90
  const partial = structuredClone(records)
  for (const p of partial[1]!.corners) if (p[1]! < 0) p[1] = 0.15
  for (const broken of [noVertical, mixed, missingWall, stale,
    ...[gap, partial, [...records, records[2]!], records.slice(1)].map(r => ({
      roomMesh: meta.roomMesh, sceneGraph: meshRoom(r).sceneGraph,
    }))]) assert.equal(plan(broken).areaM2, null)
})

function pierShell(continuous: boolean, omit: number[] = []) {
  // A short pier protrudes from a backing wall. Its cap separates two
  // full-height returns. The mesh samples the whole perimeter except omit.
  const ring: Pair[] = [[0, 0], [4, 0], [4, -2], [2.12, -2], [2.12, -1.35], [2, -1.35], [2, -2], [0, -2]]
  const segments = walls(ring)
  if (continuous) {
    segments[2] = walls([[4, -2], [0, -2]])[0]!
    segments.splice(6, 1)
  }
  for (const { corners } of segments) for (const p of corners) p[1] = p[1] ? 3.8 : -0.25
  const meta = meshRoom(segments, 4)
  meta.roomMesh.indices.length = 12
  for (const [i, [x, z]] of ring.entries()) {
    if (omit.includes(i)) continue
    const [u, v] = ring[(i + 1) % ring.length]!
    const n = meta.roomMesh.positions.length / 3
    meta.roomMesh.positions.push(x, 0, z, u, 0, v, x, 2.5, z, u, 2.5, v)
    meta.roomMesh.indices.push(n, n + 1, n + 2, n + 1, n + 2, n + 3)
  }
  return meta
}

test('a measured pier can meet a continuous backing wall without losing its two corners', () => {
  for (const continuous of [false, true]) {
    const result = plan(pierShell(continuous))
    assert.equal(result.areaM2, 7.92)
    assert.equal(result.rooms[0]?.polygon.length, 8)
    assert.equal(plan(pierShell(continuous, [3, 5])).areaM2, null)
    assert.equal(plan(pierShell(continuous, [4])).areaM2, null)
  }
})

test('a single occluded pier side needs the opposite side and cap and must be disclosed', () => {
  const partial = plan(pierShell(false, [3]))
  assert.equal(partial.areaM2, 7.92)
  assert.match(partial.disclaimer, /occluded/i)
  const room = partial.rooms[0]!
  const edge = room.meshFit?.rescanEdge
  assert.ok(edge !== undefined)
  assert.ok([edge, (edge + 1) % room.polygon.length].every(i => Math.abs(room.polygon[i]![0] - 2.12) < .001))
  assert.equal(plan(pierShell(false, [2])).areaM2, null)
})
