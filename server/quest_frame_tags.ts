/** Quest NanoDet observations are in JPEG coordinates. They have no depth or world-space identity. */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { isNotFound } from './fs_util.ts'
import { questCamera } from './quest_room.ts'
import { queueKeyframeWrite } from './wp-a-keyframes.ts'
import { addFrame, frameDetections, roomDetections, ordered, savedFrameTags, type QuestFrameTags } from '../src/shared/quest-frame-tags.ts'
export { frameDetections, savedFrameTags, type QuestFrameTags } from '../src/shared/quest-frame-tags.ts'

const MAX_LOG_BYTES = 16 * 1024 * 1024
const MAX_LINE_BYTES = 32 * 1024

/** The private result cache belongs to one walk. A null result records a failed image, [] a successful empty image. */
export const QUEST_RESULTS = '.quest-enrichment.json'
export interface QuestResults {
  sessionId: string
  ownerSub: string | null
  pending: boolean
  results: Record<string, QuestFrameTags['detections'] | null>
}

export async function readQuestFile(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > max) throw new Error('Invalid Quest file')
    // Read no more than the checked size, even if a backfill appends concurrently.
    const bytes = Buffer.alloc(stat.size)
    for (let pos = 0; pos < bytes.length;) {
      const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) throw new Error('Short Quest file')
      pos += bytesRead
    }
    return bytes
  } finally { await file.close() }
}

export async function questResults(dir: string): Promise<QuestResults | null> {
  try {
    const state = JSON.parse((await readQuestFile(`${dir}/${QUEST_RESULTS}`, MAX_LOG_BYTES)).toString('utf8'))
    if (state?.sessionId !== basename(dir) || typeof state.pending !== 'boolean' ||
        !(state.ownerSub === null || typeof state.ownerSub === 'string') ||
        !state.results || typeof state.results !== 'object' || Array.isArray(state.results)) throw new Error('Bad Quest cache')
    return state
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

// The generic normalizer maps the headset's dining table to table.
const roomClass = (label: string) => label === 'dining table' ? 'table' : label

/** Preserve every native observation, including its exact coordinates and order. */
function combined(native: unknown, extra: unknown) {
  const kept = frameDetections(native)
  for (const item of roomDetections(extra)) {
    if (kept.length >= 8) break
    const [x, y, r, b] = item.bbox
    const duplicate = kept.some(({ label, bbox: [x2, y2, r2, b2] }) => {
      const intersection = Math.max(0, Math.min(r, r2) - Math.max(x, x2)) * Math.max(0, Math.min(b, b2) - Math.max(y, y2))
      const union = (r - x) * (b - y) + (r2 - x2) * (b2 - y2) - intersection
      return intersection >= union * (roomClass(item.label) === roomClass(label) ? 0.45 : 0.85)
    })
    if (!duplicate) kept.push(item)
  }
  return kept
}

/** Count and extract in one pass, after pending writes. A damaged line never shifts later frame indices.
 * On unreadable or oversized input return null so the caller can use the actual JPEG count and keep any prior summary. */
export function questFrameSnapshot(dir: string, limit: number, checkRoom = false, digests?: Map<number, string>) {
  return readSnapshot(dir, limit, checkRoom, digests, false)
}

/** Admission and post-decode checks need the current identities, not an
 * aggregate of every saved detection. Still wait for writes and validate
 * every index on disk rather than retaining a stale cross-request cache. */
export async function questFrameDigests(dir: string, limit: number) {
  const digests = new Map<number, string>()
  return await readSnapshot(dir, limit, false, digests, true) ? digests : null
}

function readSnapshot(dir: string, limit: number, checkRoom: boolean, digests: Map<number, string> | undefined, digestOnly: boolean) {
  return queueKeyframeWrite(dir, async () => {
    const frames = new Map<number, QuestFrameTags>()
    const cameras: Array<ReturnType<typeof questCamera>> = []
    let keyframeCount = 0
    try {
      const bytes = await readQuestFile(`${dir}/keyframes.jsonl`, MAX_LOG_BYTES)
      let cache: QuestResults | null | undefined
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
        if (line.length > MAX_LINE_BYTES || (!checkRoom && !line.includes('"frameTags"') && !line.includes('"questSha256"'))) continue
        try {
          const meta = JSON.parse(line.toString('utf8'))
          const index = meta?.index
          if (!Number.isInteger(index) || meta.file !== `kf-${String(index).padStart(5, '0')}.jpg`) continue
          if (checkRoom && index >= 0 && index < limit) cameras[cameras.length - 1] = questCamera(meta)
          const digest = meta.questSha256
          if (index >= 0 && index < limit && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) {
            digests?.set(index, digest)
            if (digestOnly) continue
            if (cache === undefined) cache = await questResults(dir).catch(() => null)
            addFrame(frames, index, combined(meta.frameTags, cache?.results[digest]), limit)
          } else if (!digestOnly) addFrame(frames, index, frameDetections(meta.frameTags), limit)
        } catch { /* Ignore one malformed line, including any untrusted text in the parse error. */ }
      }
      return { keyframeCount, frameTags: ordered(frames), ...(checkRoom ? { cameras } : {}) }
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
