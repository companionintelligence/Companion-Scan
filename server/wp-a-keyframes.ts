/**
 * The byte budget for one capture session's keyframes (POST /sessions/:id/keyframes).
 *
 * The per-frame cap and the frame-count cap do not bound a session's disk use together: a session
 * can take its full frame count at the per-frame cap. The budget is the sum of the frame files
 * already in the session directory, read before each write, so the route can refuse the write that
 * would take the session past it.
 *
 * A repeated index overwrites its frame file, because a retry depends on that. It is not counted
 * twice: the bytes of the file it replaces do not count against the budget.
 *
 * Writes are queued per session (`writeKeyframe`). Without the queue, two overlapping POSTs for one
 * session could both read the budget before either wrote, and both append a line for one index.
 *
 * A keyframe may come with a depth map, in one of two formats. The phone's grid (`depth` and `depthMeta`,
 * server/keyframe_depth.ts) is kept beside it as `kf-NNNNN.depth`. A PNG a device measured with its own depth camera
 * (`depth` and `meta.depth`, server/keyframe_sensor_depth.ts) is kept as `kf-NNNNN.sensor-depth.png`. Either counts
 * against the same budget. The colour frame comes first: a depth part that is bad, or that does not fit, is dropped
 * with its reason on the frame's line (`depthDropped`), and the frame is written. The depth file lives in the session
 * folder, so every removal of the session removes it.
 */
import { withWorldLock } from './world/world_lock.ts'
import * as fs from 'node:fs/promises'
import { isNotFound } from './fs_util.ts'
import {
  KEYFRAME_DEPTH_FILE_RE,
  checkKeyframeDepth,
  depthFileName,
  type DepthUpload,
} from './keyframe_depth.ts'
import { SENSOR_DEPTH_FILE_RE, checkSensorDepth, sensorDepthFileName } from './keyframe_sensor_depth.ts'

/** A session may hold this many bytes of keyframes when KEYFRAME_SESSION_MAX_BYTES is unset: 2 GiB. */
export const KEYFRAME_SESSION_DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024

/**
 * The name of a keyframe file the server writes into a session: `kf-NNNNN.jpg` (POST /sessions/:id/keyframes). The
 * thing-interactive-asset job (server/physag3d/physag3d.ts) accepts no other name. The keyframe routes also serve the
 * measured depth map beside a frame, `kf-NNNNN.sensor-depth.png` (SENSOR_DEPTH_FILE_RE).
 */
export const KEYFRAME_FILE_RE = /^kf-\d{5}\.jpg$/

/** Size in bytes of each keyframe file in `dir` whose name matches `fileName`, keyed by name. A missing directory is empty. */
export async function keyframeSizesIn(dir: string, fileName: RegExp): Promise<Map<string, number>> {
  const names: string[] = []
  try {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && fileName.test(entry.name)) names.push(entry.name)
    }
  } catch (err) {
    if (isNotFound(err)) return new Map()
    throw err
  }
  const sizes = new Map<string, number>()
  await Promise.all(names.map(async (name) => {
    try {
      sizes.set(name, (await fs.stat(`${dir}/${name}`)).size)
    } catch {
      // Removed between the listing and the stat: it no longer counts.
    }
  }))
  return sizes
}

/**
 * Whether writing `incomingBytes` under `name` would take the session past `maxBytes`. The file
 * already under `name`, if there is one, is replaced by the write, so its bytes do not count.
 */
export function overKeyframeBudget(
  sizes: ReadonlyMap<string, number>,
  name: string,
  incomingBytes: number,
  maxBytes: number,
): boolean {
  let total = 0
  for (const [file, bytes] of sizes) {
    if (file !== name) total += bytes
  }
  return total + incomingBytes > maxBytes
}

/**
 * Whether keyframes.jsonl already holds a meta record for `name`. A missing file holds none.
 *
 * Finalize counts the lines of this file, so a repeated index must not add a second one. A
 * record with the same name counts as the one line for that frame.
 */
export async function keyframeRecorded(jsonlPath: string, name: string): Promise<boolean> {
  let text: string
  try {
    text = await fs.readFile(jsonlPath, 'utf8')
  } catch (err) {
    if (isNotFound(err)) return false
    throw err
  }
  return text.split('\n').some((line) => {
    if (line.trim() === '') return false
    try {
      return (JSON.parse(line) as { file?: unknown } | null)?.file === name
    } catch {
      return false
    }
  })
}

/**
 * One upload's depth fields: the phone's (`depth` and `depthMeta`, as `FormData.get` answers them) or a measured depth
 * map's (`depth` and `descriptor`, the frame's `meta.depth`).
 */
export interface KeyframeDepthUpload extends DepthUpload {
  descriptor?: unknown
}

/** What happened to a frame's depth: the file kept beside it, or why it was dropped. */
export type KeyframeDepthOutcome = { depth: string } | { depthDropped: string }

/** A checked depth part: the file to keep and the record for the frame's line, or why it is dropped. */
type CheckedUpload =
  | { ok: true; name: string; bytes: Uint8Array; record: object }
  | { ok: false; reason: string }

/**
 * The depth one upload brought, checked by the format it names: `depthMeta` names the phone's grid, and `meta.depth`
 * without it a measured PNG. Null when it brought none. Never writes.
 */
async function checkUploadedDepth(frameName: string, upload: KeyframeDepthUpload | undefined): Promise<CheckedUpload | null> {
  if (upload && (upload.meta ?? null) === null && upload.descriptor !== undefined) {
    const part = upload.part ?? null
    if (part === null) return { ok: false, reason: 'meta.depth came without a depth file' }
    if (!(part instanceof Blob)) return { ok: false, reason: 'depth must be a file' }
    const bytes = new Uint8Array(await part.arrayBuffer())
    const checked = checkSensorDepth(upload.descriptor, bytes)
    return checked.ok
      ? { ok: true, name: sensorDepthFileName(frameName), bytes, record: checked.record }
      : { ok: false, reason: checked.problem }
  }
  const checked = await checkKeyframeDepth(upload)
  if (!checked?.ok) return checked
  return { ok: true, name: depthFileName(frameName), bytes: checked.bytes, record: checked.meta }
}

/** One frame to write into a session: its file name, its bytes and the meta record the client sent. */
export interface KeyframeWrite {
  /** The frame's file name, `kf-NNNNN.jpg`. */
  name: string
  bytes: Uint8Array
  meta: Record<string, unknown>
  /** The session's byte budget. */
  maxBytes: number
  /** Matches the file names in the session that are keyframe files. */
  fileName: RegExp
  /** The upload's depth fields. Absent, or all empty, for a frame with no depth. */
  depth?: KeyframeDepthUpload
  /** Told, once the frame is written, what happened to the depth of an upload that brought any. */
  onDepth?: (outcome: KeyframeDepthOutcome) => void
}

/**
 * Puts `fields` in place of the depth fields of the line recorded for `name`, for a repeated index whose depth is not
 * what the first one's was. The number of lines does not change, and the file is replaced whole.
 */
async function rewriteDepthRecord(jsonlPath: string, name: string, fields: Record<string, unknown>): Promise<void> {
  const text = await fs.readFile(jsonlPath, 'utf8')
  let changed = false
  const lines = text.split('\n').map((line) => {
    let record: Record<string, unknown>
    try {
      record = JSON.parse(line) as Record<string, unknown>
      if (record['file'] !== name) return line
    } catch {
      return line
    }
    // Only the two depth fields can change.
    if (JSON.stringify([record['depth'], record['depthDropped']]) === JSON.stringify([fields['depth'], fields['depthDropped']])) return line
    const { depth: _depth, depthDropped: _dropped, ...rest } = record
    changed = true
    return JSON.stringify({ ...rest, ...fields })
  })
  if (!changed) return
  const temporary = `${jsonlPath}.tmp`
  await fs.writeFile(temporary, lines.join('\n'))
  await fs.rename(temporary, jsonlPath)
}

/**
 * Runs `critical` after every keyframe write queued before it for `sessionDir` has settled. Other
 * sessions do not wait on it, and a section that throws does not hold up the ones behind it.
 *
 * This is `withWorldLock` (server/world/world_lock.ts), the server's per-key promise queue, the same
 * chain `mutateProjects` keeps for the Places registry, keyed here per session. The key is prefixed so
 * that it cannot meet a world slug.
 */
export function queueKeyframeWrite<T>(sessionDir: string, critical: () => Promise<T>): Promise<T> {
  return withWorldLock(`keyframes:${sessionDir}`, critical)
}

/**
 * Writes one keyframe into a session and records its line in keyframes.jsonl. Resolves
 * `'over-budget'`, and writes nothing, when the write would take the session past its budget.
 * The check and the write run inside `queueKeyframeWrite`, so each one sees every write before it
 * for the same session.
 */
export function writeKeyframe(sessionDir: string, frame: KeyframeWrite): Promise<'written' | 'over-budget'> {
  return queueKeyframeWrite(sessionDir, async () => {
    // Both names this frame's depth can have. A retry may bring the other format.
    const depthNames = [depthFileName(frame.name), sensorDepthFileName(frame.name)]
    const counted = new RegExp([frame.fileName, KEYFRAME_DEPTH_FILE_RE, SENSOR_DEPTH_FILE_RE].map((re) => re.source).join('|'))
    const sizes = await keyframeSizesIn(sessionDir, counted)
    // This write replaces or removes the depth file of its own index, so those bytes do not count.
    const earlierDepth = depthNames.filter((name) => sizes.delete(name))
    if (overKeyframeBudget(sizes, frame.name, frame.bytes.byteLength, frame.maxBytes)) return 'over-budget'

    let depth = await checkUploadedDepth(frame.name, frame.depth)
    if (depth?.ok && overKeyframeBudget(sizes, frame.name, frame.bytes.byteLength + depth.bytes.byteLength, frame.maxBytes)) {
      depth = { ok: false, reason: 'over-session-budget' }
    }

    await fs.writeFile(`${sessionDir}/${frame.name}`, frame.bytes)
    if (depth?.ok) {
      try {
        await fs.writeFile(`${sessionDir}/${depth.name}`, depth.bytes)
      } catch (err) {
        console.warn('[session keyframe] a depth map could not be written:', err)
        depth = { ok: false, reason: 'write-failed' }
      }
    }
    // A depth file left from an earlier write of this index, or half written by this one, is not this frame's.
    if (depth !== null || earlierDepth.length > 0) {
      const kept = depth?.ok ? depth.name : null
      for (const name of depthNames) if (name !== kept) await fs.rm(`${sessionDir}/${name}`, { force: true })
    }
    if (depth && !depth.ok) console.warn(`[session keyframe] depth not kept: ${depth.reason}`)

    // The two depth fields of a line are the server's: a client's `meta` cannot name a file.
    const { depth: _depth, depthDropped: _dropped, ...meta } = frame.meta
    const depthFields: Record<string, unknown> = depth === null
      ? {}
      : depth.ok
        ? { depth: { ...depth.record, file: depth.name, bytes: depth.bytes.byteLength } }
        : { depthDropped: depth.reason }

    // A repeated index (a retry) overwrites its frame. It adds no second line when the first one is
    // recorded, because finalize counts the lines of keyframes.jsonl.
    const jsonl = `${sessionDir}/keyframes.jsonl`
    const repeated = sizes.has(frame.name)
    if (!repeated || !(await keyframeRecorded(jsonl, frame.name))) {
      await fs.appendFile(jsonl, JSON.stringify({ ...meta, ...depthFields, file: frame.name, bytes: frame.bytes.byteLength, receivedAt: Date.now() }) + '\n')
    } else if (depth !== null || earlierDepth.length > 0) {
      await rewriteDepthRecord(jsonl, frame.name, depthFields)
    }
    if (depth) frame.onDepth?.(depth.ok ? { depth: depth.name } : { depthDropped: depth.reason })
    return 'written'
  })
}

/**
 * The number of lines in keyframes.jsonl, read through the session's queue (`queueKeyframeWrite`), so
 * the read runs after every keyframe write queued before it has settled. A write already queued before
 * the count is counted whole; one queued after it is left out. A missing or unreadable file counts 0.
 */
export function countKeyframeLines(sessionDir: string): Promise<number> {
  return queueKeyframeWrite(sessionDir, async () => {
    try {
      const jsonl = await fs.readFile(sessionDir + '/keyframes.jsonl', 'utf8')
      return jsonl.split('\n').filter(Boolean).length
    } catch {
      return 0
    }
  })
}

/**
 * The indices of the frames a session holds, ascending: its `kf-NNNNN.jpg` files (KEYFRAME_FILE_RE), listed through the
 * session's queue (`queueKeyframeWrite`), so a write queued before the listing is listed once it is whole. A keyframe
 * whose upload failed leaves a gap, so these are not always 0 to `keyframeCount - 1`. GET /sessions/:id returns them for
 * a viewer (companion-unity's SessionViewer). A missing folder holds none.
 */
export function storedKeyframeIndices(sessionDir: string): Promise<number[]> {
  return queueKeyframeWrite(sessionDir, async () => {
    const sizes = await keyframeSizesIn(sessionDir, KEYFRAME_FILE_RE)
    return [...sizes.keys()].map((name) => Number(name.slice(3, 8))).sort((a, b) => a - b)
  })
}
