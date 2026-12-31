// Offline simulator only. node tests/support/supplemental-overhead.mjs ROOMS RGBD NEW_OUTPUT
// Extra depth-only exposures from a virtual sensor. These have no colour
// evidence and must stay separate from the original 48 registered pairs.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { asFaces, boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { depthBuffer } from '../../scripts/lib/simulator-surface.mjs'
import { registeredDepth } from './guided-confirmation.mjs'
import { nearOverheadPlan } from './near-overhead.mjs'
import { readFrame } from './select-return-views.mjs'

function checkCamera(row, index, room) {
  assert(row.index === index && row.arRunId === 'virtual-' + room + '-first' && row.epoch === 0)
  assert(!row.poseUnavailable && row.scaleMode === 'webxr-metric')
  const { position: p, rotation: q } = row.pose
  assert([p.x, p.y, p.z].every(v => Number.isFinite(v) && Math.abs(v) <= 50))
  assert([q.x, q.y, q.z, q.w].every(Number.isFinite) && Math.abs(q.x*q.x + q.y*q.y + q.z*q.z + q.w*q.w - 1) < 1e-5)
  const d = row.depth
  assert(d.registration === 'color-frame' && d.encoding === 'raw' && d.unit === 'millimetre' && d.type === 'uint16le')
  assert.deepEqual(d.intrinsics, row.intrinsics)
  const { width, height, fx, fy, cx, cy } = row.intrinsics
  assert(width === 480 && height === 360 && d.width === width && d.height === height)
  assert([fx, fy, cx, cy].every(Number.isFinite))
  assert(fx > width / 4 && fx < 10 * width && fy > height / 4 && fy < 10 * height)
  assert(cx >= 0 && cx <= width && cy >= 0 && cy <= height)
}

// Freeze the camera plan from the measured first pass before opening the
// virtual environment. Use actual headings because tilts can change slots.
export function supplementalPlan(frames, room) {
  assert.equal(frames.length, 48)
  for (const [i, { row, depth }] of frames.entries()) {
    checkCamera(row, i, room)
    if (i < 18) assert.deepEqual(row.intrinsics, frames[0].row.intrinsics)
    assert.equal(depth.length, row.depth.width * row.depth.height * 2)
  }
  const trigger = nearOverheadPlan(frames)
  if (!trigger) return null
  const { width: w, height: h, fx, fy, cx, cy } = frames[0].row.intrinsics
  const cameras = []
  for (const { row } of frames) {
    const f = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().copy(row.pose.rotation))
    if (f.y <= .85 || f.y >= .99) continue
    const yaw = Math.atan2(-f.x, -f.z)
    const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
    for (const side of [-1, 1]) {
      const origin = new Vector3().copy(row.pose.position).addScaledVector(right, side * .09)
      origin.y -= .10
      assert(origin.toArray().every(v => Math.abs(v) <= 50))
      const m = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(1.345))
        .setPosition(origin).transpose().elements
      const transform = [0, 4, 8, 12].map(i => m.slice(i, i + 4))
      cameras.push({ sourceIndex: row.index, side, camera: { w, h, fx, fy, cx, cy, position: origin.toArray(), transform } })
    }
    if (cameras.length === 12) break
  }
  return cameras.length ? { anchor: trigger.anchor, cameras } : null
}

export async function readSupplementFrames(inputs, room) {
  const source = join(inputs, room, 'first')
  const manifest = await boundedFile(join(source, 'keyframes.jsonl'), 4 << 20)
  const rows = manifest.toString().trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 48)
  const frames = []
  for (const [i, row] of rows.entries()) {
    const { depth } = await readFrame(source, i, row)
    frames.push({ row, depth })
  }
  return { manifest, frames }
}

export async function captureSupplement(rooms, inputs, output, room) {
  const { manifest, frames } = await readSupplementFrames(inputs, room)
  const plan = supplementalPlan(frames, room)
  if (!plan) return null
  const mesh = await boundedFile(join(rooms, room, 'room.json'), 64 << 20)
  return writeSupplement(join(output, room), 'simulator-overhead-depth-v1', room, manifest, mesh, plan)
}

export async function writeSupplement(dest, kind, room, manifest, mesh, plan) {
  const faces = asFaces(JSON.parse(mesh).mesh)
  assert(faces.length, 'Missing virtual room geometry')
  await mkdir(dest, { mode: 0o700 })
  const write = (name, bytes) => writeFile(join(dest, name), bytes, { flag: 'wx', mode: 0o600 })
  const poses = [], captures = []
  for (const { camera, ...source } of plan.cameras) {
    const { w, h, fx, fy, cx, cy, transform } = camera
    const z = depthBuffer(faces, camera)
    const depth = registeredDepth(z, z.map(v => v <= 6 ? 1 : 0))
    const file = poses.length + '.u16'
    await write(file, depth)
    poses.push([w, h, fx, fy, cx, cy, transform])
    captures.push({ ...source, file, depthSha256: hash(depth) })
  }
  const data = JSON.stringify(poses)
  await write('frames.json', data)
  const provenance = {
    kind, room, anchor: plan.anchor, type: 'uint16le', unit: 'millimetre',
    firstPassSha256: hash(manifest), sourceMeshSha256: hash(mesh), framesSha256: hash(data), captures,
  }
  await write('provenance.json', JSON.stringify(provenance, null, 2))
  return provenance
}

if (import.meta.main) {
  const [rooms, inputs, output] = process.argv.slice(2)
  assert(process.argv.length === 5 && rooms && inputs && output, 'Expected ROOMS RGBD NEW_OUTPUT')
  const entries = await readdir(inputs, { withFileTypes: true })
  assert(entries.length && entries.every(entry => entry.isDirectory()))
  await mkdir(output, { mode: 0o700 })
  for (const { name } of entries) {
    const result = await captureSupplement(rooms, inputs, output, name)
    console.log(name, result?.captures.length ?? 0)
  }
}
