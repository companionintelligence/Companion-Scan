// Build an isolated, synthetic RGB-D fixture from a Meta replay. Geometry is
// rasterized from the registered simulator mesh. No target labels are read.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { questCamera, questRoom, questRoomMesh } from '../server/quest_room.ts'
import { asFaces, boundedFile, cameraFor } from './lib/room-geometry.mjs'
import { depthBuffer } from './lib/simulator-surface.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

/** Downsample in camera space before rasterizing, preserving the half-pixel convention. */
export function projectedDepth(faces, camera) {
  const { w, h, fx, fy, cx, cy } = camera
  const width = Math.min(w, 512), height = Math.max(1, Math.round(h * width / w))
  const buffer = depthBuffer(faces, { ...camera, w: width, h: height,
    fx: fx * width / w, fy: fy * height / h, cx: cx * width / w, cy: cy * height / h })
  const mm = Buffer.alloc(width * height * 2)
  for (let i = 0; i < buffer.length; ++i) {
    const z = buffer[i]
    if (z >= 0.12 && z <= 12) mm.writeUInt16LE(Math.round(z * 1000), i * 2)
  }
  return { width, height, data: deflateSync(mm) }
}

export async function replayMaskDepth(input, out, frameLimit = 16, picks = null) {
  assert(Number.isInteger(frameLimit) && frameLimit > 0 && frameLimit <= 32)
  const read = async name => JSON.parse(await boundedFile(join(input, name), 4 << 20))
  const replay = await read('replay.json')
  assert(replay.simulated === true && replay.source === 'Meta XR Simulator' && replay.trainingEye === 'left')
  const session = join(input, 'sess-meta-posed')
  const rows = (await boundedFile(join(session, 'keyframes.jsonl'), 4 << 20)).toString().trim().split('\n').map(v => JSON.parse(v))
  assert(rows.length > 0 && rows.length === replay.poses && rows.length <= 2000)
  const raw = await read('room.json')
  const room = questRoom(raw, rows.map(questCamera))
  assert(typeof room === 'object' && room && rows.every((row, i) => row.epoch === room.epoch &&
    row.index === i && row.file === 'kf-' + String(i).padStart(5, '0') + '.jpg' && row.arRunId == null))
  const mesh = questRoomMesh(raw.mesh, room.epoch)
  assert(typeof mesh === 'object' && mesh)
  const faces = asFaces(mesh)
  assert(faces.length)
  const save = (name, bytes) => writeFile(join(out, name), bytes, { mode: 0o600, flag: 'wx' })
  const records = []
  const count = Math.min(rows.length, frameLimit)
  if (picks !== null) {
    assert(Array.isArray(picks) && picks.length === count && new Set(picks).size === count)
    const known = new Set(rows.map(row => row.file))
    assert(picks.every(name => known.has(name)))
  }
  await mkdir(out, { mode: 0o700 })
  const byName = new Map(rows.map(row => [row.file, row]))
  for (let i = 0; i < count; i++) {
    const row = picks ? byName.get(picks[i]) : rows[Math.round(i * (rows.length - 1) / Math.max(1, count - 1))]
    const jpeg = await boundedFile(join(session, row.file), 12 << 20)
    const camera = cameraFor(row, jpeg)
    assert(camera && jpeg.length === row.bytes)
    const { width, height, data } = projectedDepth(faces, camera)
    const file = row.file.replace('.jpg', '.depth')
    await save(row.file, jpeg)
    await save(file, data)
    records.push({ ...row, imageSha256: sha(jpeg), depthSha256: sha(data), simulated: true,
      depth: { file, width, height, intrinsics: row.intrinsics, registration: 'color-frame',
        unit: 'millimetre', type: 'uint16le', encoding: 'deflate', source: 'simulator-mesh' } })
  }
  await save('keyframes.jsonl', records.map(item => JSON.stringify(item)).join('\n') + '\n')
  return { simulated: true, depthSource: 'simulator-mesh', frames: records.length }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output, limit] = process.argv
  console.log(await replayMaskDepth(input, output, limit === undefined ? 16 : Number(limit)))
}
