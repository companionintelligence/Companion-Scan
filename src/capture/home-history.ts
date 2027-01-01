import type { CaptureRecord } from '../scene/store.ts'
import type { HomeStitchReport } from './home-stitch.ts'

/** The same epoch number in two camera runs has no spatial relationship. */
export function homeHistory(rows: readonly CaptureRecord[]) {
  const tracks = new Map<string, { rooms: Set<number>, epoch: number, graph?: HomeStitchReport }>()
  let next = 1
  for (const row of [...rows].sort((a, b) => a.captureIndex - b.captureIndex)) {
    const c = row.checkpoint
    if (!row.arRunId || !row.blob || !c?.wholeHome || !Number.isSafeInteger(c.room) ||
      c.room < 1 || c.room > 10000 || !Number.isSafeInteger(c.epoch) || c.epoch < 0) continue
    const key = JSON.stringify([row.arRunId, c.epoch])
    if (!tracks.has(key)) tracks.set(key, { rooms: new Set(), epoch: c.epoch })
    const track = tracks.get(key)!
    track.rooms.add(c.room)
    next = Math.max(c.room + 1, next)
    if (c.graph) track.graph = c.graph
  }
  return { tracks: [...tracks.values()], next }
}
