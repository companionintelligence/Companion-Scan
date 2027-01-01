import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { bakePhoneAtlas, exposure, sameLens } from '../../../scripts/lib/room-photo-atlas.mjs'
import { inspectRoom } from '../../../src/explore/room-model.ts'
import { roomFile, reconstructRoom } from '../../../server/room/reconstruct.ts'
import { phoneDepth, writeSession } from './layers_fixture.ts'

const mesh = {
  positions: new Float32Array([-0.5, -0.5, -2, 0.5, -0.5, -2, -0.5, 0.5, -2]),
  colors: new Float32Array(9).fill(0.5),
  faces: new Uint32Array([0, 1, 2]),
}
const lens = { width: 96, height: 80, fx: 90, fy: 90, cx: 48, cy: 40 }
const camera = (x: number) => ({
  ...lens,
  w: 96,
  h: 80,
  position: [x, 0, 0],
  transform: [
    [1, 0, 0, x],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ],
})
const cameras = [camera(0), camera(0.15)]
const photo = (color: number, mm = 2000) => ({
  pixels: Buffer.alloc(96 * 80 * 3, color),
  depth: { ...lens, samplesMm: new Uint16Array(96 * 80).fill(mm), colour: { kind: 'registered' } },
  mask: new Uint8Array(96 * 80),
})

test('two calibrated views blend in linear light without changing geometry', async () => {
  const result = await bakePhoneAtlas(mesh, cameras, async (c: unknown) => photo(c === cameras[0] ? 90 : 110))
  assert.ok(result)
  assert.deepEqual(result.positions, mesh.positions)
  assert.equal(result.stats.paired, result.stats.texels)
  assert.ok(result.uv.every((x: number) => x > 0 && x < 1))
  const pixels = await sharp(result.image).raw().toBuffer()
  assert.ok(pixels[0] >= 99 && pixels[0] <= 102)
  assert.ok(!pixels.includes(255))
})

test('one image, moved occluders, holes, masks and changed calibration cannot contribute a pair', async () => {
  assert.equal(await bakePhoneAtlas(mesh, [cameras[0]], async () => photo(100)), undefined)
  const near = photo(100, 1200)
  const missing = photo(100, 0)
  const masked = photo(100)
  masked.mask.fill(1)
  const shifted = photo(100)
  shifted.depth.cx += 2
  assert.equal(sameLens(cameras[0], shifted.depth), false)
  const unregistered = photo(100)
  unregistered.depth.colour.kind = 'project'
  for (const other of [near, missing, masked, shifted, unregistered, photo(240)]) {
    assert.equal(
      await bakePhoneAtlas(mesh, cameras, async (c: unknown) => (c === cameras[0] ? photo(100) : other)),
      undefined,
    )
  }
  assert.equal(await bakePhoneAtlas(mesh, [camera(0), camera(0.001)], async () => photo(100)), undefined)
})

test('depth edges keep the original vertex colour rather than receiving a foreground texture', async () => {
  const result = await bakePhoneAtlas(mesh, cameras, async () => {
    const p = photo(100)
    for (let i = 0; i < p.depth.samplesMm.length; i++) if (i % 96 < 48) p.depth.samplesMm[i] = 1100
    return p
  })
  assert.ok(result)
  assert.ok(result.stats.paired > 0 && result.stats.paired < result.stats.texels)
  const pixels = await sharp(result.image).raw().toBuffer()
  assert.equal(pixels[0], 188)
  assert.equal(pixels[63 * 3], 100)
})

test('only a stable exposure offset across shared patches qualifies', () => {
  assert.equal(exposure(Array(47).fill(0.1)), 1)
  assert.equal(exposure(Array(50).fill(0.8)), 1)
  assert.equal(exposure([...Array(30).fill(0.15), ...Array(30).fill(-0.15)]), 1)
  assert.ok(Math.abs(exposure(Array(80).fill(Math.log(1.18))) - 1.18) < 1e-6)
})

test(
  'Build room embeds photographs alongside the original measured evidence',
  {
    skip: !process.env.SCAN_TSDF_PYTHON && 'Set SCAN_TSDF_PYTHON to the Open3D interpreter',
  },
  async (t) => {
    const scansDir = await mkdtemp(join(tmpdir(), 'phone-atlas-'))
    t.after(() => rm(scansDir, { recursive: true, force: true }))
    const sessionDir = join(scansDir, 'session'),
      filename = 'synthetic.glb'
    const rows = []
    for (let index = 0; index < 5; index++) {
      const file = 'kf-0000' + index
      const pixels = Buffer.alloc(lens.width * lens.height * 3, 110 + index * 3)
      const jpg = await sharp(pixels, { raw: { width: lens.width, height: lens.height, channels: 3 } })
        .jpeg()
        .toBuffer()
      const data = phoneDepth(Array(lens.width * lens.height).fill(2000))
      const pose = { position: { x: 0.08 * index, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
      const depth = {
        schema: 1,
        width: lens.width,
        height: lens.height,
        unit: 'millimetre',
        type: 'uint16le',
        encoding: 'deflate',
        invalid: 0,
        intrinsics: lens,
        registration: 'color-frame',
        source: 'arkit',
        file: file + '.depth',
        bytes: data.length,
      }
      rows.push({
        line: {
          index,
          file: file + '.jpg',
          pose,
          intrinsics: lens,
          depth,
          scaleMode: 'native-metric',
          epoch: 0,
          arRunId: 'walk',
        },
        files: { [file + '.jpg']: jpg, [depth.file]: data },
      })
    }
    const prior = process.env.SCAN_TSDF_PHOTOS
    t.after(() => {
      if (prior === undefined) delete process.env.SCAN_TSDF_PHOTOS
      else process.env.SCAN_TSDF_PHOTOS = prior
    })
    process.env.SCAN_TSDF_PHOTOS = '1'
    await writeSession(sessionDir, rows)
    await reconstructRoom({ scansDir, sessionDir, filename, metadata: { scaleKind: 'metric' } })
    const bytes = await readFile(join(scansDir, roomFile(filename)))
    const room = inspectRoom(Uint8Array.from(bytes).buffer)
    assert.ok(room.pointCount > 0 && room.scenes.fusion !== undefined)
    assert.ok(room.depthPhotos && room.depthPhotos.fraction > 0.3)
    assert.notEqual(room.depthPhotos.scene, room.scenes.fusion)
    const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
    const geometry = (scene: number) => doc.meshes[doc.nodes[doc.scenes[scene].nodes[0]].mesh].primitives[0]
    const before = geometry(room.scenes.fusion),
      after = geometry(room.depthPhotos.scene)
    assert.ok('COLOR_0' in before.attributes && 'TEXCOORD_0' in after.attributes)
    assert.equal(doc.accessors[before.indices].count, doc.accessors[after.attributes.POSITION].count)
    assert.ok(!JSON.stringify(doc).includes(sessionDir))
  },
)
