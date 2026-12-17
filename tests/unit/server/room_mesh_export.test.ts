import test from 'node:test'
import assert from 'node:assert/strict'
import { Document, NodeIO } from '@gltf-transform/core'
import { strFromU8, unzipSync } from 'fflate'
import sharp from 'sharp'
import { meshArchive } from '../../../server/room/mesh-export.ts'

async function fixture(kind: 'surface' | 'bare' | 'cloud' | 'transformed' | 'invalid' = 'surface') {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const position = doc
    .createAccessor()
    .setBuffer(buffer)
    .setType('VEC3')
    .setArray(new Float32Array([0, 0, 0, 2, 0, 0, 0, kind === 'invalid' ? NaN : 1, 0]))
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#cca476' } })
    .jpeg()
    .toBuffer()
  const primitive = doc.createPrimitive().setAttribute('POSITION', position)
  if (kind === 'cloud') primitive.setMode(0)
  else if (kind !== 'bare') {
    const texture = doc.createTexture('../../private').setImage(image).setMimeType('image/jpeg')
    const uv = doc
      .createAccessor()
      .setBuffer(buffer)
      .setType('VEC2')
      .setArray(new Float32Array([0, 0.25, 1, 0, 0, 1]))
    primitive
      .setAttribute('TEXCOORD_0', uv)
      .setMaterial(doc.createMaterial('ignore\nmtllib ../secret.mtl').setBaseColorTexture(texture))
  }
  const node = doc
    .createNode('ignore\nmtllib ../secret.mtl')
    .setMesh(doc.createMesh().addPrimitive(primitive))
  if (kind === 'transformed') node.setTranslation([0.3, 0, 0])
  const scene = doc.createScene('Room surface').addChild(node)
  doc.createScene('Measurements').addChild(doc.createNode('private anchor'))
  doc.getRoot().setDefaultScene(scene)
  return { glb: await new NodeIO().writeBinary(doc), image }
}

test('OBJ keeps vertex order, flips the atlas vertically and permits only fixed local filenames', async () => {
  const { glb, image } = await fixture()
  const files = unzipSync(await meshArchive(glb, 'obj'))
  assert.deepEqual(Object.keys(files).sort(), ['room.jpg', 'room.mtl', 'room.obj'])
  assert.deepEqual(Buffer.from(files['room.jpg']), image)
  assert.equal(
    strFromU8(files['room.obj']),
    [
      'mtllib room.mtl',
      'o Room',
      'usemtl Surface',
      's off',
      'v 0 0 0',
      'vt 0 0.75',
      'v 2 0 0',
      'vt 1 1',
      'v 0 1 0',
      'vt 0 0',
      'f 1/1 2/2 3/3',
      '',
    ].join('\n'),
  )
  assert.match(strFromU8(files['room.mtl']), /^map_Kd room.jpg$/m)
  assert.doesNotMatch(strFromU8(files['room.mtl']), /secret|private/)
})

test('bare geometry references no missing texture, and malformed or non-surface rooms fail closed', async () => {
  const bare = unzipSync(await meshArchive((await fixture('bare')).glb, 'obj'))
  assert.deepEqual(Object.keys(bare).sort(), ['room.mtl', 'room.obj'])
  assert.match(strFromU8(bare['room.obj']), /^f 1 2 3$/m)
  assert.doesNotMatch(strFromU8(bare['room.mtl']), /map_Kd/)
  for (const kind of ['cloud', 'transformed', 'invalid'] as const) {
    await assert.rejects(meshArchive((await fixture(kind)).glb, 'obj'))
  }
})

test('Blender formats require operator configuration', async (t) => {
  const saved = process.env.ROOM_BLENDER
  delete process.env.ROOM_BLENDER
  t.after(() => {
    if (saved !== undefined) process.env.ROOM_BLENDER = saved
  })
  const { glb } = await fixture()
  for (const format of ['fbx', 'usdz'] as const) await assert.rejects(meshArchive(glb, format), /unavailable/)
})

test(
  'Blender packages the source JPEG into both FBX and USDZ',
  { skip: !process.env.ROOM_BLENDER },
  async () => {
    const { glb, image } = await fixture()
    const usdz = unzipSync(await meshArchive(glb, 'usdz'))
    assert.ok(Object.keys(usdz).some((file) => file.endsWith('.usdc')))
    assert.ok(Object.values(usdz).some((bytes) => Buffer.from(bytes).equals(image)))
    const fbx = Buffer.from(await meshArchive(glb, 'fbx'))
    assert.equal(fbx.subarray(0, 18).toString('ascii'), 'Kaydara FBX Binary')
    assert.ok(fbx.includes(image))
    assert.equal(fbx.includes('scan-export-'), false)
  },
)
