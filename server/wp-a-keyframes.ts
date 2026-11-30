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
 */
import { withWorldLock } from './world/world_lock.ts'
import * as fs from 'node:fs/promises'
import { isNotFound } from './fs_util.ts'
import type { KeyframeDepth } from '../src/world/types.ts'

/** A session may hold this many bytes of keyframes when KEYFRAME_SESSION_MAX_BYTES is unset: 2 GiB. */
export const KEYFRAME_SESSION_DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024

/**
 * The name of a keyframe file the server writes into a session: `kf-NNNNN.jpg` (POST /sessions/:id/keyframes). The
 * thing-interactive-asset job (server/physag3d/physag3d.ts) accepts no other name. The keyframe routes also take the
 * depth map beside a frame, `kf-NNNNN.sensor-depth.png` (KEYFRAME_DEPTH_FILE_RE, server/keyframe_depth.ts).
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

/** One frame to write into a session: its file name, its bytes and the meta record the client sent. */
export interface KeyframeWrite {
  /** The frame's file name, `kf-NNNNN.jpg`. */
  name: string
  bytes: Uint8Array
  meta: Record<string, unknown>
  /** The session's byte budget. */
  maxBytes: number
  /** Matches the file names in the session that count against the budget: the frames, and their depth maps. */
  fileName: RegExp
  /**
   * The depth map that came with the frame, already checked (server/keyframe_depth.ts): its file name, its bytes and
   * the record its keyframes.jsonl line carries as `depth`.
   */
  depth?: { name: string; bytes: Uint8Array; record: Omit<KeyframeDepth, 'file' | 'bytes'> }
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
    const sizes = await keyframeSizesIn(sessionDir, frame.fileName)
    // The frame and its depth map are one write: both count, and a depth map a retry replaces counts once, like the frame.
    const depth = frame.depth
    const counted = depth ? new Map([...sizes].filter(([file]) => file !== depth.name)) : sizes
    const incoming = frame.bytes.byteLength + (depth?.bytes.byteLength ?? 0)
    if (overKeyframeBudget(counted, frame.name, incoming, frame.maxBytes)) return 'over-budget'
    // The depth map lands before the frame and its line, so a reader that finds the line finds the file it names.
    if (depth) await fs.writeFile(`${sessionDir}/${depth.name}`, depth.bytes)
    await fs.writeFile(`${sessionDir}/${frame.name}`, frame.bytes)
    // A repeated index (a retry) overwrites its frame. It adds no second line when the first one is
    // recorded, because finalize counts the lines of keyframes.jsonl.
    const repeated = sizes.has(frame.name)
    if (!repeated || !(await keyframeRecorded(`${sessionDir}/keyframes.jsonl`, frame.name))) {
      const line = {
        ...frame.meta,
        ...(depth ? { depth: { ...depth.record, file: depth.name, bytes: depth.bytes.byteLength } } : {}),
        file: frame.name,
        bytes: frame.bytes.byteLength,
        receivedAt: Date.now(),
      }
      await fs.appendFile(`${sessionDir}/keyframes.jsonl`, JSON.stringify(line) + '\n')
    }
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
