// Simulator only. node tests/support/supplemental-sweep.mjs ROOMS RGBD RETURNS [--parallax]
// Revisit the interior of each sector after the first pass detects a close
// overhead obstruction. The virtual mesh supplies depth only after pose selection.
import assert from 'node:assert/strict'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Vector3 } from 'three'
import { boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { readSupplementFrames, supplementalPlan, writeSupplement } from './supplemental-overhead.mjs'

export function sweepPlan(frames, room, { parallax = false } = {}) {
  const trigger = supplementalPlan(frames, room)
  if (!trigger) return null
  const ring = frames.slice(0, 18).map(({ row }) => new Vector3().copy(row.pose.position))
  const centre = ring.reduce((sum, v) => sum.add(v), new Vector3()).divideScalar(ring.length)
  const cameras = ring.map((p, sourceIndex) => {
    const next = ring[(sourceIndex + 1) % ring.length]
    // The optional wider second sensor samples an outer ring toward the
    // next sector. Both paths are determined by the first walk alone.
    const radius = parallax ? .86 : (sourceIndex % 2 ? .68 : .53)
    const origin = centre.clone().lerp(p.clone().lerp(next, parallax ? .70 : .5), radius)
    origin.y -= parallax ? .02 : .07
    assert(origin.toArray().every(v => Math.abs(v) <= 50))
    const yaw = Math.atan2(origin.x - centre.x, origin.z - centre.z)
    const mat = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX((parallax ? 55 : 68) * Math.PI / 180))
      .setPosition(origin).transpose().elements
    const transform = [0, 4, 8, 12].map(i => mat.slice(i, i + 4))
    const { width: w, height: h, fx, fy, cx, cy } = parallax
      ? { width: 800, height: 600, fx: 480, fy: 480, cx: 400, cy: 300 }
      : frames[sourceIndex].row.intrinsics
    return { sourceIndex, camera: { w, h, fx, fy, cx, cy, position: origin.toArray(), transform } }
  })
  return { anchor: trigger.anchor, cameras }
}

export async function captureSweep(rooms, inputs, output, room, { parallax = false } = {}) {
  assert(room && !/[\\/]/.test(room) && room !== '.' && room !== '..')
  const parent = join(output, room)
  assert((await lstat(parent)).isDirectory())
  const overhead = JSON.parse(await boundedFile(join(parent, 'provenance.json'), 16384))
  const { manifest, frames } = await readSupplementFrames(inputs, room)
  const plan = sweepPlan(frames, room, { parallax })
  if (!plan) return null
  assert(overhead.kind === 'simulator-overhead-depth-v1' && overhead.room === room && overhead.anchor === plan.anchor)
  assert.equal(overhead.firstPassSha256, hash(manifest), 'Overhead frames belong to a different walk')
  const mesh = await boundedFile(join(rooms, room, 'room.json'), 64 << 20)
  assert.equal(overhead.sourceMeshSha256, hash(mesh), 'Overhead frames belong to a different mesh')
  const group = parallax ? 'parallax' : 'sweep'
  return writeSupplement(join(parent, group), 'simulator-' + group + '-depth-v1', room, manifest, mesh, plan)
}

if (import.meta.main) {
  const [rooms, inputs, output, flag] = process.argv.slice(2)
  const parallax = flag === '--parallax'
  assert(process.argv.length === (parallax ? 6 : 5) && rooms && inputs && output, 'Expected ROOMS RGBD RETURNS [--parallax]')
  assert((await lstat(output)).isDirectory())
  const entries = await readdir(output, { withFileTypes: true })
  for (const entry of entries) {
    assert(entry.isDirectory())
    const result = await captureSweep(rooms, inputs, output, entry.name, { parallax })
    console.log(entry.name, result?.captures.length ?? 0)
  }
}
