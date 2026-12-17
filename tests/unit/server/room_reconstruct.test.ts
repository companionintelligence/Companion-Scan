import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fs from 'node:fs/promises'
import { Document, NodeIO } from '@gltf-transform/core'
import sharp from 'sharp'
import { roomFile, reconstructRoom } from '../../../server/room/reconstruct.ts'
import { phoneDepth, writeSession } from './layers_fixture.ts'
import { questCamera, questRoom } from '../../../server/quest_room.ts'
import { selectTracking, scanGeometry, cameraFor } from '../../../scripts/lib/room-geometry.mjs'

const rotation = { x: 0, y: 0, z: 0, w: 1 }
const pose = { position: { x: 0, y: 0, z: 0 }, rotation }
const lens = { width: 128, height: 96, fx: 92, fy: 90, cx: 62, cy: 46 }
const file = 'kf-00000.jpg'
const record = { index: 0, file, pose, intrinsics: lens, epoch: 0 }
async function setup(t: TestContext) {
  const scansDir = await fs.mkdtemp(join(tmpdir(), 'room-build-'))
  t.after(() => fs.rm(scansDir, { recursive: true, force: true }))
  const sessionDir = join(scansDir, 'session'),
    filename = 'phone.glb'
  const jpg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#ef8060' } })
    .jpeg()
    .toBuffer()
  return { scansDir, sessionDir, filename, jpg, metadata: {} }
}

test('tracking epochs, calibration and camera runs must agree before texturing', async (t) => {
  const { jpg } = await setup(t)
  const c = cameraFor(record, jpg)!
  assert.deepEqual([c.fx, c.fy, c.cx, c.cy], [46, 45, 31, 23])
  assert.equal(cameraFor({ ...record, intrinsics: {} }, jpg), null)
  assert.equal(cameraFor(record, Buffer.alloc(24)), null)
  assert.equal(selectTracking([record], { frameEpochs: { currentEpoch: 1 } }), null)
  assert.equal(selectTracking([record], { frameEpochs: { floorEpoch: 2 } }), null)
  assert.equal(selectTracking([record], { sceneGraph: { volumes: [{ epoch: 4 }] } }), null)
  assert.equal(selectTracking([{ ...record, arRunId: 'a' }], { walk: { arRunId: 'b' } }), null)
  assert.equal(selectTracking([record, { ...record, epoch: 5 }], {}), null)
  assert.equal(selectTracking([record, { ...record, file: '../kf-00001.jpg' }], {})?.rows.length, 1)
  assert.throws(() => roomFile('../bad.glb'))
  assert.throws(() => roomFile('.private.glb'))
})

test('a phone with registered depth can build points before a scan GLB exists', async (t) => {
  const o = await setup(t)
  const data = phoneDepth(Array(12).fill(2000))
  const depth = {
    schema: 1,
    width: 4,
    height: 3,
    unit: 'millimetre',
    type: 'uint16le',
    encoding: 'deflate',
    invalid: 0,
    intrinsics: lens,
    registration: 'color-frame',
    source: 'arkit',
    file: 'kf-00000.depth',
    bytes: data.length,
  }
  const write = async (registration: string) =>
    writeSession(o.sessionDir, [
      {
        line: { ...record, depth: { ...depth, registration } },
        files: { [file]: o.jpg, [depth.file]: data },
      },
    ])
  await write('color-frame')
  const stats = await reconstructRoom(o)
  assert.equal(stats.points, 12)
  assert.equal(stats.source, 'points')
  assert.equal(stats.field, false)
  const path = join(o.scansDir, roomFile(o.filename))
  const before = await fs.readFile(path)
  const doc = await new NodeIO().readBinary(before)
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0]
  assert.equal(prim.getMode(), 0)
  assert.equal(prim.getAttribute('POSITION')!.getElement(0, [])[2], -2)
  await write('unregistered')
  await assert.rejects(reconstructRoom(o), /No registered surface/)
  assert.deepEqual(await fs.readFile(path), before)
  assert.deepEqual((await fs.readdir(o.scansDir)).sort(), ['phone.room-model.bin', 'session'])
})

test('a headset walk projects only distinct calibrated photos and preserves object anchors', async (t) => {
  const o = await setup(t)
  const fixture = JSON.parse(
    await fs.readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'),
  )
  const { meta, finalize } = fixture
  const sceneGraph = questRoom(finalize.room, [questCamera(meta)])
  assert.ok(typeof sceneGraph !== 'string')
  const detections = [
    { label: 'desk', worldPos: { x: 1, y: 1, z: -2 }, confidence: 0.95, objectId: 'existing-desk' },
  ]
  await writeSession(
    o.sessionDir,
    [0, 1].map((index) => {
      const name = 'kf-0000' + index + '.jpg'
      return { line: { ...meta, index, file: name, intrinsics: lens }, files: { [name]: o.jpg } }
    }),
  )
  const result = await reconstructRoom({ ...o, metadata: { sceneGraph, detections } })
  assert.equal(result.source, 'planes')
  assert.equal(result.cameras, 1)
  assert.ok(result.points > 100)
  assert.ok(result.photo > 0 && result.photo < 1)
  assert.ok(Math.abs(result.photo + result.missing + result.estimated - 1) < 1e-7)
  const b = await fs.readFile(join(o.scansDir, roomFile(o.filename)))
  const gltf = JSON.parse(b.toString('utf8', 20, b.readUInt32LE(12) + 20))
  assert.equal(gltf.scenes.length, 3)
  assert.equal(gltf.images[0].mimeType, 'image/jpeg')
  assert.equal(gltf.extras.roomReconstruction.pointSource, 'photographed surface samples')
  const obj = gltf.nodes.find((n: { extras?: { id: string } }) => n.extras?.id === 'existing-desk')
  assert.equal(obj.extras.boundary, 'point')
  assert.equal(obj.mesh, undefined)
  assert.ok(!JSON.stringify(gltf).includes(o.sessionDir))
})

test('WebXR mesh transforms are applied once. A point annotation cannot replace the cloud', async (t) => {
  const o = await setup(t)
  const doc = new Document(),
    buf = doc.createBuffer()
  const scene = doc.createScene()
  const attr = doc
    .createAccessor()
    .setBuffer(buf)
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
  for (const [type, mode] of [
    ['xr_mesh', 4],
    ['helper', 4],
    ['object', 0],
  ] as const) {
    const prim = doc.createPrimitive().setMode(mode).setAttribute('POSITION', attr)
    scene.addChild(
      doc
        .createNode()
        .setMesh(doc.createMesh().addPrimitive(prim))
        .setTranslation([1, 0, -2])
        .setExtras({ type, epoch: 0 }),
    )
  }
  const src = join(o.scansDir, o.filename)
  await fs.writeFile(src, await new NodeIO().writeBinary(doc))
  const data = await scanGeometry(src, 0)
  assert.deepEqual(data.positions, [1, 0, -2, 2, 0, -2, 1, 1, -2])
  assert.equal(data.indices.length, 3)
  assert.equal(data.cloud.length, 0)
  await assert.rejects(scanGeometry(src, 1), /Mixed mesh epochs/)
  const result = await reconstructRoom(o)
  assert.deepEqual([result.source, result.triangles, result.cameras, result.missing], ['mesh', 1, 0, 1])
})
