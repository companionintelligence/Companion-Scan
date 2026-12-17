import test from 'node:test'
import { spaceUnit, dimensions } from '../../../src/explore/model.ts'
import { BufferGeometry, Float32BufferAttribute } from 'three'
import { roomCutaway } from '../../../src/explore/cutaway.ts'
import assert from 'node:assert/strict'
import { inspectRoom, readRoomResponse, roomByteLimit } from '../../../src/explore/room-model.ts'
import { roomSource, roomPending, roomStatus, type RoomJob } from '../../../src/explore/room-job.ts'

const anchor = {
  role: 'surface',
  tag: 'FLOOR',
  id: 'f',
  nodeName: 'Floor',
  size: [3, 0, 4],
  rotation: [0, 0, 0, 1],
  center: [1, 1, 2],
  corners: [
    [0, 1, 0],
    [3, 1, 0],
    [3, 1, 4],
    [0, 1, 4],
  ],
}
function file(patch: Record<string, unknown> = {}) {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 2,
    scenes: [{ nodes: [0, 1] }, { nodes: [2] }, { nodes: [3] }],
    nodes: [
      { mesh: 0, extras: anchor },
      { mesh: 0, extras: { ...anchor, id: 'c', tag: 'CEILING', center: [1, 4.3, 2] } },
      { mesh: 1 },
      { mesh: 0 },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 } }] },
      { primitives: [{ mode: 0, attributes: { POSITION: 0 } }] },
    ],
    accessors: [{ type: 'VEC3', count: 3, componentType: 5126, bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
    extras: {
      roomReconstruction: { version: 1, source: 'planes', photo: 0.65, estimated: 0.3, missing: 0.05 },
    },
    ...patch,
  })
  const n = Math.ceil(json.length / 4) * 4
  const bytes = new ArrayBuffer(28 + n + 36)
  new Uint32Array(bytes, 0, 5).set([0x46546c67, 2, bytes.byteLength, n, 0x4e4f534a])
  new Uint8Array(bytes, 20, n).set(new TextEncoder().encode(json.padEnd(n)))
  new Uint32Array(bytes, 20 + n, 2).set([36, 0x004e4942])
  return bytes
}
test('the default textured view, points and measured floor do not depend on scene names or order', () => {
  const model = inspectRoom(file())
  assert.deepEqual(model.scenes, { room: 2, bounds: 0, points: 1 })
  assert.equal(model.plan?.areaM2, 12)
  assert.equal(model.plan?.ceilingHeightM, 3.3)
  assert.equal(model.plan?.rooms[0].polygon[2][1], -4)
  assert.equal(model.texture, 0.65)
  assert.equal(model.estimated, 0.3)
  assert.equal(model.missing, 0.05)
  assert.equal(model.pointCount, 3)
  assert.equal(model.hasField, false)
})
test('a point-only capture opens the cloud before the measurement proxies, with a damaged field isolated', () => {
  const model = inspectRoom(
    file({
      scene: 0,
      scenes: [{ nodes: [2] }, { nodes: [0, 1] }],
      extras: { companionField: { version: 1 } },
    }),
  )
  assert.deepEqual(model.scenes, { points: 0, bounds: 1 })
  assert.equal(model.fieldDamaged, true)
  assert.equal(model.hasField, false)
})
test('invalid geometry, cycles, URL references and oversized responses fail before rendering', async () => {
  for (const patch of [
    { images: [{ uri: 'https://invalid.example/file' }] },
    { buffers: [{ uri: 'x' }] },
    { nodes: [{ children: [0] }] },
    { bufferViews: [{ buffer: 0, byteLength: 40 }] },
    { accessors: [{ count: 1e9 }] },
  ])
    assert.throws(() => inspectRoom(file(patch)))
  const bytes = file()
  await assert.rejects(
    readRoomResponse(new Response(bytes, { headers: { 'content-length': String(roomByteLimit + 1) } })),
  )
  assert.deepEqual(await readRoomResponse(new Response(bytes)), bytes)
})
test('jobs are matched to the exact scan and relative model URL, preserving a prior successful build', () => {
  const model = '/scans/my%20scan.glb/room.glb'
  const good: RoomJob = {
    type: 'room-reconstruct',
    status: 'completed',
    createdAt: '2026-12-12',
    jobId: '1',
    scanId: 's',
    artifacts: [{ type: 'room-model', url: model, label: 'room', metadata: { fieldNote: 'Too few frames' } }],
  }
  const skipped: RoomJob = {
    ...good,
    createdAt: '2026-12-13',
    jobId: '2',
    outcome: 'skipped',
    result: 'Missing files',
  }
  const source = roomSource('place', 's', 'my scan.glb', [good, skipped])!
  assert.equal(source.model, model)
  assert.equal(source.built, true)
  assert.equal(source.latest, skipped)
  assert.match(roomStatus(source.latest, model), /Missing files/)
  assert.equal(roomStatus(good, model), 'Too few frames')
  assert.match(roomStatus({ ...good, status: 'failed', error: 'timed out' }, model), /timed out/)
  assert.equal(roomPending({ ...good, status: 'queued' }), true)
  assert.equal(roomSource('place', 's', '../scan.glb'), undefined)
  assert.equal(roomSource('place', 's', 'private.glb', [good])?.built, false)
  assert.equal(roomSource('place', 'another', 'my scan.glb', [good])?.built, false)
  assert.equal(roomSource('place', 's', 'my scan.glb', [skipped])?.built, false)
})

test('measured nodes in server builds have no proxy meshes and request generated outlines', () => {
  const model = inspectRoom(
    file({ scene: 0, scenes: [{ nodes: [0] }, { nodes: [1] }], nodes: [{ mesh: 0 }, { extras: anchor }] }),
  )
  assert.equal(model.measuredOnly, true)
  assert.equal(model.scenes.bounds, 1)
  assert.equal(model.reconstructed, 'planes')
  assert.equal(model.plan?.areaM2, 12)
})

test('cutaway keeps the floor and freestanding geometry while hiding camera-facing walls in either winding', () => {
  const path = [
    [-2, -1],
    [2, -1],
    [2, 1],
    [-2, 1],
  ]
  for (const floor of [path, [...path].reverse()]) {
    const geometry = new BufferGeometry()
    const xyz = [
      -2, 0, -1, 2, 0, -1, -2, 0, 1, -2, 0, -1, 2, 0, -1, -2, 3, -1, -2, 0, 1, 2, 0, 1, -2, 3, 1, -1, 0, 0.9,
      1, 0, 0.9, 0, 1, 0.4,
    ]
    geometry.setAttribute('position', new Float32BufferAttribute(xyz, 3))
    const cut = roomCutaway(geometry, floor)!
    const indices = () => Array.from(geometry.index!.array)
    cut(true, { x: 0, z: 1 })
    assert.deepEqual(indices(), [0, 1, 2, 3, 4, 5, 6, 7, 6, 9, 10, 11])
    cut(true, { x: 0, z: -1 })
    assert.deepEqual(indices(), [0, 1, 2, 3, 4, 3, 6, 7, 8, 9, 10, 11])
    cut(false, { x: 0, z: -1 })
    assert.deepEqual(indices(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  }
})

test('solver output and estimated units do not turn into confirmed metric readings', () => {
  const model = (scale: string) =>
    inspectRoom(file({ extras: { roomReconstruction: { version: 1, source: 'field', scale } } }))
  const plan = { floorZ: 0, walls: [], rooms: [] }
  const rel = model('relative')
  assert.equal(spaceUnit({ plan, scaleKind: 'metric', bundle: rel }), 'units')
  assert.equal(dimensions(rel.anchors[0], 'units'), '4.00 × 3.00 units')
  const unit = spaceUnit({ plan, bundle: model('estimated-metric') })
  assert.equal(unit, 'm-estimated')
  assert.equal(dimensions(rel.anchors[0], unit), '≈ 4.00 × 3.00 m')
  assert.equal(spaceUnit({ plan: { ...plan, units: 'cloud' } }), 'units')
})
