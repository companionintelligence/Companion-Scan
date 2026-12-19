// Experimental seed for the fixed-pose replay. Only the foremost measured
// surface gets color, and only from training frames that actually see it.
import { join } from 'node:path'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { questCamera, questRoom, questRoomMesh } from '../../server/quest_room.ts'
import { SPLAT_HOLDOUT_EVERY } from '../../server/splat/splat_holdout.ts'
import { asFaces, boundedFile, cameraFor } from './room-geometry.mjs'
import { depthBuffer } from './simulator-surface.mjs'

export async function measuredSeed(records, session, raw) {
  const room = questRoom(raw, records.map(questCamera))
  assert(typeof room === 'object', 'Need aligned room and cameras from one epoch')
  const runs = new Set(records.map(r => r.arRunId ?? null))
  assert(runs.size === 1 && [raw.arRunId, raw.walk?.arRunId, raw.mesh?.arRunId].every(
    id => id == null || runs.has(id)), 'Need one tracking run for cameras and mesh')
  const mesh = questRoomMesh(raw.mesh, room.epoch)
  assert(typeof mesh === 'object', 'Need measured triangles from the same epoch')
  assert(records.length >= SPLAT_HOLDOUT_EVERY && records.length <= 64, 'Expected a short check-views replay')
  const faces = asFaces(mesh)
  const cells = new Map()
  for (const [index, record] of records.entries()) {
    assert(record.index === index && record.file === 'kf-' + String(index).padStart(5, '0') + '.jpg')
    if (index % SPLAT_HOLDOUT_EVERY === 0) continue
    const bytes = await boundedFile(join(session, record.file), 20 * 1024 ** 2)
    const camera = cameraFor(record, bytes)
    assert(camera, 'Need calibrated color')
    const { w, h, fx, fy, cx, cy, transform, position } = camera
    const z = depthBuffer(faces, camera)
    const rgb = await sharp(bytes).toColourspace('srgb').removeAlpha().raw().toBuffer()
    const stride = Math.max(2, Math.ceil(Math.max(w, h) / 144))
    for (let y = 1; y < h - 1; y += stride) for (let x = 1; x < w - 1; x += stride) {
      const i = y * w + x, d = z[i]
      if (!(d > .2 && d < 8)) continue
      // Skip silhouettes. A single sample crossing an edge paints the back wall.
      if ([i-1, i+1, i-w, i+w].some(j => Math.abs(z[j] - d) > .04)) continue
      const u = d * (x + .5 - cx) / fx, v = d * (cy - y - .5) / fy
      const xyz = position.map((p,j) => p + transform[j][0]*u + transform[j][1]*v - transform[j][2]*d)
      const key = xyz.map(p => Math.floor(p / .04)).join()
      const cell = cells.get(key) ?? { candidates: [] }
      if (cell.confirmed || cell.last === index) continue
      cell.last = index
      const color = [rgb[3*i], rgb[3*i+1], rgb[3*i+2]]
      // A noisy first view must not veto a later consistent pair. Limit
      // retained alternatives and count at most one vote per camera frame.
      cell.confirmed = cell.candidates.find(first =>
        Math.hypot(...position.map((p,j) => p-first.position[j])) >= .05 &&
        Math.max(...color.map((c,j) => Math.abs(c-first.rgb[j]))) <= 40)
      if (cell.confirmed) cell.candidates.length = 0
      // Retain the latest observation even after a stationary lead-in.
      else cell.candidates[Math.min(2, cell.candidates.length)] = { position, xyz, rgb: color }
      cells.set(key, cell)
    }
  }
  return [...cells.values()].flatMap(({ confirmed }) => confirmed ? [{ xyz: confirmed.xyz, rgb: confirmed.rgb }] : [])
}
