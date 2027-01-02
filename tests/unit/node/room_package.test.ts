import test from 'node:test'
import assert from 'node:assert/strict'
import { Document, NodeIO, VertexLayout } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import sharp from 'sharp'
import { Vector2, Vector3 } from 'three'
import {
  alignedPly,
  buildPackage,
  cameraMap,
  cutMesh,
  packageSource,
} from '../../../src/viewer/room-package.ts'
import { collisionShell, inside, checkBodies, stageUsd } from '../../../src/viewer/room-collision.ts'
import type { Anchor } from '../../../src/explore/model.ts'

const polygon = [
  [0, 0],
  [4, 0],
  [4, -1],
  [2, -1],
  [2, -3],
  [0, -3],
]
const shell = collisionShell({ floorZ: 0, ceilingZ: 3, rooms: [{ polygon }], walls: [] })
const chair: Anchor = {
  role: 'object',
  id: 'chair',
  nodeName: 'test',
  tag: 'chair',
  boundary: 'box',
  size: [0.6, 1, 0.6],
  center: [1, 0.5, 1],
  rotation: [0, 0, 0, 1],
}
const review = { id: 'chair', massKg: 4, friction: 0.4, restitution: 0.2, reviewed: true as const }
const camera = {
  index: 0,
  epoch: 0,
  pose: { position: { x: 1, y: 1.5, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  intrinsics: { fx: 620 },
}
const views = cameraMap([camera], 0)

async function room(scale = 'metric') {
  const doc = new Document(),
    buf = doc.createBuffer()
  const attr = (arr: number[], type: 'VEC2' | 'VEC3') =>
    doc.createAccessor().setBuffer(buf).setArray(Float32Array.from(arr)).setType(type)
  const xyz = attr([0.9, 0.1, 1, 1, 0.9, 1, 1.1, 0.1, 1, 0, 0, 0, 4, 0, 0, 4, 3, 0], 'VEC3')
  const uv = attr([0, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1], 'VEC2')
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#49ffaa' } })
    .jpeg()
    .toBuffer()
  const texture = doc.createTexture().setImage(jpeg).setMimeType('image/jpeg')
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', xyz)
    .setAttribute('TEXCOORD_0', uv)
    .setMaterial(doc.createMaterial().setBaseColorTexture(texture))
  const scene = doc
    .createScene('Room surface')
    .addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)))
  const anchors = doc.createScene('Measurements')
  for (const a of [
    chair,
    ...[0, 3].map((y) => ({
      ...chair,
      id: 'p' + y,
      role: 'surface',
      tag: y ? 'CEILING' : 'FLOOR',
      size: [4, 0, 3],
      center: [2, y, 1.5],
      boundary: 'contour',
      corners: polygon.map(([x, z]) => [x, y, -z]),
    })),
  ])
    anchors.addChild(doc.createNode().setExtras({ ...a }))
  doc
    .getRoot()
    .setDefaultScene(scene)
    .setExtras({
      private: 'never-copy',
      roomReconstruction: {
        version: 1,
        source: 'mesh',
        epoch: 0,
        poseSource: 'capture',
        scale,
        photo: 0.5,
        estimated: 0.25,
        missing: 0.25,
      },
    })
  return Uint8Array.from(await new NodeIO().setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)).buffer
}

test('the counter-clockwise floor triangles cover the L without filling the missing corner', () => {
  let area = 0
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3()
  for (let i = 0; i < shell.xyz.length; i += 9) {
    a.fromArray(shell.xyz, i)
    b.fromArray(shell.xyz, i + 3)
    c.fromArray(shell.xyz, i + 6)
    if (a.y === 0 && b.y === 0 && c.y === 0) {
      assert.ok(inside(new Vector2((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3), shell.polygon))
      const normal = b.sub(a).cross(c.sub(a))
      assert.ok(normal.y > 0)
      area += normal.y / 2
    }
  }
  assert.equal(area, 8)
  assert.equal(inside(new Vector2(3, 2), shell.polygon), false)
  assert.throws(() =>
    collisionShell({
      floorZ: 0,
      ceilingZ: 2,
      rooms: [
        {
          polygon: [
            [0, 0],
            [4, 4],
            [0, 3],
            [4, 0],
          ],
        },
      ],
      walls: [],
    }),
  )
  assert.throws(() => collisionShell())
})
test('a cut across a wall inserts interpolated texture coordinates', () => {
  const cut = cutMesh(
    {
      xyz: Float32Array.of(0, 0, 0, 2, 0, 0, 2, 2, 0),
      uv: Float32Array.of(0, 0, 1, 0, 1, 1),
      image: new Uint8Array(),
    },
    1,
  )
  assert.equal(cut.xyz.length, 18)
  for (let i = 0; i < 6; i++) {
    assert.ok(cut.xyz[i * 3 + 1] <= 1)
    assert.equal(cut.xyz[i * 3] / 2, cut.uv[i * 2])
    assert.equal(cut.xyz[i * 3 + 1] / 2, cut.uv[i * 2 + 1])
  }
})
test('physics requires explicit mass, bounded friction and restitution, floor support and collision clearance', () => {
  for (const p of [
    { massKg: 0 },
    { massKg: NaN },
    { friction: -1 },
    { restitution: 2 },
    { reviewed: false },
  ]) {
    assert.throws(() => checkBodies(shell, [chair], [{ ...review, ...p } as typeof review]))
  }
  for (const p of [
    { center: [1, 1, 1] },
    { center: [3, 0.5, 2] },
    { center: [2, 0.5, 1] },
    { rotation: [1, 0, 0, 0] },
    { size: [0, 1, 1] },
  ])
    assert.throws(() => checkBodies(shell, [{ ...chair, ...p }], [review]))
  assert.throws(
    () => checkBodies(shell, [chair, { ...chair, id: 'c2' }], [review, { ...review, id: 'c2' }]),
    /overlap/,
  )
  assert.throws(() => checkBodies(shell, [chair, chair], [review]))
  const reviewed = checkBodies(
    shell,
    [{ ...chair, center: [1, 0.51, 1], tag: '" } def "injected"' }],
    [review],
  )
  assert.equal(reviewed[0].seated.y, 0.5)
  const usd = stageUsd(shell, reviewed)
  assert.match(usd, /physics:mass = 4/)
  assert.match(usd, /physics:dynamicFriction = 0.4/)
  assert.match(usd, /physics:restitution = 0.2/)
  assert.doesNotMatch(usd, /injected/)
})
test('package uses one epoch, excludes sidecars and omits simulation unless reviewed', async () => {
  const bytes = await room()
  assert.throws(() => packageSource(bytes, 1))
  const arbitrary = await room('arbitrary')
  assert.throws(() => packageSource(arbitrary, 0))
  assert.throws(() => cameraMap([camera, camera], 0))
  assert.throws(() => cameraMap([camera], 1))
  const source = packageSource(bytes, 0)
  await assert.rejects(buildPackage(source, [camera], { cutHeightM: 4 }))
  await assert.rejects(buildPackage(source, [camera], { cutHeightM: 1, maxBytes: 25 }))
  const { bytes: zip } = await buildPackage(source, [camera], { cutHeightM: 1.5 })
  const files = unzipSync(zip)
  assert.deepEqual(Object.keys(files).sort(), [
    'cameras.json',
    'cameras.svg',
    'collision.glb',
    'cutaway.glb',
    'manifest.json',
    'room.glb',
  ])
  assert.ok(!Buffer.from(zip).includes(Buffer.from('never-copy')))
  assert.deepEqual(
    JSON.parse(strFromU8(files['cameras.json'])).cameras[0].cameraToRoom.slice(12),
    [1, 1.5, 1, 1],
  )
})
test('GLB round trip preserves metric cut height and includes only supported crop triangles', async () => {
  const source = packageSource(await room(), 0)
  const options = { cutHeightM: 1.5, simulation: { reviewed: true as const, bodies: [review] } }
  const output = await buildPackage(source, [camera], options)
  const files = unzipSync(output.bytes)
  assert.equal(output.manifest.objects[0].triangles, 1)
  assert.ok(files['simulation.usda'])
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
  for (const [name, y] of [
    ['room.glb', 3],
    ['cutaway.glb', 1.5],
    ['collision.glb', 3],
    ['objects/body-0.glb', 0.9],
  ] as const) {
    const root = (await io.readBinary(files[name])).getRoot()
    const p = root.listMeshes()[0].listPrimitives()[0]
    assert.ok(Math.abs(p.getAttribute('POSITION')!.getMax([])[1] - y) < 1e-5)
    assert.equal(root.listTextures().length, name === 'collision.glb' ? 0 : 1)
  }
  const selected = source.model.anchors.find((a) => a.role === 'object')!
  selected.center = [0.45, 0.5, 1.8]
  await assert.rejects(buildPackage(source, [camera], options), /No complete surface triangle/)
})
test('solver fit requires every camera, the same coordinate frame, intact PLY and stable identifiers', () => {
  const fields = 'x y z scale_0 scale_1 scale_2 opacity rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2'.split(
    ' ',
  )
  const header = strToU8(
    [
      'ply',
      'format binary_little_endian 1.0',
      'comment file://private',
      'element vertex 1',
      ...fields.map((k) => 'property float ' + k),
      'end_header',
      '',
    ].join('\n'),
  )
  const bytes = new Uint8Array(header.length + fields.length * 4)
  bytes.set(header)
  const solverFrames = [
    {
      file: 'kf-00000.jpg',
      cameraToWorld: [
        [1, 0, 0, -1],
        [0, -1, 0, 1.5],
        [0, 0, -1, 1],
      ],
    },
  ]
  const ids = { scanId: 'room', sessionId: 'a' }
  const info = {
    ...ids,
    frameCount: 1,
    gaussianCount: 1,
    poseFrame: 'solver',
    status: 'ok',
    quality: { degenerate: false },
  }
  const fit = { ...ids, info, bytes, solverFrames }
  const ply = alignedPly(fit, [camera], views)
  assert.ok(!Buffer.from(ply).includes(Buffer.from('private')))
  for (const bad of [
    { solverFrames: [] },
    { bytes: bytes.slice(0, -1) },
    { sessionId: 'b' },
    { scanId: 's' },
    { info: { ...info, poseFrame: 'mixed' } },
    { info: { ...info, quality: { degenerate: true } } },
    { info: { ...info, gaussianCount: 2 } },
  ])
    assert.throws(() => alignedPly({ ...fit, ...bad }, [camera], views))
  solverFrames[0].cameraToWorld[0][3] += 0.001
  assert.throws(() => alignedPly(fit, [camera], views))
  info.poseFrame = 'capture'
  assert.ok(alignedPly(fit, [camera], views))
  new DataView(bytes.buffer).setFloat32(header.length, NaN, true)
  assert.throws(() => alignedPly(fit, [camera], views))
})

test('only reviewed metric openings cut the shell and drive the USD hinge', async () => {
  const source = packageSource(await room(), 0)
  const door = {
    reviewed: true as const,
    edge: 0,
    offset: 0.15,
    width: 0.8,
    height: 2,
    hinge: 'start' as const,
    travel: 90,
  }
  const opts = { cutHeightM: 1.5, simulation: { reviewed: true as const, bodies: [], door } }
  const original = source.shell.xyz.slice()
  const result = await buildPackage(source, [camera], opts)
  const files = unzipSync(result.bytes)
  const text = strFromU8(files['simulation.usda'])
  assert.match(text, /def Xform "ReviewedDoor"/)
  assert.match(text, /physics:kinematicEnabled = true/)
  const hit = result.manifest.doorReplay!
  assert.equal(hit.frame, 'capture')
  assert.equal(hit.requestedDegrees, 90)
  assert.ok(hit.finalDegrees <= 90)
  assert.deepEqual(source.shell.xyz, original)
  const mesh = (await new NodeIO().readBinary(files['collision.glb'])).getRoot().listMeshes()[0]
  assert.equal(mesh.listPrimitives()[0].getAttribute('POSITION')!.getCount(), original.length / 3 + 12)
  await assert.rejects(
    buildPackage(source, [camera], {
      ...opts,
      simulation: { ...opts.simulation, door: { ...door, width: 10 } },
    }),
    /measurements/,
  )
  await assert.rejects(
    buildPackage(packageSource(await room('estimated-metric'), 0), [camera], opts),
    /measured scale/,
  )
})
