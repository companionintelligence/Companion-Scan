// Offline simulator only. node tests/support/supplemental-floor.mjs ROOMS RGBD OUTPUT GUIDES
// First-pass measurements choose the target and the two supporting poses.
// The virtual room is opened only after freezing all four camera transforms.
import assert from 'node:assert/strict'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Vector3 } from 'three'
import { asFaces, boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { depthBuffer } from '../../scripts/lib/simulator-surface.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { readFrame } from './select-return-views.mjs'

const coordinate = v => Number.isFinite(v) && Math.abs(v) <= 50

export function floorPlan(manifest, guide, room) {
  const { target, poses, firstPassSha256 } = guide
  assert.equal(firstPassSha256, hash(manifest), 'Floor guide belongs to another first pass')
  const rows = manifest.toString().trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 48)
  assert(Array.isArray(target) && target.length === 3 && target.every(coordinate))
  assert(Array.isArray(poses) && poses.length === 2 && poses[0] !== poses[1])
  assert(poses.every(i => Number.isInteger(i) && i >= 0 && i < rows.length))
  for (const [i, row] of rows.entries()) {
    assert(row.index === i && row.arRunId === 'virtual-' + room + '-first' && row.epoch === 0)
    assert(!row.poseUnavailable && row.scaleMode === 'webxr-metric')
    const { x, y, z } = row.pose.position
    assert([x, y, z].every(coordinate))
    assert(row.depth.registration === 'color-frame' && row.depth.unit === 'millimetre' && row.depth.encoding === 'raw')
    assert.deepEqual(row.depth.intrinsics, row.intrinsics)
  }
  const { width: w, height: h, fx, fy, cx, cy } = rows[0].intrinsics
  assert(w === 480 && h === 360 && [fx, fy, cx, cy].every(Number.isFinite))
  assert(fx > w / 4 && fx < w * 10 && fy > h / 4 && fy < h * 10 && cx >= 0 && cx <= w && cy >= 0 && cy <= h)
  const aim = new Vector3(...target)
  const [near] = poses.map(i => new Vector3().copy(rows[i].pose.position)).sort((p, q) => p.distanceTo(aim) - q.distanceTo(aim))
  const walk = aim.clone().sub(near).setY(0).normalize()
  assert(walk.lengthSq() > 0 && near.y - .20 > aim.y, 'Expected a distinct lower target')
  const side = new Vector3(walk.z, 0, -walk.x)
  const cameras = []
  for (const [ahead, offset] of [[.16, .14], [.32, .14], [.12, .65], [.36, .74]]) {
    const origin = near.clone().addScaledVector(walk, ahead).addScaledVector(side, offset)
    origin.y -= .20
    assert(origin.toArray().every(coordinate))
    const forward = aim.clone().sub(origin).normalize()
    const yaw = Math.atan2(-forward.x, -forward.z), tilt = Math.asin(forward.y)
    const mat = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(tilt))
      .setPosition(origin).transpose().elements
    const transform = [0, 4, 8, 12].map(i => mat.slice(i, i + 4))
    cameras.push({ w, h, fx, fy, cx, cy, position: origin.toArray(), transform })
  }
  return { rows, cameras }
}

export async function captureFloor(rooms, inputs, output, guides, room) {
  assert(room && !/[\\/]/.test(room) && room !== '.' && room !== '..')
  const guide = JSON.parse(await boundedFile(join(guides, room, 'floor-guide.json'), 4096))
  const source = join(inputs, room, 'first')
  const manifest = await boundedFile(join(source, 'keyframes.jsonl'), 4 << 20)
  const { rows, cameras } = floorPlan(manifest, guide, room)
  for (const [i, row] of rows.entries()) await readFrame(source, i, row)
  const mesh = await boundedFile(join(rooms, room, 'room.json'), 64 << 20)
  const faces = asFaces(JSON.parse(mesh).mesh)
  assert(faces.length, 'Missing virtual room geometry')
  const parent = join(output, room)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  assert((await lstat(parent)).isDirectory())
  const dest = join(parent, 'floor')
  await mkdir(dest, { mode: 0o700 })
  const write = (name, bytes) => writeFile(join(dest, name), bytes, { flag: 'wx', mode: 0o600 })
  const frames = [], captures = []
  for (const camera of cameras) {
    const { w, h, fx, fy, cx, cy, transform } = camera
    const z = depthBuffer(faces, camera)
    const depth = registeredDepth(z, z.map(v => v <= 6 ? 1 : 0))
    const file = frames.length + '.u16'
    await write(file, depth)
    frames.push([w, h, fx, fy, cx, cy, transform])
    captures.push({ file, depthSha256: hash(depth) })
  }
  const data = JSON.stringify(frames)
  await write('frames.json', data)
  const { target, poses, firstPassSha256 } = guide
  const provenance = {
    kind: 'simulator-floor-depth-v1', room, target, poses, firstPassSha256,
    sourceMeshSha256: hash(mesh), framesSha256: hash(data), captures,
  }
  await write('provenance.json', JSON.stringify(provenance, null, 2))
  return provenance
}

if (import.meta.main) {
  const [rooms, inputs, output, guides] = process.argv.slice(2)
  assert(process.argv.length === 6 && rooms && inputs && output && guides, 'Expected ROOMS RGBD OUTPUT GUIDES')
  const entries = await readdir(inputs, { withFileTypes: true })
  const available = new Set(await readdir(guides))
  for (const entry of entries) {
    if (!entry.isDirectory() || !available.has(entry.name)) continue
    const dir = join(guides, entry.name)
    assert((await lstat(dir)).isDirectory())
    if (!(await readdir(dir)).includes('floor-guide.json')) continue
    const result = await captureFloor(rooms, inputs, output, guides, entry.name)
    console.log(entry.name, result.captures.length)
  }
}
