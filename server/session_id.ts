/**
 * Server-side capture-session path resolution.
 *
 * The id *vocabulary* lives in `src/shared/session-id.ts` so both runtimes
 * share one regex (ADR 0002 — that file must stay Node-API-free). This module
 * is the half that touches the filesystem, and it exists separately from
 * `main.ts` for the same reason `world_prune.ts`, `scan_index.ts` and
 * `world_lock.ts` do: `main.ts` cannot be imported by a test without running
 * its unconditional top-level side effects (hostname resolution, VLM engine
 * load, `serve(...)`).
 *
 * Two resolvers, deliberately:
 *
 * - {@link sessionDirPath} is a *shape* test. Cheap and synchronous — the right
 *   one for a route that immediately stats or reads the directory anyway, where
 *   a second existence check would just duplicate the first.
 * - {@link resolveSessionDir} additionally proves the directory *exists*. The
 *   right one wherever a missing directory would otherwise be indistinguishable
 *   from an empty one — which is the bug this ticket exists to remove: a
 *   well-formed id that was never created read as "this session has no
 *   keyframes" all the way through preflight.
 *
 * See docs/factory/07-scan-identity/0002-one-session-identity.md.
 */
import { isServerSessionId, SESSION_ID_RE } from '../src/shared/session-id.ts'
import * as fs from 'node:fs/promises'
import { errorKind, isNotFound } from './fs_util.ts'

export { isServerSessionId, newServerSessionId, SESSION_ID_RE } from '../src/shared/session-id.ts'

/**
 * The directory `id` would name under `sessionsDir`, or `null` when `id` is not
 * a well-formed server session id. Says nothing about whether it exists.
 */
export function sessionDirPath(sessionsDir: string, id: string | null | undefined): string | null {
  if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) return null
  return `${sessionsDir}/${id}`
}

/**
 * The directory `id` names, only when it is well-formed **and** present on
 * disk. `null` otherwise — the two failures are not distinguished here because
 * every caller treats them the same way; callers that need to *report* which
 * one it was pair this with {@link sessionDirPath}.
 */
export async function resolveSessionDir(
  sessionsDir: string,
  id: string | null | undefined,
): Promise<string | null> {
  const dir = sessionDirPath(sessionsDir, id)
  if (!dir) return null
  try {
    const stat = await fs.stat(dir)
    return stat.isDirectory() ? dir : null
  } catch {
    return null
  }
}

/** Left in a sessions folder the server had to make, until a session is in it. */
const NEW_SESSIONS_DIR_MARK = '.no-session-yet'

/** What one run of the server knows of its sessions folder, to say whether a session it does not find is gone. */
export interface SessionsDir {
  /** Notes a session this run has made in the folder. */
  made(sessionId: string): Promise<void>
  /** Null when the session `id` is gone, so "Session not found" may be said of it; otherwise why it may not, for the log. */
  whyNotGone(id: string): Promise<string | null>
}

/**
 * Makes the sessions folder when it is not there, and says which sessions are gone. The Scan app takes "Session not
 * found" as final: it deletes the camera frames it holds for the session. So a session is gone only when its folder is
 * not there, in a sessions folder that can tell:
 *
 * - a folder that cannot be looked at, or is there with a record that cannot be read, is not gone;
 * - nor is any session while the sessions folder itself is not there;
 * - a session this run made is gone when the folder it was made in is the one there now, without it;
 * - any other is not gone in a folder the run did not start with (its disk taken away while the server runs and the
 *   folder made again beneath, or a disk that arrived after the start), nor in one the server had to make or could not
 *   look into at start: a server started from another folder (SCANS_DIR unset is ./scans), or with its disk away, makes
 *   an empty one. A mark in the folder keeps this over restarts until a session is made or found there. So a disk that
 *   arrives, or permissions put right, after the start take a restart before such a session is said to be gone.
 */
export async function openSessionsDir(sessionsDir: string): Promise<SessionsDir> {
  const mark = `${sessionsDir}/${NEW_SESSIONS_DIR_MARK}`
  // Looked at before it is made: whether this start is the one that makes it.
  const missing = await fs.stat(sessionsDir).then(() => false, isNotFound)
  // As the other data folders at boot: one that cannot be made shows on the first request that needs it.
  await fs.mkdir(sessionsDir, { recursive: true }).catch(() => undefined)
  if (missing) await fs.writeFile(mark, '').catch(() => undefined)
  const atStart = await fs.stat(sessionsDir).catch(() => null)
  // A mark that cannot be looked for is taken to be there: the folder could not be looked into.
  let isNew = missing || await fs.lstat(mark).then(() => true, (error) => !isNotFound(error))
  // A session made or copied in since an earlier start: it holds data now.
  if (isNew && (await fs.readdir(sessionsDir).catch(() => [])).some((name) => isServerSessionId(name))) {
    await fs.rm(mark, { force: true }).catch(() => undefined)
    isNew = false
  }
  /** The sessions this run has made, each with the sessions folder it was made in. */
  const madeNow = new Map<string, typeof atStart>()
  return {
    async made(sessionId) {
      madeNow.set(sessionId, await fs.stat(sessionsDir).catch(() => null))
      // The next start believes the folder, also when this session has been deleted before it.
      if (isNew) await fs.rm(mark, { force: true }).catch(() => undefined)
    },
    async whyNotGone(id) {
      const dir = sessionDirPath(sessionsDir, id)
      if (!dir) return null // no session has such an id
      try {
        await fs.lstat(dir) // not stat: a link to a disk that is away is still there
        return 'its folder is there'
      } catch (error) {
        if (!isNotFound(error)) return errorKind(error)
      }
      let now
      try {
        now = await fs.stat(sessionsDir)
      } catch (error) {
        return `the sessions folder: ${errorKind(error)}`
      }
      const madeIn = madeNow.get(id)
      const held = madeIn ?? atStart
      if (now.dev !== held?.dev || now.ino !== held.ino) {
        return `the sessions folder is not the one ${madeIn ? 'it was made in' : 'the server started with'}`
      }
      return isNew && !madeIn
        ? 'the sessions folder was new or unreadable when the server started: check SCANS_DIR and SESSIONS_DIR, then restart'
        : null
    },
  }
}
