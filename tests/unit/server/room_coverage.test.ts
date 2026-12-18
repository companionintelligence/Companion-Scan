import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { Document, NodeIO } from '@gltf-transform/core'
import sharp from 'sharp'
import { planePatches } from '../../../scripts/lib/room-patches.mjs'
import { asFaces } from '../../../scripts/lib/room-geometry.mjs'
import { replayTrackedRoom } from '../../../scripts/replay-tracked-room.mjs'
import { questRoom, questCamera } from '../../../server/quest_room.ts'
import { reconstructRoom } from '../../../server/room/reconstruct.ts'
import { writeSession } from './layers_fixture.ts'

const camera = {
  position: [0, 0, 0],
  transform: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  w: 160,
  h: 160,
  fx: 120,
  fy: 120,
  cx: 80,
  cy: 80,
}
const points = (left: number, right: number, z = -2) => [
  [left, -1, z],
  [right, -1, z],
  [right, 1, z],
  [left, 1, z],
]
const wall = {
  role: 'surface',
  tag: 'WALL',
  id: 'wall',
  rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
  corners: points(-1, 1),
}
const mesh = (left: number, right: number, z = -2) =>
  asFaces({ positions: points(left, right, z).flat(), indices: [0, 1, 2, 0, 2, 3] })

test('measured plane repairs are limited to visible holes and preserve existing triangle identity and openings', () => {
  const native = mesh(-1, 0)
  const opening = { ...wall, tag: 'WINDOW', corners: points(0.5, 1, -1.98) }
  const patches = planePatches(native, [wall, opening], [camera])
  assert.ok(patches.length > 0)
  for (const patch of patches) {
    assert.ok('repair' in patch && patch.repair === 'wall')
    assert.ok(Math.min(...patch.ids) > 3)
    for (const p of [patch.a, patch.b, patch.c]) {
      assert.ok(p.x > 0 && p.x < 0.5)
      assert.ok(Math.abs(p.z + 2) < 0.001 && Math.abs(p.y) <= 1)
    }
  }
  assert.equal(native.length, 2)
  assert.equal(planePatches(mesh(-1, 1), [wall], [camera]).length, 0)
  assert.equal(planePatches(native.concat(mesh(-1, 1, -1)), [wall], [camera]).length, 0)
  assert.equal(planePatches(mesh(5, 6), [wall], [camera]).length, 0)
  assert.equal(planePatches(native, [wall], []).length, 0)
  assert.equal(planePatches(native, [{ ...wall, role: 'object' }], [camera]).length, 0)
})

test('oversized wall extents do not extend repairs above the ceiling or below the floor', () => {
  const level = (tag: string, y: number) => ({
    ...wall,
    tag,
    rotation: [0, 0, 0, 1],
    corners: [
      [-1, y, -2],
      [1, y, -2],
      [1, y, -1],
      [-1, y, -1],
    ],
  })
  const faces = planePatches(mesh(-1, 0), [wall, level('FLOOR', -0.53), level('CEILING', 0.65)], [camera])
  const walls = faces.filter((f) => Math.abs(f.normal.z) > 0.99)
  assert.ok(walls.length > 0)
  for (const f of walls) {
    for (const p of [f.a, f.b, f.c]) assert.ok(p.y >= -0.53 && p.y <= 0.65)
  }
})

test('a room in the tracked stage keeps its own scale despite an existing relative solver cloud', async (t) => {
  const scansDir = await mkdtemp(join(tmpdir(), 'tracked-coverage-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const fixture = JSON.parse(
    await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'),
  )
  const { meta, finalize } = fixture
  const sceneGraph = questRoom(finalize.room, [questCamera(meta)])
  const sessionDir = join(scansDir, 'session')
  const jpg = await sharp({ create: { width: 128, height: 96, channels: 3, background: '#84425f' } })
    .jpeg()
    .toBuffer()
  const file = 'kf-00000.jpg'
  await writeSession(sessionDir, [{ line: { ...meta, file }, files: { [file]: jpg } }])
  const doc = new Document()
  const geometry = doc.createScene().setExtras({ source: 'colmap' })
  const attr = doc
    .createAccessor()
    .setType('VEC3')
    .setBuffer(doc.createBuffer())
    .setArray(new Float32Array([0, 0, 0]))
  const prim = doc.createPrimitive().setMode(0).setAttribute('POSITION', attr)
  geometry.addChild(
    doc.createNode().setExtras({ type: 'slam_feature_points' }).setMesh(doc.createMesh().addPrimitive(prim)),
  )
  const filename = 'room.glb'
  await writeFile(join(scansDir, filename), await new NodeIO().writeBinary(doc))
  const result = await reconstructRoom({ scansDir, filename, sessionDir, metadata: { sceneGraph } })
  assert.equal(result.source, 'planes')
  assert.ok(result.points > 1)
  const data = result
  assert.equal(data.poseSource, 'capture')
  assert.equal(data.scale, 'metric')
  assert.equal(data.pointSource, 'photographed surface samples')
  const room = join(scansDir, 'room.json')
  await writeFile(room, JSON.stringify({ ...finalize.room, epoch: meta.epoch + 1 }))
  const args = ['--session', sessionDir, '--room', room, '--out', join(scansDir, 'output')]
  await assert.rejects(replayTrackedRoom(args), /Rejected room/)
  await writeFile(room, JSON.stringify(finalize.room))
  const checked = await replayTrackedRoom(args)
  assert.equal(checked.verified, true)
  await assert.rejects(replayTrackedRoom(args), { code: 'EEXIST' })
})
