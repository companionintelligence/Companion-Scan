/**
 * The walks deleted together with their scans (`DELETE /sessions/:id?withScans=1`), so that a scan of one that reaches the
 * server after the deletion is not stored, and photos of one that waited on a phone do not open it again (`POST /sessions`
 * takes the name of a walk that began offline).
 *
 * A phone keeps a scan until the server holds it (src/capture/scan-outbox.ts), for days when it has to, and a large one takes
 * minutes to arrive. The deletion can only list the scans that are stored by then. So each side writes what it knows and then
 * reads the other's: the deletion marks the walk and then looks for uploads still being received, and an upload is counted as
 * being received and then, once its body has named its walk, looks for the mark. Whichever is first, the scan is not stored, or
 * the deletion answers 202 until it is gone.
 *
 * The marks are kept in the scans folder (`.withdrawn-sessions`), for a scan that waits on a phone while the server starts
 * again. A mark is a digest of the account and the walk's id. It says nothing about either, and an account can only have
 * what it sends itself refused.
 */
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { errorKind, isNotFound } from './fs_util.ts'
import { isServerSessionId } from './session_id.ts'

/**
 * Marks kept, the newest: forty phones that each delete every walk they remember (KEYFRAME_LEDGER_LIMIT, 500). Adopted, not
 * measured (ADR 0005 rule 5).
 */
export const WITHDRAWN_SESSIONS_MAX = 20_000

const MARK_RE = /^[0-9a-f]{64}$/

/** One upload being received. */
export interface ArrivingUpload {
  /** What its metadata says of its walk, once that has been read. */
  names(walk: unknown): void
  /** Whether `account` (null with sign-in off) deleted the walk the upload names, with its scans. */
  withdrawn(account: string | null): boolean
}

/**
 * The walk an upload's Idempotency-Key says it is a scan of: `<session id>:<upload>`, as the web app and companion-unity both
 * write it. Null for `no-session`, and undefined without a key that says.
 */
function walkOfKey(key: string | undefined): string | null | undefined {
  const named = key?.split(':', 1)[0]
  if (named === 'no-session') return null
  return isServerSessionId(named) ? named : undefined
}

export class WithdrawnSessions {
  /** Oldest first. */
  private readonly marks = new Set<string>()
  /** Those that could not be written down, so that asking again tries again. */
  private readonly unwritten = new Set<string>()
  /** What is known of the walk of each upload being received: undefined until something is. */
  private readonly arriving = new Set<{ walks: string[] | undefined }>()
  private path: string | null = null
  private writes: Promise<void> = Promise.resolve()
  private readonly max: number

  constructor({ max = WITHDRAWN_SESSIONS_MAX }: { max?: number } = {}) {
    this.max = max
  }

  /** Reads the marks an earlier run of the server kept, and keeps new ones beside them. */
  async resume(scansDir: string): Promise<void> {
    const path = this.path = `${scansDir}/.withdrawn-sessions`
    try {
      const lines = (await fs.readFile(path, 'utf8')).split('\n').filter((line) => line !== '')
      for (const line of lines) if (MARK_RE.test(line)) this.add(line)
      if (lines.length <= this.max) return
      const next = `${path}.${randomUUID()}`
      try {
        await fs.writeFile(next, [...this.marks].map((mark) => `\n${mark}`).join(''), { flag: 'wx', mode: 0o600 })
        await fs.rename(next, path)
      } finally {
        await fs.rm(next, { force: true })
      }
    } catch (error) {
      if (!isNotFound(error)) console.warn(`[scan] could not read which walks were deleted with their scans (${errorKind(error)})`)
    }
  }

  /**
   * Marks `walk` as deleted with its scans by `account`, from this call on. `keep` writes the mark down once the deletion has
   * been done. `undo` takes it back when nothing was deleted.
   */
  mark(account: string | null, walk: string): { keep(): Promise<void>; undo(): void } {
    const mark = this.markOf(account, walk)
    const known = this.marks.has(mark)
    if (!isServerSessionId(walk) || (known && !this.unwritten.has(mark))) return { keep: () => this.writes, undo: () => {} }
    this.add(mark)
    return {
      keep: () => {
        const path = this.path
        if (path === null) return Promise.resolve()
        // Begun on a line of its own, so that a write a crash cut short spoils no later mark.
        return this.writes = this.writes.then(async () => {
          await fs.appendFile(path, `\n${mark}`, { mode: 0o600 })
          this.unwritten.delete(mark)
        }).catch((error: unknown) => {
          if (this.marks.has(mark)) this.unwritten.add(mark)
          console.warn(`[scan] a deleted walk is remembered only until the server stops (${errorKind(error)})`)
        })
      },
      undo: () => { if (!known) this.marks.delete(mark) },
    }
  }

  /** Whether `account` (null with sign-in off) deleted `walk` with its scans. */
  has(account: string | null, walk: string): boolean {
    return this.marks.has(this.markOf(account, walk))
  }

  /** Whether an upload being received is a scan of `walk`, or may be: one that has not said yet. */
  isArriving(walk: string): boolean {
    return [...this.arriving].some(({ walks }) => walks === undefined || walks.includes(walk))
  }

  /** Takes one upload, named by its Idempotency-Key, and counts it as being received until `take` is done. */
  async whileArriving<T>(key: string | undefined, take: (upload: ArrivingUpload) => Promise<T>): Promise<T> {
    const named = walkOfKey(key)
    const upload = { walks: named === undefined ? undefined : named === null ? [] : [named] }
    this.arriving.add(upload)
    try {
      return await take({
        names: (walk) => { upload.walks = [...(upload.walks ?? []), ...(typeof walk === 'string' ? [walk] : [])] },
        withdrawn: (account) => (upload.walks ?? []).some((walk) => this.has(account, walk)),
      })
    } finally {
      this.arriving.delete(upload)
    }
  }

  private markOf(account: string | null, walk: string): string {
    return createHash('sha256').update(JSON.stringify([account, walk])).digest('hex')
  }

  private add(mark: string): void {
    this.marks.add(mark)
    for (const oldest of this.marks) {
      if (this.marks.size <= this.max) break
      this.marks.delete(oldest)
      this.unwritten.delete(oldest)
    }
  }
}
