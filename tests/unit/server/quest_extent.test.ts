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
