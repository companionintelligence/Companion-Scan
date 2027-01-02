import { Zip, ZipPassThrough, strToU8 } from 'fflate'
import type { CaptureRecord } from '../scene/store.ts'
import { isUsablePose } from '../ar/scene-geometry.ts'
import { asScaleMode } from '../world/scale-mode.ts'
import { usableLens } from './view-arc.ts'

// Leave room for the ZIP directory and pose JSON below the phone share limit.
// Each archive is complete on its own, and no JPEG is split across files.
export function roomBatches(rows: CaptureRecord[], bytes: number) {
  const batches: CaptureRecord[][] = []
  let size = 0
  for (const row of [...rows].sort((a, b) => a.captureIndex - b.captureIndex)) {
    const n = row.blob?.size
    if (!n || n > bytes) throw Error('Photo unavailable')
    if (!batches.length || size + n > bytes) {
      batches.push([])
      size = 0
    }
    batches.at(-1)!.push(row)
    size += n
  }
  return batches
}

/** Export the existing images only after a deliberate tap. No server,
 * identifiers, place names, labels, coordinates from GPS or absolute dates.
 * Every directory is a separate ordered input for video-room.py --frames. */
export async function roomArchive(
  rows: CaptureRecord[],
  current: () => boolean,
  runs = new Map<string, number>(),
): Promise<Blob> {
  const pieces: BlobPart[] = []
  const groups = new Map<string, unknown[]>()
  let failed = false,
    done = false
  const zip = new Zip((error, chunk, final) => {
    if (error) failed = true
    if (chunk) pieces.push(chunk as Uint8Array<ArrayBuffer>)
    if (final) done = true
  })
  const add = (path: string, bytes: Uint8Array) => {
    if (!current() || failed) throw Error('Walk unavailable')
    const file = new ZipPassThrough(path)
    // Stable across retries. Keep the device clock out of the archive header.
    file.mtime = new Date(2000, 0, 1)
    zip.add(file)
    file.push(bytes, true)
  }
  let total = 0
  try {
    for (const row of [...rows].sort((a, b) => a.captureIndex - b.captureIndex)) {
      const { checkpoint: c, pose, blob, arRunId, captureIndex: index } = row
      if (
        !c ||
        !blob ||
        !arRunId ||
        !isUsablePose(pose) ||
        !Number.isFinite(row.timestamp) ||
        ![index, c.room, c.epoch].every((v) => Number.isSafeInteger(v) && v >= 0) ||
        c.room < 1
      )
        throw Error('Invalid frame')
      total += blob.size
      if (total > 64 * 1024 * 1024 || !current()) throw Error('Cannot export this walk')
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (
        row.blob !== blob ||
        bytes[0] !== 255 ||
        bytes[1] !== 216 ||
        bytes[2] !== 255 ||
        bytes.at(-2) !== 255 ||
        bytes.at(-1) !== 217
      )
        throw Error('Incomplete photo')
      if (!runs.has(arRunId)) runs.set(arRunId, runs.size + 1)
      const dir = 'walk-' + runs.get(arRunId) + '/room-' + c.room + '-epoch-' + c.epoch
      const views = groups.get(dir) ?? []
      const name = 'frame-' + String(index).padStart(6, '0') + '.jpg'
      const part = dir + '/part-' + (1 + Math.floor(views.length / 480))
      add(part + '/' + name, bytes)
      const lens = c.lens && usableLens(c.lens) ? c.lens : undefined
      const p = pose.position,
        q = pose.rotation
      views.push({
        file: part.slice(dir.length + 1) + '/' + name,
        timestamp: row.timestamp,
        scaleMode: asScaleMode(c.scaleMode),
        position: [p.x, p.y, p.z],
        rotation: [q.x, q.y, q.z, q.w],
        lens: lens && {
          width: lens.width,
          height: lens.height,
          fx: lens.fx,
          fy: lens.fy,
          cx: lens.cx,
          cy: lens.cy,
          fovYDeg: lens.fovYDeg,
        },
      })
      groups.set(dir, views)
    }
    if (!groups.size) throw Error('No retained photographs')
    for (const [dir, frames] of groups)
      add(dir + '/poses.json', strToU8(JSON.stringify({ version: 1, frames })))
    zip.end()
    if (failed || !done || !current()) throw Error('Export interrupted')
    return new Blob(pieces, { type: 'application/zip' })
  } finally {
    zip.terminate()
  }
}
