/** Produce WebXR-shaped poses for the lateral replay and *separate* scoring depth. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Quaternion } from 'three'
import sharp from 'sharp'
import { prepareReplay, virtualCamera } from './xr8-trajectory.mjs'

const [room, index, out, ...extra] = process.argv.slice(2)
assert(room && out && /^\d+$/.test(index) && !extra.length, 'Usage: REPLAY_ROOM VIEW NEW_FOLDER')
const { origin, render } = await prepareReplay(room, index)
const rows = [60, 72, 84].map(i => {
  const { transform, position: [x, y, z], w, h, cx, cy, fx, fy } = virtualCamera(origin, i)
  const rot = new Quaternion().setFromRotationMatrix(new Matrix4().set(...transform.flat()))
  return {
    index: i, file: 'kf-' + String(i).padStart(5, '0') + '.jpg', timestamp: 1e3*i/24,
    epoch: 0, arRunId: 'virtual.0', scaleMode: 'webxr-metric',
    pose: { position: { x, y, z }, rotation: { x: rot.x, y: rot.y, z: rot.z, w: rot.w } },
    intrinsics: { width: w, height: h, fx, fy, cx, cy, perFrame: true },
  }
})
await mkdir(out)
await mkdir(join(out, 'session'))
await writeFile(join(out, 'session', 'keyframes.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'))
for (const row of rows) {
  const { rgb, depth } = render(virtualCamera(origin, row.index))
  const { width, height } = row.intrinsics
  await sharp(rgb, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 })
    .toFile(join(out, 'session', row.file))
  if (row.index === 72) await writeFile(join(out, 'reference.f32'), depth)
}
