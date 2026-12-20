import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { hash } from '../../../scripts/lib/simulator-gltf.mjs'
import { replayMetaScene, replayMetaSuite, replayReferenceSet } from '../../../scripts/meta-scene-replay.mjs'
import { buildBrushDataset, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import { questCamera, questRoom, questRoomMesh } from '../../../server/quest_room.ts'

const environments = [{ id: 'room-a', name: 'Room A', current: true }]
const json = (dir: string, file: string, value: unknown) => writeFile(join(dir, file), JSON.stringify(value))

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'simulated-stereo-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'RoomA'), bounds = join(dir, 'bounds'), out = join(root, 'replay')
  await mkdir(bounds, { recursive: true })
  await json(root, 'rooms.json', environments)
  await json(dir, 'env.json', environments)
  await json(bounds, 'env.json', environments)
  await json(dir, 'complete.json', { name: 'RoomA', samples: 3, uniqueJPEGs: 6 })
  await writeFile(join(bounds, 'scene.csv'), [
    'FLOOR;0,0,0,-0.70710678,0,0,0.70710678,-2,-2,0,4,4,0',
    'CEILING;0,8,0,0.70710678,0,0,0.70710678,-2,-2,0,4,4,0',
    'WALL_FACE;0,4,-2,0,0,0,1,-2,-4,0,4,8,0',
    'LAMP;0.7,1,1,0,0,0,1,0,0,0,0,0,0',
  ].join('\n'))
  for (const name of ['floor', 'ceiling']) {
    await writeFile(join(bounds, name + '.csv'), '-2,-2\n2,-2\n2,2\n-2,2\n-2,-2')
  }
  const mesh = Buffer.alloc(48)
  mesh.writeFloatLE(1, 12)
  mesh.writeFloatLE(1, 28)
  mesh.writeUInt32LE(1, 40)
  mesh.writeUInt32LE(2, 44)
  await writeFile(join(bounds, 'mesh-0.bin'), mesh)
  await json(bounds, 'spaces.json', { spaces: [{
    meshFile: 'mesh-0.bin', label: 'GLOBAL_MESH', vertices: 3, indices: 3, origin: [1, 2, 3], rotation: [0, 0, 1, 0],
  }] })
  async function eye(right: boolean) {
    const folder = right ? 'right' : 'frames'
    await mkdir(join(dir, folder))
    const frames = []
    for (let i = 0; i < 3; i++) {
      const jpeg = await sharp({ create: {
        width: 64, height: 48, channels: 3, background: { r: 50 * i, g: right ? 80 : 0, b: 12 },
      } }).jpeg().toBuffer()
      const file_path = folder + '/kf-' + i + '.jpg'
      await writeFile(join(dir, file_path), jpeg)
      // Looking toward -X, so the right eye is displaced along -Z.
      frames.push({
        file_path, sha256: hash(jpeg), xrPoseSampleTimeNs: i * 2e6 + (right ? 1e6 : 0),
        transform_matrix: [[0, 0, 1, i / 2], [0, 1, 0, 1.6], [-1, 0, 0, right ? -0.06 : 0], [0, 0, 0, 1]],
      })
    }
    const config = { w: 64, h: 48, fl_x: 31, fl_y: 33, cx: right ? 26 : 38, cy: 24, frames }
    await json(dir, right ? 'transforms-right.json' : 'transforms.json', config)
    return config
  }
  const left = await eye(false), right = await eye(true)
  return { root, dir, bounds, out, left, right }
}

test('a suite produces pose-free and calibrated Scan sessions, a held-out right eye and a Quest room', async t => {
  const { root, out, left } = await fixture(t)
  const result = await replayMetaSuite(root, out)
  assert.deepEqual([result.rooms, result.poses, result.images], [1, 3, 6])
  const report = result.runs[0]
  assert.deepEqual([report.areaM2, report.ceilingHeightM, report.planes, report.objects, report.triangles], [16, 8, 3, 1, 1])
  assert.equal(report.maxPairSkewMs, 1)
  assert.ok(Math.abs(report.baselineRangeM[0] - 0.06) < 1e-8)
  const roomDir = join(out, 'RoomA')
  const raw = join(roomDir, 'sess-meta-raw'), posed = join(roomDir, 'sess-meta-posed')
  const frames = await readKeyframes(posed)
  assert.equal(frames.length, 3)
  assert.deepEqual(frames.map(f => f.timestamp), [0, 2, 4])
  assert.deepEqual(await readKeyframes(raw), frames.map(({ epoch, pose, ...meta }) => meta))
  const room = JSON.parse(await readFile(join(roomDir, 'room.json'), 'utf8'))
  assert.equal(typeof questRoom(room, frames.map(f => questCamera({ ...f }))), 'object')
  assert.equal(typeof questRoomMesh(room.mesh, room.epoch), 'object')
  assert.deepEqual(room.mesh.positions, [1, 2, 3, 0, 2, 3, 1, 1, 3])
  const dataset = await buildBrushDataset({ sessionDir: posed, minSharpness: 0 })
  const generated = JSON.parse(await readFile(dataset.transformsPath, 'utf8'))
  assert.equal(generated.frames.length, 3)
  for (const [i, f] of generated.frames.entries()) {
    assert.deepEqual([f.fl_x, f.fl_y, f.cx, f.cy], [31, 33, 38, 24])
    const file = frames[i].file!
    const digest = left.frames[i].sha256
    assert.equal(hash(await readFile(join(raw, file))), digest)
    assert.equal(hash(await readFile(join(posed, file))), digest)
    for (const [j, x] of left.frames[i].transform_matrix.flat().entries()) {
      assert.ok(Math.abs(f.transform_matrix.flat()[j] - x) < 1e-7)
    }
  }
  await assert.rejects(replayMetaSuite(root, out), { code: 'EEXIST' })
  assert.equal(hash(await readFile(join(raw, frames[0].file!))), left.frames[0].sha256)
})

test('the paired-view CLI replays an asymmetric lens and excludes the nearest camera on a return visit', async t => {
  const { root, out, bounds } = await fixture(t)
  const mesh = Buffer.alloc(48)
  mesh.writeFloatLE(4, 16)
  mesh.writeFloatLE(4, 32)
  mesh.writeUInt32LE(1, 40)
  mesh.writeUInt32LE(2, 44)
  await writeFile(join(bounds, 'mesh-0.bin'), mesh)
  await json(bounds, 'spaces.json', { spaces: [{
    meshFile: 'mesh-0.bin', label: 'GLOBAL_MESH', vertices: 3, indices: 3, origin: [-2, 0, -2], rotation: [0, 0, 0, 1],
  }] })
  const cli = fileURLToPath(new URL('../../../scripts/compare-simulator-views.mjs', import.meta.url))
  const run = () => promisify(execFile)(process.execPath, [cli, root, out, root])
  await run()
  const report = JSON.parse(await readFile(join(out, 'scores.json'), 'utf8'))
  const { stereo, revisit } = report.rooms[0]
  assert.equal(stereo.views, 3)
  assert.ok(stereo.scores.before > 0)
  assert.equal(stereo.scores.commonBefore, stereo.scores.commonAfter)
  assert.equal(revisit.views, 3)
  const frames = JSON.parse(await readFile(join(out, 'RoomA', 'revisit.json'), 'utf8'))
  for (const row of frames) {
    assert.ok(row.sources.length > 0)
    for (const view of row.sources) assert.notEqual(view.pose, row.id)
  }
  assert.match(await readFile(join(out, 'index.html'), 'utf8'), /Withheld/)
  await assert.rejects(run(), /EEXIST/)
})

test('stale room selection, incomplete coverage and duplicate inventory entries cannot produce a pass', async t => {
  const { root, bounds, out } = await fixture(t)
  await json(bounds, 'env.json', [{ id: 'room-b', name: 'Room B', current: true }])
  await assert.rejects(replayMetaSuite(root, out), /Different environment/)
  await json(bounds, 'env.json', environments)
  await json(root, 'rooms.json', [...environments, ...environments])
  await assert.rejects(replayMetaSuite(root, out), /Duplicate/)
  await json(root, 'rooms.json', [...environments, { id: 'b', name: 'Absent' }])
  await assert.rejects(replayMetaSuite(root, out), /Absent/)
  await assert.rejects(readFile(join(out, 'suite.json')), { code: 'ENOENT' })
})

test('stereo validation rejects mismatched eye order, tampering, timing, eye selection and calibration', async t => {
  const { dir, out, right } = await fixture(t)
  const reject = async (edit: (doc: typeof right) => void, message: RegExp) => {
    const doc = structuredClone(right)
    edit(doc)
    await json(dir, 'transforms-right.json', doc)
    await assert.rejects(replayMetaScene(dir, out), message)
  }
  await reject(d => { d.frames.pop() }, /Incomplete/)
  await reject(d => { d.frames[0].transform_matrix[2][3] = 0.06 }, /separation/)
  await reject(d => { d.frames[0].sha256 = '0'.repeat(64) }, /SHA-256/)
  await reject(d => { d.frames[1].xrPoseSampleTimeNs = 0 }, /Non-monotonic/)
  await reject(d => { d.frames[1].file_path = d.frames[0].file_path }, /names disagree/)
  await reject(d => { d.cy = 120 }, /principal point/)
  await reject(d => { d.w = 100 }, /eye sizes/)
  await json(dir, 'transforms-right.json', right)
  await writeFile(join(dir, right.frames[1].file_path), await readFile(join(dir, right.frames[0].file_path)))
  await reject(d => { d.frames[1].sha256 = d.frames[0].sha256 }, /Duplicate camera image/)
  await assert.rejects(readFile(join(out, 'sess-meta-raw', 'kf-00000.jpg')), { code: 'ENOENT' })
})

test('the replay refuses links and broken mesh indices', async t => {
  const { dir, out, bounds } = await fixture(t)
  const path = join(bounds, 'mesh-0.bin')
  const data = await readFile(path)
  data.writeUInt32LE(10, 44)
  await writeFile(path, data)
  await assert.rejects(replayMetaScene(dir, out), /Rejected mesh/)
  if (process.platform === 'win32') return
  await rm(path)
  await symlink(join(bounds, 'floor.csv'), path)
  await assert.rejects(replayMetaScene(dir, out), { code: 'ELOOP' })
})

test('static references preserve restarts and never produce a stitched visit', async t => {
  const { dir, out, left, right } = await fixture(t)
  for (const [filename, doc] of [['transforms.json', left], ['transforms-right.json', right]] as const) {
    const frames = doc.frames.map((frame, i) => ({
      ...frame, session: i < 2 ? 2 : 7, xrPoseSampleTimeNs: i < 2 ? frame.xrPoseSampleTimeNs : 0,
    }))
    await json(dir, filename, { ...doc, frames })
  }
  await assert.rejects(replayMetaScene(dir, out), /Multiple runtime sessions/)
  const meta = await replayReferenceSet(dir, out)
  assert.deepEqual(meta.referenceSessions, [2,7])
  assert.equal(meta.purpose, 'localization-reference-only')
  await assert.rejects(readFile(join(out, 'sess-meta-posed/keyframes.jsonl')), { code: 'ENOENT' })
  assert.equal(JSON.parse(await readFile(join(out, '7/measured/replay.json'), 'utf8')).poses, 1)
  await assert.rejects(replayReferenceSet(dir, out), { code:'EEXIST' })
  await rm(out, { recursive: true })
  await writeFile(join(dir, left.frames[2]!.file_path), 'broken')
  await assert.rejects(replayReferenceSet(dir, out), /JPEG|dimensions/)
  await assert.rejects(readFile(join(out, '2/measured/replay.json')), { code:'ENOENT' })
})
