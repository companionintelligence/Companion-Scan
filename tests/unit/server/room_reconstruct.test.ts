import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fs from 'node:fs/promises'
import { Document, NodeIO } from '@gltf-transform/core'
import sharp from 'sharp'
import { roomBuiltNote, roomFile, reconstructRoom } from '../../../server/room/reconstruct.ts'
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

test('a finished room says a count of one in the singular', () => {
  const note = 'For NeRF, walk sideways and save at least eight different views.'
  assert.equal(roomBuiltNote({ cameras: 1, triangles: 0, points: 144, fieldNote: note }),
    `Room built from 1 camera view. 0 triangles, 144 points. ${note}`)
  assert.equal(roomBuiltNote({ cameras: 9, triangles: 1, points: 1, fieldNote: note }),
    `Room built from 9 camera views. 1 triangle, 1 point. ${note}`)
})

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

function markedWalk(source = 'arkit') {
  const worldPos = { x: 0, y: -1, z: -2 }
  const floor = {
    id: 'marked-floor', source, semanticLabel: 'floor', epoch: 4,
    pose: { position: worldPos, rotation },
    polygon: [[-2, -2], [2, -2], [2, 2], [-2, 2]],
  }
  return {
    frameEpochs: { currentEpoch: 4, floorEpoch: 4, mixedEpochs: true, epochCount: 5 },
    sceneGraph: {
      source, epoch: 4, floorY: -1,
      planes: [{ ...floor, id: 'earlier-floor', epoch: 1 }, floor],
      syncAnchor: { epoch: 4, label: 'Sync point', position: worldPos, forward: { x: 0, y: 0, z: -1 } },
    },
    detections: [
      { origin: 'user', label: 'Sync point', worldPos },
      { origin: 'vision', label: 'earlier-chair', worldPos, epoch: 1 },
    ],
    frameTags: [{ index: 2, detections: [{ label: 'earlier-mask' }] }],
  }
}
function frame(index: number, epoch: number) {
  return {
    ...record, index, epoch, arRunId: 'same-run', file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
    pose: {
      position: { x: index * 0.03, y: 0, z: -1 },
      rotation: { x: -Math.sin(Math.PI / 8), y: 0, z: 0, w: Math.cos(Math.PI / 8) },
    },
  }
}
test('only the explicitly marked phone segment can displace a larger group of photos', () => {
  const rows = [frame(0, 1), frame(1, 1), frame(2, 4)]
  for (const source of ['arkit', 'arcore']) {
    const metadata = markedWalk(source)
    const before = structuredClone(metadata)
    const selected = selectTracking(rows, metadata)
    assert.ok(selected)
    assert.equal(selected.epoch, 4)
    assert.deepEqual(selected.rows, [rows[2]])
    assert.equal(selected.excludedPhotos, 2)
    assert.deepEqual(metadata, before)
    assert.equal(selectTracking(rows.slice(0, 2), metadata), null)
    assert.equal(selectTracking([...rows.slice(0, 2), { ...rows[2], epoch: undefined }], metadata), null)
    for (const arRunId of [undefined, '', '  ', 'another']) {
      assert.equal(selectTracking([{ ...rows[0], arRunId }, ...rows.slice(1)], metadata), null)
      assert.equal(selectTracking([...rows.slice(0, 2), { ...rows[2], arRunId }], metadata), null)
    }
    assert.equal(selectTracking(rows, { ...metadata, arRunId: 'different' }), null)
    assert.equal(selectTracking(rows, { ...metadata, arRunId: 'same-run', walk: { arRunId: 'different' } }), null)
    assert.equal(selectTracking(rows, { ...metadata, detections: [] }), null)
    metadata.sceneGraph.syncAnchor.epoch = 1
    assert.equal(selectTracking(rows, metadata), null)
  }
  assert.equal(selectTracking(rows, markedWalk('meta-openxr')), null)
})

test('the marked segment rejects future poses, ambiguous file ownership and other-frame depth', () => {
  const rows = [frame(0, 1), frame(1, 1), frame(2, 4)]
  for (const extra of [frame(3, 5), { ...frame(3, 4), file: rows[2]!.file }, frame(2, 1)]) {
    assert.equal(selectTracking([...rows, extra], markedWalk()), null)
  }
  const newer = { ...rows[2], depth: { file: 'kf-00001.depth' } }
  assert.equal(selectTracking([...rows.slice(0, 2), newer], markedWalk()), null)
})

test('a mixed phone solve cannot reuse the original mesh, point cloud, tags or older photos', async (t) => {
  const o = await setup(t)
  const metadata = markedWalk()
  const doc = new Document()
  doc.createBuffer()
  const scene = doc.createScene()
  const points = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0,0,0, 1,0,0, 1,0,1]))
  for (const [type, mode] of [['xr_mesh', 4], ['slam_feature_points', 0]] as const) {
    const primitive = doc.createPrimitive().setMode(mode).setAttribute('POSITION', points)
    scene.addChild(doc.createNode().setExtras({ type, epoch: 4 }).setMesh(doc.createMesh().addPrimitive(primitive)))
  }
  await fs.writeFile(join(o.scansDir, o.filename), await new NodeIO().writeBinary(doc))
  const other = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#0000ff' } }).jpeg().toBuffer()
  const rows = [frame(0, 1), frame(1, 1), frame(2, 4)]
  await writeSession(o.sessionDir, rows.map(line => ({line, files: { [line.file]: line.epoch === 4 ? o.jpg : other }})))
  const result = await reconstructRoom({ ...o, metadata })
  assert.equal(result.source, 'planes')
  assert.equal(result.cameras, 1)
  assert.equal(result.triangles, 2)
  assert.equal(result.pointSource, 'photographed surface samples')
  assert.equal(result.excludedPhotos, 2)
  assert.match(result.fieldNote, /Kept 2 other photos in the original walk/)
  assert.ok(result.photo > 0)
  const b = await fs.readFile(join(o.scansDir, roomFile(o.filename)))
  const gltf = JSON.parse(b.toString('utf8', 20, b.readUInt32LE(12) + 20))
  assert.equal(gltf.extras.roomReconstruction.epoch, 4)
  assert.equal(gltf.extras.roomReconstruction.excludedPhotos, 2)
  assert.match(JSON.stringify(gltf), /marked-floor/)
  assert.doesNotMatch(JSON.stringify(gltf), /earlier-|same-run/)
})

test('a marked phone solve rejects a floor outline that excludes the measured mark', async (t) => {
  const o = await setup(t)
  const metadata = markedWalk()
  Object.assign(metadata.sceneGraph.planes[1]!, {
    outline: [[8, -1, -4], [10, -1, -4], [10, -1, 0], [8, -1, 0]],
  })
  const line = frame(0, 4)
  await writeSession(o.sessionDir, [{ line, files: { [line.file]: o.jpg } }])
  await assert.rejects(reconstructRoom({ ...o, metadata }), /sync point/)
})
