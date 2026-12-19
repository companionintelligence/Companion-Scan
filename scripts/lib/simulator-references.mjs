// Offline reference sets only. Never splice query sessions or expose this path to a live client.
import assert from 'node:assert/strict'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sampleEvenly } from '../../server/sample_even.ts'
import { isUsablePose } from '../../src/ar/scene-geometry.ts'
import { replayReferenceDepth } from '../replay-mask-depth.mjs'
import { boundedFile } from './room-geometry.mjs'

const read = async (folder, name) => JSON.parse(await boundedFile(join(folder, name), 1 << 20))
const lines = async path => (await boundedFile(path, 4 << 20)).toString().trim().split('\n').map(v => JSON.parse(v))

// Each source has already passed the single-session OpenXR export. Numbered
// directories only. Shared coordinates require byte-identical measured geometry.
export function stageSessions(meta, name) {
  assert(meta.simulated === true && meta.source === 'Meta XR Simulator' && meta.name === name)
  if (meta.referenceSessions === undefined) return null
  const ids = meta.referenceSessions
  assert(meta.purpose === 'localization-reference-only' && Array.isArray(ids) && ids.length > 0 && ids.length <= 32)
  assert(ids.every((id, i) => Number.isSafeInteger(id) && id > 0 && (!i || id > ids[i-1])))
  return ids
}

export async function prepareReferences(src, target, name, limit, eligible) {
  const ids = stageSessions(await read(src, 'replay.json'), name)
  const scene = await boundedFile(join(src, 'room.json'), 4 << 20)
  const pool = []
  for (const id of ids ?? [0]) {
    const dir = id ? join(src, String(id), 'measured') : src
    if (id) {
      const meta = await read(dir, 'replay.json')
      assert(!stageSessions(meta, name) && meta.trainingEye === 'left' && meta.heldOutEye === 'right')
      assert(scene.equals(await boundedFile(join(dir, 'room.json'), 4 << 20)), 'Reference coordinate frame changed')
    }
    const rows = await lines(join(dir, 'sess-meta-posed', 'keyframes.jsonl'))
    assert(rows.length <= 2000 && rows.every(r => isUsablePose(r.pose)), 'Invalid map pose')
    for (const row of rows) if (!row.poseUnavailable && eligible(row)) pool.push({ id, file: row.file })
    assert(pool.length <= 2000, 'Reference set too large')
  }
  assert(pool.length >= 16, 'Too few eligible references')
  const picks = sampleEvenly(pool, limit)
  if (!ids) return replayReferenceDepth(src, target, picks.map(p => p.file))

  // Rasterize each source independently. The temporary feature index is
  // unordered in time. Keep the originating session and file for each sample.
  await mkdir(target, { mode: 0o700 })
  const records = []
  for (const id of ids) {
    const files = picks.filter(p => p.id === id).map(p => p.file)
    if (!files.length) continue
    const cache = target + '-stage-' + id
    await replayReferenceDepth(join(src, String(id), 'measured'), cache, files)
    for (const row of await lines(join(cache, 'keyframes.jsonl'))) {
      const index = records.length
      const stem = 'kf-' + String(index).padStart(5, '0')
      const file = stem + '.jpg', depth = { ...row.depth, file: stem + '.depth' }
      await copyFile(join(cache, row.file), join(target, file))
      await copyFile(join(cache, row.depth.file), join(target, depth.file))
      records.push({ ...row, sourceSession: id, sourceFile: row.file, index, file, depth })
    }
  }
  assert.equal(records.length, picks.length)
  await writeFile(join(target, 'keyframes.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n',
    { mode: 0o600, flag: 'wx' })
}
