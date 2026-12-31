/**
 * The Room page's rough plan (wave 29's 0011, src/project/room-plan.ts): the floor read from the scan's own model and the
 * things the walk named, in the walk's frame.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_room_plan.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { modelPoints, planFile, planRoom, readRoomTiles, stoodSquare, ROOM_PLAN_MAX_BYTES } from '../../../src/project/room-plan.ts'
import { readInventory, roomModel } from '../../../src/project/room-model.ts'
import { planCaptionOf } from '../../../src/ui/fp/room-copy.ts'
import type { OptimizationManifest } from '../../../src/viewer/world-rules.ts'
import type { Project, WorldProject } from '../../../src/world/types.ts'
import { roomGlb } from '../../support/room-glb.ts'

/** The spec's room: 4 x 3 m of dots round the model's origin. */
const ROOM = new Uint8Array(roomGlb([{ id: 'sofa', label: 'sofa', confidence: 0.9, size: [2, 0.9, 0.9], at: [-0.8, 0.45, -1] }]))

const file = (filename: string, bytes: number) => ({ filename, bytes, draco: false, quantized: true, points: 1, voxelM: 0.1 })
const manifest = (optimized: number, lods: number[] = []): OptimizationManifest =>
  ({ artifacts: { optimized: file('a.opt.glb', optimized), lods: lods.map((bytes, i) => file(`a.lod${lods.length - i}.glb`, bytes)) } })

/** A GLB with one mesh of three points, under these nodes. */
function glb(nodes: unknown[], points: ArrayBufferView, accessor: Record<string, unknown>, stride?: number): Uint8Array {
  const bin = Buffer.from(points.buffer)
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes,
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    accessors: [{ bufferView: 0, count: 3, type: 'VEC3', ...accessor }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length, ...(stride ? { byteStride: stride } : {}) }],
    buffers: [{ byteLength: bin.length }],
  }))
  const text = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(28 + text.length + bin.length, 8)
  header.writeUInt32LE(text.length, 12)
  header.write('JSON', 16)
  const chunk = Buffer.alloc(8)
  chunk.writeUInt32LE(bin.length, 0)
  chunk.write('BIN\0', 4)
  return new Uint8Array(Buffer.concat([header, text, chunk, bin]))
}

const FLOATS = { componentType: 5126 }
const near = (found: number[], wanted: number[]): void => {
  assert.equal(found.length, wanted.length)
  found.forEach((value, i) => assert.ok(Math.abs(value - wanted[i]!) < 1e-3, `${i}: ${value} for ${wanted[i]}`))
}

test('the model\'s points come out where the model puts them, under moved, turned and scaled nodes', () => {
  const nodes = [
    { translation: [10, 0, 0], children: [1] },
    // A quarter turn about the vertical: x goes to -z.
    { rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2], mesh: 0 },
  ]
  near(modelPoints(glb(nodes, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), FLOATS)), [10, 0, -2, 10, 2, 0, 12, 0, 0])
})

test('the optimizer\'s whole-number points read as the floats they stand for', () => {
  // As the optimizer writes them: normalized shorts, padded to a multiple of 4, with the node's scale giving the size back.
  const shorts = new Int16Array([32767, 0, 0, 0, 0, -32767, 0, 0, 0, 0, 16384, 0])
  near(modelPoints(glb([{ mesh: 0, scale: [3, 3, 3] }], shorts, { componentType: 5122, normalized: true }, 8)), [3, 0, 0, 0, -3, 0, 0, 0, 1.5])
})

test('the LiDAR depth and the layers the server makes are not the walk\'s points', () => {
  const points = new Float32Array(9)
  assert.equal(modelPoints(glb([{ mesh: 0, extras: { type: 'lidar_depth_points' } }], points, FLOATS)).length, 0)
  assert.equal(modelPoints(glb([{ mesh: 0, extras: { layer: { id: 'splat' } } }], points, FLOATS)).length, 0)
  assert.equal(modelPoints(glb([{ mesh: 0, extras: { type: 'slam_feature_points' } }], points, FLOATS)).length, 9)
})

test('the plan reads the model that keeps every point and a thinned one only when that is too big', () => {
  assert.equal(planFile('a.glb', null), 'a.glb', 'not optimized yet: the scan\'s own')
  assert.equal(planFile('a.glb', manifest(400_000, [200_000, 300_000])), 'a.opt.glb')
  assert.equal(planFile('a.glb', manifest(ROOM_PLAN_MAX_BYTES + 1, [200_000, 300_000])), 'a.lod1.glb', 'the finest, which is last')
  assert.equal(planFile('a.glb', manifest(ROOM_PLAN_MAX_BYTES + 1, [ROOM_PLAN_MAX_BYTES + 1])), null)
})

test('a room\'s floor is read from its model; one that can\'t be read or is too big draws no plan', async () => {
  const server = (files: Record<string, () => Response>) => {
    const asked: string[] = []
    return { asked, request: (path: string) => { asked.push(path); return Promise.resolve(files[path]?.() ?? new Response(null, { status: 404 })) } }
  }
  const own = server({ '/scans/a.glb': () => new Response(ROOM) })
  const tiles = await readRoomTiles('a.glb', own.request)
  assert.deepEqual(own.asked.slice(0, 2), ['/scans/a.glb/manifest', '/scans/a.glb'])
  assert.match(own.asked[2]!, /^\/scans\/a\.floor-plan\.manifest\.json/, 'then the walls, if the server has drawn them')
  assert.equal(tiles?.shape, undefined)
  assert.ok(tiles)
  // 4 x 3 m in half metre tiles, its corner at the model's (-2, -1.5).
  assert.deepEqual([tiles.cols, tiles.rows, Math.round(tiles.originX), tiles.originZ], [8, 6, -2, -1.5])
  assert.ok(tiles.tiles.every((tile) => tile === 'seen'))

  const opt = server({ '/scans/a.glb/manifest': () => Response.json(manifest(1000)), '/scans/a.opt.glb': () => new Response(ROOM) })
  assert.ok(await readRoomTiles('a.glb', opt.request))
  assert.deepEqual(opt.asked.slice(0, 2), ['/scans/a.glb/manifest', '/scans/a.opt.glb'])

  assert.equal(await readRoomTiles('a.glb', server({}).request), null)
  assert.equal(await readRoomTiles('a.glb', server({ '/scans/a.glb': () => new Response('not a model') }).request), null)
  assert.equal(await readRoomTiles('a.glb', server({ '/scans/a.glb': () => new Response(ROOM, { headers: { 'content-length': String(ROOM_PLAN_MAX_BYTES + 1) } }) }).request), null)
  assert.equal(await readRoomTiles('a.glb', () => Promise.reject(new Error('offline'))), null)
})

test('the things stand on the floor of the walk that named them, whichever way that walk was lined up', () => {
  // The scan stands in the place turned half round and 10 m along x, so the place's (9, 0, 2) is the walk's (1, 0, -2).
  const localToWorld = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 10, 0, 0, 1]
  const scan = (scanId: string, matrix: number[], capturedAt: string) => ({
    scanId, areaId: 'living', filename: `${scanId}.glb`, capturedAt, localToWorld: matrix, calibrationStatus: 'verified', detectionCount: 2,
  })
  const thing = (id: string, scanId: string, extra: Record<string, unknown> = {}) => ({
    id: `${scanId}:${id}:lod`, label: id, labelSource: 'scan', confidence: 0.9, position: { x: 9, y: 0, z: 2 }, scanId, scanIds: [scanId], photos: [], ...extra,
  })
  const model = roomModel({
    place: { projectId: 'home', name: 'Home', areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }] } as unknown as Project,
    world: {
      worldId: 'w', projectId: 'home', things: [], jobs: [], editPatches: [], comments: [],
      scans: [scan('s-new', localToWorld, '2026-12-15T10:00:00Z'), scan('s-old', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], '2026-12-01T10:00:00Z')],
    } as unknown as WorldProject,
    roomId: 'living',
    inventory: readInventory([
      thing('desk', 's-new', { facts: { lengthMm: 1200, widthMm: 900, heightMm: 800 } }),
      thing('toy', 's-new', { confidence: 0.5 }),
      thing('curtain', 's-new', { position: null }),
      thing('lamp', 's-old'),
    ]),
  })
  assert.ok(model)
  assert.equal(model.lead?.scanId, 's-new')
  assert.deepEqual(model.onPlan.map(({ label, x, z, size, unsure }) => [label, x, z, size, unsure]), [
    ['desk', 1, -2, Math.hypot(1.2, 0.9, 0.8), false],
    ['toy', 1, -2, 0, true],
  ], 'the thing with no spot and the older scan\'s are not on it')

  const tiles = { cols: 8, rows: 6, tiles: Array(48).fill('seen'), floorY: 0, originX: -1, originZ: -3 }
  const room = planRoom('Living room', tiles, [...model.onPlan, { ...model.onPlan[0]!, id: 'far', x: 40 }])
  assert.deepEqual(room.things?.map(({ name, x, y }) => [name, x, y]), [['Desk', 4, 2], ['Toy', 4, 2]], 'a thing off the floor is left out')
})

// ── The walls the phone measured ─────────────────────────────────────

/** The server's floor plan of the 4 x 3 m room, in plan axes (u, v) = (x, -z). `method` says how its floor was found. */
const wallPlan = (method: string, extra: Record<string, unknown> = {}) => ({
  version: 1, frame: 'scan', units: 'm', floorY: 0, areaM2: 12,
  walls: [
    { x1: -2, y1: 1.5, x2: 2, y2: 1.5 }, { x1: 2, y1: 1.5, x2: 2, y2: -1.5 }, { x1: 2, y1: -1.5, x2: -2, y2: -1.5 }, { x1: -2, y1: -1.5, x2: -2, y2: 1.5 },
  ],
  openings: [{ kind: 'door', x1: -1, y1: 1.5, x2: 0, y2: 1.5 }],
  rooms: [{ method, polygon: [[-2, 1.5], [2, 1.5], [2, -1.5], [-2, -1.5]] }],
  objects: [{ footprint: [[-1, 0], [1, 0], [1, -1], [-1, -1]] }, { footprint: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]] }],
  ...extra,
})

const withPlan = (plan: unknown, status = 'ok') => (path: string): Promise<Response> => {
  if (path === '/scans/a.glb') return Promise.resolve(new Response(ROOM))
  if (path.startsWith('/scans/a.floor-plan.manifest.json')) return Promise.resolve(Response.json({ status, createdAt: '2026-12-30T10:00:00Z' }))
  if (path.startsWith('/scans/a.floor-plan.json')) return Promise.resolve(Response.json(plan))
  return Promise.resolve(new Response(null, { status: 404 }))
}

const rounded = (loop: ReadonlyArray<readonly [number, number]>) => loop.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10])

test('a room whose walls close is drawn from them, with its door and the furniture that was measured', async () => {
  const tiles = await readRoomTiles('a.glb', withPlan(wallPlan('wall-loop')))
  const room = planRoom('Kitchen', tiles!, [])
  assert.equal(room.measured, true)
  // 4 x 3 m from the room's corner, in half metre tiles.
  assert.deepEqual(rounded(room.outline![0]!), [[0, 0], [8, 0], [8, 6], [0, 6]])
  assert.equal(room.walls!.length, 4)
  assert.deepEqual(room.openings!.map(({ kind, line }) => [kind, ...line.map((n) => Math.round(n * 10) / 10)]), [['door', 2, 0, 4, 0]])
  assert.equal(room.furniture!.length, 1, 'the small thing on the table isn\'t furniture')
  assert.equal(tiles!.shape!.areaM2, 12)
  // Only a headset's plan has this method, so the caption names no phone.
  assert.equal(planCaptionOf(room.measured === true, tiles!.shape!.areaM2), 'Drawn from the measured walls. 12.0 m².')
})

test('a floor that is only the patch the phone tracked is not taken for the room, and has no area', async () => {
  const tiles = await readRoomTiles('a.glb', withPlan(wallPlan('scene-plane', { rooms: [{ method: 'scene-plane', polygon: [[0, 0], [1, 0], [1, 1], [0, 1]] }] })))
  const room = planRoom('Kitchen', tiles!, [])
  assert.equal(room.measured, undefined)
  assert.deepEqual(rounded(room.outline![0]!), [[0, 0], [8, 0], [8, 6], [0, 6]])
  assert.equal(tiles!.shape!.areaM2, null)
})

test('a plan in another frame, of unknown size or not drawn leaves the room to its own outline', async () => {
  for (const request of [
    withPlan(wallPlan('wall-loop', { frame: 'cloud' })), withPlan(wallPlan('wall-loop', { units: 'cloud' })), withPlan(wallPlan('wall-loop'), 'skipped'), withPlan('not a plan'),
  ]) {
    const tiles = await readRoomTiles('a.glb', request)
    assert.ok(tiles)
    assert.equal(tiles.shape, undefined)
    assert.equal(planRoom('Kitchen', tiles, []).outline!.length, 1)
  }
})

test('a room lined up at a slant stands square on the page with its things and walls still in place', async () => {
  const angle = 25 * Math.PI / 180
  const [c, s] = [Math.cos(angle), Math.sin(angle)]
  const slanted = [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 10, 0, 5, 1]
  const floor = await readRoomTiles('a.glb', withPlan(wallPlan('wall-loop')), slanted)
  const [square] = stoodSquare([floor!])
  // What stands half a metre in from both walls of the room's own (-2, -1.5) corner, put where the scan was put.
  const corner = { x: 10 - 1.5 * c + s, z: 5 - 1.5 * s - c }
  const room = planRoom('Kitchen', square!, [{ id: 'lamp', label: 'lamp', ...corner, size: 1, confidence: 1, unsure: false }])
  assert.ok(room.outline![0]!.every(([x, y], i, loop) => {
    const [nx, ny] = loop[(i + 1) % loop.length]!
    return Math.abs(x - nx) < 0.05 || Math.abs(y - ny) < 0.05
  }), 'its sides run across and down the page')
  const lamp = room.things![0]!
  assert.ok(room.outline![0]!.some(([x, y]) => Math.abs(Math.abs(x - lamp.x) - 1) < 0.1 && Math.abs(Math.abs(y - lamp.y) - 1) < 0.1), 'the lamp is a tile in from its corner')
})
