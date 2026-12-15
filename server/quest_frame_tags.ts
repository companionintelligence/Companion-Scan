/** Quest NanoDet observations are in JPEG coordinates. They have no depth or world-space identity. */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { questCamera } from './quest_room.ts'
import { queueKeyframeWrite } from './wp-a-keyframes.ts'
import { addFrame, ordered, savedFrameTags, type QuestFrameTags } from '../src/shared/quest-frame-tags.ts'
export { frameDetections, savedFrameTags, type QuestFrameTags } from '../src/shared/quest-frame-tags.ts'

const MAX_LOG_BYTES = 16 * 1024 * 1024
const MAX_LINE_BYTES = 32 * 1024

/** Count and extract in one pass, after pending writes. A damaged line never shifts later frame indices.
 * On unreadable or oversized input return null so the caller can use the actual JPEG count and keep any prior summary. */
export function questFrameSnapshot(dir: string, limit: number, checkRoom = false) {
  return queueKeyframeWrite(dir, async () => {
    const frames = new Map<number, QuestFrameTags>()
    const cameras: Array<ReturnType<typeof questCamera>> = []
    let keyframeCount = 0
    try {
      const file = await open(`${dir}/keyframes.jsonl`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > MAX_LOG_BYTES) return null
        // Read no more than the checked size, even if a backfill appends concurrently.
        const bytes = Buffer.alloc(stat.size)
        for (let pos = 0; pos < bytes.length;) {
          const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
          if (!bytesRead) return null
          pos += bytesRead
        }
        for (let start = 0, lines = 0; start < bytes.length;) {
          if (++lines > 2 * limit) return null // Also bound work on logs of empty lines.
          const sep = bytes.indexOf(10, start)
          const end = sep < 0 ? bytes.length : sep
          const line = bytes.subarray(start, end)
          start = end + 1
          if (!line.length) continue
          if (++keyframeCount > limit) return null
          // Every line must prove alignment, including a damaged line or a frame without tags.
          if (checkRoom) cameras.push(null)
          if (line.length > MAX_LINE_BYTES || (!checkRoom && !line.includes('"frameTags"'))) continue
          try {
            const meta = JSON.parse(line.toString('utf8'))
            const index = meta?.index
            if (!Number.isInteger(index) || meta.file !== `kf-${String(index).padStart(5, '0')}.jpg`) continue
            if (checkRoom && index >= 0 && index < limit) cameras[cameras.length - 1] = questCamera(meta)
            addFrame(frames, index, meta.frameTags, limit)
          } catch { /* Ignore one malformed line, including any untrusted text in the parse error. */ }
        }
        return { keyframeCount, frameTags: ordered(frames), ...(checkRoom ? { cameras } : {}) }
      } finally {
        await file.close()
      }
    } catch { return null }
  })
}

/** Tags visible through GET /sessions/:id. Older sessions may only have per-frame metadata. */
export async function sessionFrameTags(dir: string, record: Record<string, unknown>, limit: number): Promise<QuestFrameTags[]> {
  if (record['frameTags'] === undefined && record['source'] === 'quest-passthrough') {
    return (await questFrameSnapshot(dir, limit))?.frameTags ?? []
  }
  return savedFrameTags(record['frameTags'], limit)
}
