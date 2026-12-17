import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import sharp from 'sharp'
import { readCameras, readScene, facesOf } from '../../../scripts/lib/simulator-gltf.mjs'
const room = [
  'FLOOR;0,0,0,-0.70710678,0,0,0.70710678,-2,-2,0,4,4,0',
  'CEILING;0,3,0,0.70710678,0,0,0.70710678,-2,-2,0,4,4,0',
  'WALL_FACE;0,1.5,-2,0,0,0,1,-2,-1.5,0,4,3,0',
  'LAMP;0.7,1,1,0,0,0,1,0,0,0,0,0,0',
  'OTHER;1,0,0,0,0.70710678,0,0.70710678,0,0,0,1,2,2',
].join('\n')
const floor = '-2,-2\n2,-2\n2,0\n0,0\n0,2\n-2,2\n-2,-2'
const cam = { w: 64, h: 64, fl_x: 34, fl_y: 32, cx: 34, cy: 31 }
const f = {
  file_path: 'frames/kf-0.jpg',
  transform_matrix: [
    [1, 0, 0, 0],
    [0, 1, 0, 1.6],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ],
}
test('OpenXR anchors retain offset, rotation, pose-only observations, and concave boundaries', () => {
  const [base, , , lamp, box] = readScene('sample', room, floor)
  assert.equal(base.corners.length, 6)
  const [polygon] = facesOf(base)
  assert.equal(polygon.indices.length, 12)
  assert.equal(facesOf(box).length, 6)
  assert.deepEqual(
    box.center.map((x) => +x.toFixed(3)),
    [2, 1, -0.5],
  )
  assert.equal(lamp.boundary, 'point')
  assert.deepEqual(facesOf(lamp), [])
  assert.throws(() => readScene('sample', room.replace('0.7,1,1', 'NaN,1,1'), floor))
})
test('capture input rejects traversal, nonrigid camera transforms and a missing intrinsic', () => {
  const read = (frame) => readCameras({ ...cam, frames: [frame] })
  assert.throws(() => read({ ...f, file_path: 'frames/../secret.jpg' }))
  assert.throws(() => read({ ...f, file_path: 'right/kf-0.jpg' }))
  assert.throws(() => read({ ...f, transform_matrix: f.transform_matrix.map((r, i) => (i === 0 ? [2, 0, 0, 0] : r)) }))
  assert.throws(() => read({ ...f, fl_x: undefined }))
  assert.deepEqual(read(f)[0].position, [0, 1.6, 0])
})
test('export and reopen glTF and GLB with both eyes, correct floor area, and every anchor', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'simulator-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const out = join(dir, 'out')
  await mkdir(join(dir, 'bounds'))
  await writeFile(join(dir, 'bounds', 'scene.csv'), room)
  await writeFile(join(dir, 'bounds', 'floor.csv'), floor)
  for (const [eye, suffix] of [
    ['frames', ''],
    ['right', '-right'],
  ]) {
    await mkdir(join(dir, eye))
    const file_path = eye + '/kf-0.jpg'
    const frame = { ...f, file_path }
    await sharp({ create: { width: 64, height: 64, channels: 3, background: '#4f98ac' } })
      .jpeg()
      .toFile(join(dir, file_path))
    await writeFile(join(dir, 'transforms' + suffix + '.json'), JSON.stringify({ ...cam, frames: [frame] }))
  }
  execFileSync(process.execPath, ['scripts/export-simulator-room.mjs', dir, out, 'Sample room'])
  const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'))
  assert.equal(summary.areaM2, 12)
  assert.equal(summary.heightM, 3)
  assert.equal(summary.points, 1)
  assert.ok(summary.projectedTexels > 0)
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
  for (const ext of ['glb', 'gltf']) {
    const root = (await io.read(join(out, 'room.' + ext))).getRoot()
    assert.equal(root.listMeshes().length, 5)
    assert.equal(root.listCameras().length, 2)
    assert.deepEqual(
      root
        .listNodes()
        .filter((n) => n.getCamera())
        .map((n) => n.getExtras().eye),
      ['left', 'right'],
    )
    assert.equal(
      root
        .listMeshes()
        .find((m) => m.getName() === 'Lamp 1')
        .listPrimitives()[0]
        .getMode(),
      0,
    )
  }
})

test('a label-only scene receives each additional native volume once, retaining its physical extent', async () => {
  const { appendUnlabelledVolumes } = await import('../../../scripts/lib/simulator-gltf.mjs')
  const a = readScene('Example', room, floor)
  const entry = { uuid: '18b724a3585c824aa91cb901eb743d33', origin: [1, 2, 3], rotation: [0, 0, 0, 1], box3: [0, 0, -2, 1, 1, 2] }
  const n = a.length
  appendUnlabelledVolumes(a, [{ ...entry, label: 'LAMP' }, { layout: {} }, entry])
  appendUnlabelledVolumes(a, [entry])
  assert.equal(a.length, n + 1)
  assert.deepEqual(a[n].center, [1.5, 2.5, 2])
  assert.equal(a[n].role, 'object')
  assert.equal(a[n].nativeUuid, entry.uuid)
  assert.equal(a[n].id, entry.uuid)
})
