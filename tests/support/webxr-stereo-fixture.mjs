/** Produce WebXR-shaped poses for the lateral replay and *separate* scoring depth. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Quaternion } from 'three'
import sharp from 'sharp'
import { prepareReplay, virtualCamera } from './xr8-trajectory.mjs'

const [room, indices, out, ...extra] = process.argv.slice(2)
assert(room && out && /^\d+(,\d+){0,3}$/.test(indices) && !extra.length, 'Usage: REPLAY_ROOM VIEW[,VIEW...] NEW_FOLDER')
const views = indices.split(',').map(Number)
assert(views.every((v, i) => i === 0 || v > views[i - 1]), 'Choose ordered, distinct views')
const arRunId = 'virtual-' + randomUUID() + '.0'
const rows = []
await mkdir(out)
await mkdir(join(out, 'session'))
for (const [step, index] of views.entries()) {
  const { origin, render } = await prepareReplay(room, index)
  // All sweeps in this synthetic run use the same replay's world frame.
  for (const phase of [60, 72, 84]) {
    const i = step * 144 + phase
    const camera = virtualCamera(origin, phase)
    const { transform, position: [x, y, z], w, h, cx, cy, fx, fy } = camera
    const rot = new Quaternion().setFromRotationMatrix(new Matrix4().set(...transform.flat()))
    const file = 'kf-' + String(i).padStart(5, '0') + '.jpg'
    rows.push({
      index: i, file, timestamp: 1e3*i/24, epoch: 0, arRunId, scaleMode: 'webxr-metric',
      pose: { position: { x, y, z }, rotation: { x: rot.x, y: rot.y, z: rot.z, w: rot.w } },
      intrinsics: { width: w, height: h, fx, fy, cx, cy, perFrame: true },
    })
    const { rgb, depth } = render(camera)
    await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 })
      .toFile(join(out, 'session', file))
    if (phase === 72) await writeFile(join(out, step ? 'reference-' + i + '.f32' : 'reference.f32'), depth)
  }
}
await writeFile(join(out, 'session', 'keyframes.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
