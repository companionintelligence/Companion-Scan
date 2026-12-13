/**
 * session_revocations.ts — signing out ends one device's session (LOGIN-06 of the 2026-12-04 sign-in review).
 *
 * A session this server signs (portal_auth.ts: the browser cookie, the shell's token, the token the device grant hands a
 * headset) is checked by its signature alone and lasts seven days. Until now nothing on the server could end one of them:
 * signing out only cleared the browser's cookie, and a device's token kept working until it expired, or until the key
 * changed and every session ended with it. Now a new session carries an id of its own (`sid`), and
 * POST /authenticate/logout puts that id on this list until the session would have expired anyway. Every reader of a
 * session asks the list (portal_auth.ts verifySession), so a device that signs out is signed out on this server, and the
 * URL tokens made from its session stop with it. A Portal access token (the PORTAL SIGN-IN CONTRACT) is listed by its
 * `jti`, as `portal:<jti>`, until its own expiry, so this server stops honouring it at once rather than for up to an hour.
 *
 * The list is kept in the worlds folder (WORLDS_DIR, `.session-revocations`, mode 0600), where session_secret.ts keeps
 * the key that signs the sessions when SESSION_SECRET is unset, because a session outlasts a restart and its revocation
 * must too. main.ts reads it at boot. Without that (a test), the list lives in memory only.
 *
 * A kept list that cannot be read (its owner or mode changed under the server, or its contents are not a list) is never
 * written over, since that would lose the sign-outs it holds for good. Until it can be read, a sign-out holds in memory
 * only, until a restart, and each one says so in the log. The list is read again before each write, so the first sign-out
 * after it is made readable (or removed) writes the ones held in memory together with the ones it holds; a restart after
 * the fix brings back the ones it holds.
 *
 * Limits, said where they apply:
 *  - A session signed before this change has no id. It cannot be ended alone, and lasts its seven days: deleting
 *    `.session-secret` (or changing SESSION_SECRET) still ends every session at once.
 *  - The list holds at most MAX_REVOCATIONS entries. An entry leaves it when its session would have expired. Past the
 *    cap, the entries nearest their expiry go first; reaching it takes that many sign-outs within seven days.
 *  - A sign-out made while the kept list cannot be read is lost at a restart that comes before the list is readable again.
 */
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { errorCodeOf, readKeptFile, writeKeptFile } from './kept_file.ts'

/**
 * The list's name in the worlds folder. JSON, but not named `*.json`: every reader of that folder takes a `*.json` file
 * for a world (main.ts, place_deletion.ts, the migrations), as session_secret.ts says of its own file.
 */
export const SESSION_REVOCATIONS_FILE = '.session-revocations'

/** The most entries the list keeps. */
export const MAX_REVOCATIONS = 10_000

/** The most a kept list is read: MAX_REVOCATIONS entries are far shorter. */
const KEPT_MAX_BYTES = 4 * 1024 * 1024

/** The id of a session that has been ended, and when it would have expired, in seconds since the epoch. */
const revoked = new Map<string, number>()
/** The file the list is kept in, once main.ts has read it at boot. */
let keptFile: string | null = null
/** Why the kept list could not be read, while it still cannot be (`EACCES`, say), else null. It is not written over then. */
let unreadable: string | null = null
/** Writes go one after another, so an older list never lands after a newer one. */
let writing: Promise<void> = Promise.resolve()

/** A new session id: 128 random bits, hex. */
export function newSessionId(): string {
  return randomBytes(16).toString('hex')
}

/** Whether the session with this id has been signed out. */
export function isSessionRevoked(id: string): boolean {
  return revoked.has(id)
}

/**
 * Ends the session `id` until `exp` (seconds since the epoch), and keeps the list when there is a file to keep it in. A
 * session already past `exp` is over anyway, and is not listed.
 */
export async function revokeSession(id: string, exp: number, nowMs = Date.now()): Promise<void> {
  if (id === '' || !(exp * 1000 > nowMs)) return
  revoked.set(id, exp)
  prune(nowMs)
  await keep(nowMs)
}

/** Drops the entries whose sessions have expired, then the soonest to expire while the list is over the cap. */
function prune(nowMs: number): void {
  for (const [id, exp] of revoked) if (exp * 1000 <= nowMs) revoked.delete(id)
  if (revoked.size <= MAX_REVOCATIONS) return
  const soonestFirst = [...revoked].sort((a, b) => a[1] - b[1])
  for (const [id] of soonestFirst.slice(0, revoked.size - MAX_REVOCATIONS)) revoked.delete(id)
}

/** Adds kept entries to the list in memory. An id on both keeps the later expiry. */
function adopt(entries: ReadonlyArray<{ id: string; exp: number }>): void {
  for (const { id, exp } of entries) revoked.set(id, Math.max(exp, revoked.get(id) ?? 0))
}

function keep(nowMs: number): Promise<void> {
  const file = keptFile
  if (file === null) return Promise.resolve()
  writing = writing.then(async () => {
    if (unreadable !== null) {
      // The kept list could not be read. It may have been fixed since: read it again, and keep what it holds with the
      // sign-outs made meanwhile. While it still cannot be read it is left as it is (above).
      const kept = await readKept(file, nowMs)
      if (kept.kind === 'unreadable') {
        unreadable = kept.problem
        console.warn(`[sign-in] Did not write the signed-out sessions over ${file}: it still cannot be read (${kept.problem}), ` +
          'and writing would lose the sign-outs it holds. This sign-out holds until a restart. Make the file readable to this ' +
          'server, or remove it, and the next sign-out keeps them all.')
        return
      }
      if (kept.kind === 'list') adopt(kept.live)
      unreadable = null
      prune(nowMs)
    }
    // Written whole, then put in place, and the folder synced (kept_file.ts): a start never reads half a list, and a
    // sign-out the server has answered is still listed after a power cut.
    await writeKeptFile(file, `${JSON.stringify({ v: 1, revoked: [...revoked].map(([id, exp]) => ({ id, exp })) })}\n`)
  }).catch((error: unknown) => {
    // The revocation holds in memory until the next restart; say so rather than fail the sign-out.
    console.warn(`[sign-in] Could not keep the signed-out sessions in ${file} (${errorCodeOf(error)}); they stay signed out until a restart.`)
  })
  return writing
}

/** What reading the kept list found: no list yet, the live entries of one, or why it cannot be read. */
type KeptList = { kind: 'missing' } | { kind: 'list'; live: Array<{ id: string; exp: number }> } | { kind: 'unreadable'; problem: string }

/** Reads the kept list: not through a link, a file only, and no longer than KEPT_MAX_BYTES (kept_file.ts). */
async function readKept(file: string, nowMs: number): Promise<KeptList> {
  const read = await readKeptFile(file, KEPT_MAX_BYTES)
  if (read.kind !== 'text') return read
  const live = parseRevocations(read.text, nowMs)
  return live === null ? { kind: 'unreadable', problem: 'not a list of signed-out sessions' } : { kind: 'list', live }
}

/** The entries a kept list holds that are still live, or null when the text is not a list this module wrote. */
export function parseRevocations(text: string, nowMs = Date.now()): Array<{ id: string; exp: number }> | null {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  const entries = (doc as { revoked?: unknown } | null)?.revoked
  if (!Array.isArray(entries)) return null
  const live: Array<{ id: string; exp: number }> = []
  for (const entry of entries) {
    const { id, exp } = (entry ?? {}) as { id?: unknown; exp?: unknown }
    if (typeof id === 'string' && id !== '' && typeof exp === 'number' && exp * 1000 > nowMs) live.push({ id, exp })
  }
  return live
}

/**
 * Reads the list kept in `worldsDir` and keeps every later sign-out there. Called once at boot by main.ts. Returns one
 * line for the boot log, or null when there was nothing to say. A list that cannot be read is a warning, not a stop:
 * the sessions it named would work again, so the line says so, and that the file is left as it is (above).
 */
export async function keepSessionRevocationsIn(worldsDir: string, nowMs = Date.now()): Promise<{ note: string | null; warn: boolean }> {
  const file = join(worldsDir, SESSION_REVOCATIONS_FILE)
  keptFile = file
  const kept = await readKept(file, nowMs)
  if (kept.kind === 'missing') return { note: null, warn: false }
  if (kept.kind === 'unreadable') {
    unreadable = kept.problem
    return {
      note: `Could not read the signed-out sessions in ${file} (${kept.problem}): a device signed out before this start can ` +
        'use its session again until it expires. The file is left as it is, so the sign-outs it holds are not lost, and later ' +
        'sign-outs hold until a restart: make it readable to this server, or remove it, and the next sign-out keeps them all.',
      warn: true,
    }
  }
  adopt(kept.live)
  prune(nowMs)
  return { note: kept.live.length > 0 ? `${kept.live.length} signed-out session(s) stay signed out (${file}).` : null, warn: false }
}

/** Tests only: an empty list, kept nowhere. */
export function forgetSessionRevocations(): void {
  revoked.clear()
  keptFile = null
  unreadable = null
  writing = Promise.resolve()
}
