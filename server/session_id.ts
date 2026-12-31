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

export { CLIENT_SESSION_ID_RE, isServerSessionId, newServerSessionId, SESSION_ID_RE } from '../src/shared/session-id.ts'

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

/** What one run of the server knows of one of its data folders, to say whether what it does not find there is gone. */
export interface DataDir {
  /** Notes `name`, a session's id or a scan's file name, as stored in the folder by this run. */
  made(name: string): Promise<void>
  /**
   * Null when the folder can say that something it does not hold is gone; otherwise why it cannot, for the log. `name` is
   * what is asked about; left out, the question is of everything the folder should hold.
   */
  whyCannotTell(name?: string): Promise<string | null>
  /**
   * The first part of that alone: null when the folder that should hold `name` is the one there now. It does not ask whether
   * the folder was new at start.
   */
  whyNotThere(name?: string): Promise<string | null>
}

/** The same for the sessions folder, which also says it of one session. */
export interface SessionsDir extends DataDir {
  /** Null when the session `id` is gone, so "Session not found" may be said of it; otherwise why it may not, for the log. */
  whyNotGone(id: string): Promise<string | null>
}

/**
 * Makes a data folder when it is not there, and says whether it can tell that something it does not hold is gone. The
 * Scan app takes a server's word for that as final: after "Session not found" it deletes the camera frames it holds for
 * the session, and after a deletion's 200 or 404 it forgets the withdrawal. So something is gone only when it is not
 * there, in a folder that can tell:
 *
 * - nothing is gone while the data folder itself is not there;
 * - what this run stored is gone when the folder it was stored in is the one there now, without it;
 * - anything else is not gone in a folder the run did not start with (its disk taken away while the server runs and the
 *   folder made again beneath, or a disk that arrived after the start), nor in one the server had to make or could not
 *   look into at start: a server started from another folder (SCANS_DIR unset is ./scans), or with its disk away, makes
 *   an empty one. A mark in the folder keeps this over restarts until something is stored or found there. So a disk that
 *   arrives, or permissions put right, after the start take a restart before such a thing is said to be gone.
 */
async function openDataDir(
  dir: string,
  kind: { name: 'scans' | 'sessions'; mark: string; settings: string; isData: (entry: string) => boolean },
): Promise<DataDir> {
  const mark = `${dir}/${kind.mark}`
  // Looked at before it is made: whether this start is the one that makes it.
  const missing = await fs.stat(dir).then(() => false, isNotFound)
  // As the other data folders at boot: one that cannot be made shows on the first request that needs it.
  await fs.mkdir(dir, { recursive: true }).catch(() => undefined)
  if (missing) await fs.writeFile(mark, '').catch(() => undefined)
  const atStart = await fs.stat(dir).catch(() => null)
  // A mark that cannot be looked for is taken to be there: the folder could not be looked into.
  let isNew = missing || await fs.lstat(mark).then(() => true, (error) => !isNotFound(error))
  // Something stored or copied in since an earlier start: it holds data now.
  if (isNew && (await fs.readdir(dir).catch(() => [])).some(kind.isData)) {
    await fs.rm(mark, { force: true }).catch(() => undefined)
    isNew = false
  }
  /** What this run has stored, each with the folder it was stored in. */
  const madeNow = new Map<string, typeof atStart>()
  const whyNotThere = async (name?: string): Promise<string | null> => {
    let now
    try {
      now = await fs.stat(dir)
    } catch (error) {
      return `the ${kind.name} folder: ${errorKind(error)}`
    }
    const madeIn = name === undefined ? undefined : madeNow.get(name)
    const held = madeIn ?? atStart
    if (now.dev === held?.dev && now.ino === held.ino) return null
    return `the ${kind.name} folder is not the one ${madeIn ? 'it was made in' : 'the server started with'}`
  }
  return {
    whyNotThere,
    async made(name) {
      madeNow.set(name, await fs.stat(dir).catch(() => null))
      // The next start believes the folder, also when this has been deleted before it.
      if (isNew) await fs.rm(mark, { force: true }).catch(() => undefined)
    },
    async whyCannotTell(name) {
      const why = await whyNotThere(name)
      if (why !== null || !isNew || (name !== undefined && madeNow.get(name))) return why
      return `the ${kind.name} folder was new or unreadable when the server started: check ${kind.settings}, then restart`
    },
  }
}

/** `openDataDir` for the scans folder, which holds each scan's GLB, or the sidecar of a scan made from an upload. */
export function openScansDir(scansDir: string): Promise<DataDir> {
  return openDataDir(scansDir, {
    name: 'scans',
    mark: '.no-scan-yet',
    settings: 'SCANS_DIR',
    isData: (entry) => entry.endsWith('.glb') || (entry.endsWith('.json') && isServerSessionId(entry.slice(0, -'.json'.length))),
  })
}

/**
 * `openDataDir` for the sessions folder. A session is gone when its folder is not there, in a sessions folder that can
 * tell. A folder that cannot be looked at, or is there with a record that cannot be read, is not gone.
 */
export async function openSessionsDir(sessionsDir: string): Promise<SessionsDir> {
  const folder = await openDataDir(sessionsDir, {
    name: 'sessions',
    mark: '.no-session-yet',
    settings: 'SCANS_DIR and SESSIONS_DIR',
    isData: isServerSessionId,
  })
  return {
    ...folder,
    async whyNotGone(id) {
      const dir = sessionDirPath(sessionsDir, id)
      if (!dir) return null // no session has such an id
      try {
        await fs.lstat(dir) // not stat: a link to a disk that is away is still there
        return 'its folder is there'
      } catch (error) {
        if (!isNotFound(error)) return errorKind(error)
      }
      return await folder.whyCannotTell(id)
    },
  }
}
