import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Matrix4, Quaternion } from 'three'
import { captureSupplement, supplementalPlan } from '../../support/supplemental-overhead.mjs'
import { captureSweep, sweepPlan } from '../../support/supplemental-sweep.mjs'

const room = 'example'
const width = 480, height = 360
const sample = (mm: number) => Buffer.alloc(width * height * 2, Buffer.from([mm & 255, mm >> 8]))
const empty = sample(0), clipped = sample(190), close = sample(700)
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const rotation = (pitch: number) => new Quaternion().setFromRotationMatrix(new Matrix4().makeRotationX(pitch))

function walk() {
  return Array.from({ length: 48 }, (_, index) => {
    const intrinsics = { width, height, fx: 350, fy: 350, cx: 240, cy: 180 }
    const pose = { position: { x: index / 10, y: 1.6, z: 0 }, rotation: rotation(index === 45 ? 1.2 : 0) }
    const row = {
      index, epoch: 0, arRunId: 'virtual-' + room + '-first', scaleMode: 'webxr-metric', intrinsics, pose,
      depth: { width, height, intrinsics, type: 'uint16le', unit: 'millimetre', encoding: 'raw', registration: 'color-frame' },
    }
    return { row, depth: index === 30 ? clipped : index === 45 ? close : empty }
  })
}

test('both near signals and a steep heading are required', () => {
  const frames = walk()
  frames[30]!.depth = empty
  assert.equal(supplementalPlan(frames, room), null)
  assert.equal(sweepPlan(frames, room), null)
  frames[30]!.depth = clipped
  frames[45]!.depth = empty
  assert.equal(supplementalPlan(frames, room), null)
  frames[45]!.depth = close
  frames[45]!.row.pose.rotation = rotation(Math.PI / 2)
  assert.equal(supplementalPlan(frames, room), null)
})

test('offset pairs follow the actual pose, use the ring lens and cap exposure count', () => {
  const frames = walk()
  for (let i = 19; i < 30; i++) frames[i]!.row.pose.rotation = rotation(1.22)
  frames[19]!.row.intrinsics.fx = 240
  const plan = supplementalPlan(frames, room)
  assert(plan)
  assert.equal(plan.anchor, 45)
  assert.equal(plan.cameras.length, 12)
  for (const [i, { sourceIndex, side, camera }] of plan.cameras.entries()) {
    assert.equal(sourceIndex, 19 + Math.floor(i / 2))
    assert.equal(side, i % 2 ? 1 : -1)
    assert.equal(camera.fx, 350)
    assert.deepEqual(camera.position, [sourceIndex / 10 + side * .09, 1.5, 0])
    assert.equal(camera.transform[0][3], camera.position[0])
    assert.equal(camera.transform[1][3], camera.position[1])
    assert.equal(camera.transform[1][2], -Math.sin(1.345))
  }
})

test('rejects a different pass, invalid pose, bad calibration and malformed depth', () => {
  assert.throws(() => supplementalPlan(walk().slice(1), room))
  assert.throws(() => supplementalPlan(walk(), 'other'))
  const frames = walk()
  frames[45]!.row.pose.rotation.w = 2
  assert.throws(() => supplementalPlan(frames, room))
  const lens = walk()
  lens[45]!.row.depth.intrinsics = { ...lens[45]!.row.intrinsics, fx: 240 }
  assert.throws(() => supplementalPlan(lens, room))
  const depth = walk()
  depth[2]!.depth = Buffer.alloc(12)
  assert.throws(() => supplementalPlan(depth, room))
})

test('depth-only output links the unmodified first pass, source mesh, cameras and rasters', async t => {
  const root = await mkdtemp(join(tmpdir(), 'overhead-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const input = join(root, 'views'), rooms = join(root, 'rooms'), output = join(root, 'extra')
  const first = join(input, room, 'first'), dest = join(output, room)
  await mkdir(first, { recursive: true })
  await mkdir(join(rooms, room), { recursive: true })
  await mkdir(output)
  const geometry = Buffer.from(JSON.stringify({
    mesh: { positions: [0, 2.5, -4, 9, 2.5, -4, 9, 2.5, 4, 0, 2.5, 4], indices: [0, 1, 2, 0, 2, 3] },
  }))
  await writeFile(join(rooms, room, 'room.json'), geometry)
  const photo = Buffer.from('fixture')
  const rows = []
  const saved = new Map<Buffer, string>()
  for (const { row, depth } of walk()) {
    const name = 'kf-' + String(row.index).padStart(5, '0')
    const file = name + '.jpg', raster = name + '.depth'
    for (const [data, path] of [[photo, join(first, file)], [depth, join(first, raster)]] as const) {
      const previous = saved.get(data)
      if (previous) await link(previous, path)
      else { await writeFile(path, data); saved.set(data, path) }
    }
    const { x, y, z, w } = row.pose.rotation
    rows.push({ ...row, pose: { ...row.pose, rotation: { x, y, z, w } }, file, bytes: photo.length,
      sha256: sha(photo), depth: { ...row.depth, file: raster }, depthSha256: sha(depth) })
  }
  const manifest = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  await writeFile(join(first, 'keyframes.jsonl'), manifest)
  const record = await captureSupplement(rooms, input, output, room)
  assert(record)
  assert.equal(record.firstPassSha256, sha(manifest))
  assert.equal(record.sourceMeshSha256, sha(geometry))
  assert.equal(record.framesSha256, sha(await readFile(join(dest, 'frames.json'))))
  assert.deepEqual(record, JSON.parse(await readFile(join(dest, 'provenance.json'), 'utf8')))
  assert.deepEqual((await readdir(dest)).sort(), ['0.u16', '1.u16', 'frames.json', 'provenance.json'])
  for (const { file, depthSha256 } of record.captures) {
    const data = await readFile(join(dest, file))
    assert.equal(sha(data), depthSha256)
    assert.equal(data.length, width * height * 2)
    assert(data.readUInt16LE(2 * (180 * width + 240)) > 0)
  }
  await writeFile(join(rooms, room, 'room.json'), Buffer.concat([geometry, Buffer.from(' ')]))
  await assert.rejects(captureSweep(rooms, input, output, room), /different mesh/)
  await writeFile(join(rooms, room, 'room.json'), geometry)
  const sweep = await captureSweep(rooms, input, output, room)
  assert(sweep)
  assert.equal(sweep.kind, 'simulator-sweep-depth-v1')
  assert.equal(sweep.firstPassSha256, sha(manifest))
  assert.equal(sweep.sourceMeshSha256, sha(geometry))
  assert.equal(sweep.framesSha256, sha(await readFile(join(dest, 'sweep', 'frames.json'))))
  assert.equal(sweep.captures.length, 18)
  for (const [i, record] of sweep.captures.entries()) {
    assert.equal(record.sourceIndex, i)
    assert.equal(record.depthSha256, sha(await readFile(join(dest, 'sweep', i + '.u16'))))
  }
  await assert.rejects(captureSweep(rooms, input, output, room), /EEXIST/)
  assert.deepEqual(await readFile(join(first, 'keyframes.jsonl')), manifest)
  await writeFile(join(first, 'kf-00030.depth'), Buffer.alloc(width * height * 2))
  await assert.rejects(captureSupplement(rooms, input, output, room), /strictly equal/)
})

test('sweep cameras bisect each ring segment, alternate radius and tilt inward at 68°', () => {
  const frames = walk()
  for (let i = 0; i < 18; i++) {
    const theta = i * Math.PI / 9
    frames[i]!.row.pose.position = { x: 1 + Math.sin(theta), y: 1.6, z: 2 + Math.cos(theta) }
  }
  const sweep = sweepPlan(frames, room)
  assert(sweep)
  assert.equal(sweep.cameras.length, 18)
  for (const [i, { camera, sourceIndex }] of sweep.cameras.entries()) {
    assert.equal(i, sourceIndex)
    const theta = (i + .5) * Math.PI / 9
    const radius = (i % 2 ? .68 : .53) * Math.cos(Math.PI / 18)
    const pitch = 68 * Math.PI / 180
    const [x, y, z] = camera.position
    assert(Math.abs(x - (1 + radius * Math.sin(theta))) < 1e-10)
    assert(Math.abs(y - 1.53) < 1e-10)
    assert(Math.abs(z - (2 + radius * Math.cos(theta))) < 1e-10)
    assert(Math.abs(camera.transform[0][2] - Math.sin(theta) * Math.cos(pitch)) < 1e-10)
    assert(Math.abs(camera.transform[1][2] + Math.sin(pitch)) < 1e-10)
    assert(Math.abs(camera.transform[2][2] - Math.cos(theta) * Math.cos(pitch)) < 1e-10)
  }
})
