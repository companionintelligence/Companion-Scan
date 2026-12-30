import { test } from 'node:test'
import { deepStrictEqual as equal, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { questBoxUpdate, questCamera, questRoom, questRoomBoxes } from '../../../server/quest_room.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { buildScenePlan, scenePlanSource } from '../../../server/floor_plan.ts'
import { planeOutline } from '../../../src/ar/scene-geometry.ts'

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))
const camera = questCamera(fixture.meta)!
const original = fixture.finalize.room
const parse = (raw: unknown) => questRoom(raw, [camera])

const box = { id: 'quest-1', epoch: 7, reviewedByUser: true, label: '茶几', center: [1, .5, -2], size: [.02, 1, 20], yaw: -Math.PI / 2 }

test('Quest manual boxes retain the reflected frame and use the standard sidecar shape', () => {
  const detections = questRoomBoxes([{ ...box, epoch: 7, rawImage: 'discard', confidence: .1 }], 7)
  ok(detections)
  equal(readSidecarDetections(detections), detections)
  const [d] = detections
  equal([d.worldPos, d.obb?.center], Array(2).fill({ x: 1, y: .5, z: -2 }))
  equal([d.label, d.objectId, d.labelSource, d.origin, d.placement, d.obb?.basis, d.reviewedByUser],
    ['茶几', 'quest-1', 'user', 'user', 'manual', 'manual', true])
  equal(d.worldRot, d.obb?.rotation)
  ok(Math.abs(d.worldRot!.y + Math.SQRT1_2) < 1e-8)
  ok(!JSON.stringify(detections).includes('discard'))
  const limit = Array.from({ length: 32 }, (_, i) => ({
    ...box, id: 'quest-' + i, label: '🍳'.repeat(48), center: [-100, 100, 0], yaw: i ? Math.PI : -Math.PI,
  }))
  equal(questRoomBoxes(limit, 7)?.length, 32)
  equal(questRoomBoxes([...limit, { ...box, id: 'extra' }], 7), null)
})

test('Quest manual boxes fail as one optional group with no mutation or partial acknowledgments', () => {
  for (const raw of [null, undefined, true, {}, [], [box, box], [null], [box, false]]) {
    equal(questRoomBoxes(raw, 7), null)
  }
  for (const invalid of [
    { epoch: 8 }, { epoch: undefined }, { reviewedByUser: false }, { reviewedByUser: undefined }, { id: '' }, { id: '../x' }, { id: 'q'.repeat(129) },
    { label: ' ' }, { label: 'a\nb' }, { label: 'a\u0085b' }, { label: '\u2028' }, { label: '\ud800' },
    { label: '🍳'.repeat(49) }, { center: [1, 2] }, { center: [NaN, 0, 0] }, { center: [-100.01, 0, 0] },
    { size: [1, .019, 2] }, { size: [20.001, 2, 2] }, { size: ['1', 1, 1] }, { yaw: null },
    { yaw: NaN }, { yaw: Math.PI + 1e-7 }, { yaw: -Infinity },
  ]) equal(questRoomBoxes([box, { ...box, id: 'second', ...invalid }], 7), null)
})

test('Quest box receipts prevent restoring a deleted detection, even on reordered retries', () => {
  const second = { ...box, id: 'quest-2' }
  const first = questBoxUpdate([box, second], 7, {})
  ok(first?.patch)
  const edited = { ...first.patch, detections: [], detectionCount: 0 }
  equal(questBoxUpdate([second, box], 7, edited), { count: 2, patch: null })
  equal(questBoxUpdate([box], 7, edited), null)
  equal(questBoxUpdate([{ ...box, epoch: 8 }, { ...second, epoch: 8 }], 8, edited), null)
  equal(questBoxUpdate([box], 7, { detections: 'unrecognized' }), null)
  equal(questBoxUpdate([{ ...box, id: 'table_001' }], 7, { detections: [{ label: 'table' }] }), null)
})

test('Kotlin room: retain metric outlines, plane poses and opening orientation, never IDs or extra metadata', () => {
  const room = structuredClone(original)
  room.planes[0].uuid = 'device-local'
  room.planes[0].extra = { email: 'sensitive' }
  const sceneGraph = parse(room)
  ok(typeof sceneGraph !== 'string')
  ok(!JSON.stringify(sceneGraph).includes('sensitive') && !JSON.stringify(sceneGraph).includes('device-local'))
  for (const p of sceneGraph.planes) {
    const back = planeOutline(p.pose, p.polygon).flat()
    p.outline.flat().forEach((v, i) => ok(Math.abs(back[i]! - v) < 1e-6))
  }
  equal(sceneGraph.planes.at(-1)?.boundary, 'extent')
  equal(sceneGraph.planes.at(-1)?.semanticLabel, 'door')
  const plan = buildScenePlan(scenePlanSource({ sceneGraph })!)
  equal([plan.areaM2, plan.perimeterM, plan.ceilingHeightM, plan.wallCount], [12, 14, 2.5, 4])
  equal(plan.walls.map(w => w.lengthM), [4, 3, 4, 3])
})

test('Kotlin room: camera epoch, pose, origin, units and coordinate convention are required', () => {
  for (const change of [{ alignedToScan: false }, { source: 'manual' }, { coordinates: 'local' }, { units: 'ft' }, { epoch: -1 }]) {
    equal(parse({ ...original, ...change }), 'invalid')
  }
  for (const change of [{ epoch: 0.5 }, { pose: null }, { pose: { ...fixture.meta.pose, position: { x: Infinity, y: 1, z: 1 } } }]) {
    equal(questCamera({ ...fixture.meta, ...change }), null)
  }
  for (const cameras of [[], undefined, [camera, null], [{ ...camera, epoch: 4 }],
    [{ ...camera, position: { x: 1, y: 1.6, z: 1 } }]]) {
    equal(questRoom(original, cameras), 'epoch-mismatch')
  }
})

test('Kotlin room: decline nonstructural, malformed, out-of-scale and self-crossing polygons', () => {
  const floor = original.planes[0]
  for (const invalid of [null, { label: 'Desk' }, { boundary: 'raw' }, { corners: [[1, 1, 1]] },
    { label: 'Wall' }, { corners: [[0, 0, 0], [0, 0, 1], [1000, 0, 1]] },
    { corners: [[0, 0, 0], [0, 0, 1], [1, 0, 2], [1, 1, 0]] },
    { corners: [[0, 0, 0], [3, 0, 2], [0, 0, 3], [4, 0, 0]] },
    { corners: Array(129).fill([0, 0, 0]) }]) {
    equal(parse({ ...original, planes: [invalid && { ...floor, ...invalid }, original.planes[2]] }), 'invalid')
  }
  equal(parse({ ...original, planes: Array(97).fill(original.planes[2]) }), 'invalid')
  equal(parse({ ...original, planes: [original.planes[1]] }), 'invalid')
})

test('Kotlin room: disjoint and adjacent floor patches stay metric, overlapping or repeated ones cannot inflate area', () => {
  const floor = original.planes[0]
  const second = (offset: number) => ({ ...original, planes: [floor, {
    ...floor, corners: floor.corners.map(([x, y, z]: number[]) => [x! + offset, y, z]),
  }] })
  for (const offset of [0, 1, -2, 3.9]) equal(parse(second(offset)), 'invalid')
  for (const offset of [4, 5]) {
    const sceneGraph = parse(second(offset))
    ok(typeof sceneGraph !== 'string')
    equal(buildScenePlan(scenePlanSource({ sceneGraph })!).areaM2, 24)
  }
})

test('Kotlin room: a concave room and reversed winding preserve the same footprint', () => {
  const corners = [[0, 0, 0], [4, 0, 0], [4, 0, -2], [2, 0, -2], [2, 0, -3], [0, 0, -3]]
  for (const outline of [corners, [...corners].reverse()]) {
    const sceneGraph = parse({ ...original, planes: [{ ...original.planes[0], corners: outline }] })
    ok(typeof sceneGraph !== 'string')
    const plan = buildScenePlan(scenePlanSource({ sceneGraph })!)
    equal([plan.areaM2, plan.perimeterM, plan.ceilingHeightM], [10, 14, null])
  }
})

test('Meta XR repeated boundary prefixes do not inflate room perimeter or floor area', () => {
  const room = structuredClone(original)
  const p = room.planes[0].corners
  const tail = p.slice(0, 3)
  p.push(...tail)
  equal(parse(room), parse(original))
  p[p.length - 1] = [0, 0, 0.123]
  equal(parse(room), 'invalid')
})

test('an explicit two-ray sync point becomes a plan tag, a stale mark cannot discard the room',()=>{
  const syncAnchor={label:'Sync point',epoch:original.epoch,position:{x:.5,y:0,z:-.5},forward:{x:1,y:0,z:0}}
  const graph=parse({...original,syncAnchor:{...syncAnchor,rawId:'private'}})
  ok(typeof graph!=='string')
  equal(graph.syncAnchor,syncAnchor)
  const plan=buildScenePlan(scenePlanSource({sceneGraph:graph})!)
  equal(plan.syncAnchor,syncAnchor)
  equal(plan.objects?.map(o=>[o.label,o.u,o.v]),[['Sync point',.5,.5]])
  const stale=parse({...original,syncAnchor:{...syncAnchor,epoch:100}})
  ok(typeof stale!=='string')
  equal(stale.syncAnchor,undefined)
})

test('replayed walls can change winding and start vertex, nearby parallel walls remain distinct', () => {
  const wall = original.planes.find((p: { label: string }) => p.label === 'Wall')
  const [a, b, c, d] = wall.corners
  const repeated = { ...wall, corners: [b, a, d, c] }
  const other = { ...wall, corners: wall.corners.map(([x,y,z]:number[]) => [x! + .01, y, z! + .01]) }
  const baseline = parse(original)
  equal(parse({ ...original, planes: [...original.planes, repeated] }), baseline)
  const room = parse({ ...original, planes: [...original.planes, repeated, other] })
  ok(typeof room !== 'string')
  equal(room.planes.length, original.planes.length + 1)
})

test('flag weak Quest overlap without rejecting a brief trip through the doorway', () => {
  const out = { ...camera, position: { ...camera.position, x: 103 } }
  const walk = (inside: number) => questRoom(original, Array.from({ length: 20 }, (_, i) => i < inside ? camera : out))
  equal(walk(0), 'epoch-mismatch')
  equal(walk(1), 'epoch-mismatch')
  const brief = walk(18)
  ok(typeof brief !== 'string')
  equal(brief.poseSupport, { inside: 18, total: 20 })
  equal(walk(20), parse(original))
})

test('partial coverage is reported on the plan without deleting a connected multi-room walk', () => {
  const nextRoom = { ...camera, position: { ...camera.position, x: 7 } }
  const graph = questRoom(original, [camera, camera, nextRoom, nextRoom])
  ok(typeof graph !== 'string')
  const plan = buildScenePlan(scenePlanSource({ sceneGraph: graph })!)
  equal(plan.poseSupport, { inside: 2, total: 4 })
  equal(plan.wallCount, 4)
})
