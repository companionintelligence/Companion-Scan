/** Hold a queued model for the server and account that captured it. Only the
 * origin, stable subject and an optional random local login scope may be
 * serialized. Credentials never enter a queue. */
import { hubLoginScope } from './place-access.ts'
import { OPEN_SERVER_KEY } from './storage-keys.ts'
import {
  apiBase,
  apiCredentials,
  apiUrl,
  appHasNoServer,
  staticScanSite,
  isNativeShell,
  SCAN_SERVER_CHANGE_EVENT,
  shellSessionReady,
  captureSession,
} from './api-base.ts'

export interface ScanDestination {
  server: string
  /** null requires an explicit answer that sign-in is disabled. */
  subject: string | null
  /** Device-local only. Never a server identity or an HTTP header. */
  hubScope?: string
}

export function sameDestination(a: ScanDestination, b: ScanDestination): boolean {
  return a.server === b.server && a.subject === b.subject && a.hubScope === b.hubScope
}

/** A server-side precondition for a browser cookie changing in another tab.
 * Do not send a local Hub scope. A literal subject "none" is not a guest. */
export function placeOwnerHeaders(owner: ScanDestination | null): Record<string, string> {
  if (!owner) return {}
  const { subject } = owner
  return { 'X-Scan-Owner': subject === null ? 'none' : subject === 'none' ? '%6Eone' : encodeURIComponent(subject) }
}

// Scan behind a Hub can accept uploads with no inner account. That transport
// permission cannot bind private, interrupted work to a shared local guest.
export function localCaptureOwner(destination: ScanDestination | null, signed: boolean): ScanDestination | null {
  return signed && destination?.subject === null ? null : destination
}

type Runtime = {
  origin(): string | null
  ready(): Promise<void>
  loginScope?(): string | null
  /** Only for checking a change during an asynchronous read. */
  session(): { signed: boolean; current(): boolean }
  read(path: string): Promise<Response>
  /** The server that last said sign-in is off, kept through a reload and a restart of the app. Only its origin is kept. */
  openServer?: { get(): string | null; set(server: string | null): void }
}

/**
 * A proxy or tunnel in front of the Scan server answers with these while the server is down (502 to 504, and Cloudflare's
 * 520 to 527 and 530). They say nothing about the server's accounts, so they count as no answer. A 404 or 500 can be the
 * server's own.
 */
function serverNotReached(status: number): boolean {
  return (status >= 502 && status <= 504) || (status >= 520 && status <= 527) || status === 530
}

export function destinationGuard(env: Runtime) {
  let last: { destination: ScanDestination; current: () => boolean } | null = null
  let request: Promise<ScanDestination | null> | null = null
  let generation = 0
  function forget() {
    generation++
    last = null
    request = null
    env.openServer?.set(null)
  }
  function capture(): ScanDestination | null {
    if (!last || !last.current()) return null
    return { ...last.destination }
  }
  function current(expected: ScanDestination): boolean {
    const actual = capture()
    return !!expected && !!actual && sameDestination(actual, expected)
  }
  async function discover(ticket: number): Promise<ScanDestination | null> {
    const server = env.origin()
    if (!server) return null
    await env.ready()
    const session = env.session()
    const valid = () => ticket === generation && server === env.origin() && session.current()
    if (!valid()) return null
    const reply = await env.read('/authenticate/whoami?optional=1')
    if (!valid() || serverNotReached(reply.status)) return null
    last = null // Any real response supersedes the previous identity, including an unreadable one.
    env.openServer?.set(null)
    let subject: string | null
    // An empty answer alone never authorizes an anonymous destination.
    if (reply.status === 204 || reply.status === 404) {
      const status = await env.read('/authenticate/status')
      if (!status.ok || (await status.json())?.enabled !== false) return null
      subject = null
    } else {
      if (!reply.ok) return null
      const id = (await reply.json())?.sub
      if (typeof id !== 'string' || !id.trim() || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id)) return null
      subject = id
    }
    if (!valid()) return null
    const destination: ScanDestination = { server, subject }
    if (subject === null && session.signed) {
      // A Hub may validate a bearer while the inner Scan server has sign-in
      // disabled. Origin alone must never authorize a prior login's bytes.
      const scope = env.loginScope?.()
      if (!scope) return null
      destination.hubScope = scope
      last = { destination, current: () => valid() && env.loginScope?.() === scope }
    } else {
      last = { destination, current: valid }
      if (subject === null) env.openServer?.set(server)
    }
    return capture()
  }
  function prime() {
    if (!request) {
      const ticket = generation
      request = discover(ticket)
        .catch(() => null)
        .finally(() => {
          if (ticket === generation) request = null
        })
    }
    return request
  }
  async function verify(expected: ScanDestination): Promise<boolean> {
    if (!expected || env.origin() !== expected.server) return false
    const answer = await prime()
    return !!answer && current(expected)
  }
  // Another browser tab can change an HttpOnly session without notifying us.
  // Always ask at walk start. With no answer, the last answer since the app
  // opened names the walk only where nothing can have changed it: an
  // unchanged, verified native credential, or this server saying sign-in is
  // off, which leaves no account to change. Each send asks the server again,
  // so a server that turned sign-in on since holds the scan. Every walk ends
  // in a reload, and the app may be opened while its server is away, so the
  // open server's answer is also kept on this device: a walk started offline
  // after either gets it too.
  async function start(): Promise<ScanDestination | null> {
    const ticket = generation
    const server = env.origin()
    if (request) await request
    if (ticket !== generation || server !== env.origin()) return null
    const result = await prime()
    if (ticket !== generation || server !== env.origin()) return null
    return result ?? unanswered()
  }
  /** What a walk started now is bound to while the server doesn't answer, or null: its scan then stays on this device. */
  function unanswered(): ScanDestination | null {
    const known = capture()
    if (known) return env.session().signed || known.subject === null ? known : null
    if (env.session().signed) return null
    const open = env.openServer?.get() ?? null
    return open !== null && open === env.origin() ? { server: open, subject: null } : null
  }
  /**
   * Whether a kept scan is this server's and this person's as far as the phone knows, to list and count it while the
   * server is away. Never enough to send it: that takes the server's answer ({@link verify}).
   */
  function known(expected: ScanDestination): boolean {
    if (current(expected)) return true
    const taken = unanswered()
    return !!expected && !!taken && sameDestination(taken, expected)
  }
  return { prime, start, capture, verify, current, known, unanswered, forget, pending: () => request }
}

/** The origin of the Scan server the app uses now, or null with none. */
export function destinationServer(): string | null {
  if (appHasNoServer() || staticScanSite()) return null
  try {
    const url = new URL(apiBase() || globalThis.location.origin)
    return /^https?:$/.test(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

const guard = destinationGuard({
  origin: destinationServer,
  ready: shellSessionReady,
  session: captureSession,
  loginScope: hubLoginScope,
  read: (path) =>
    fetch(apiUrl(path), {
      credentials: isNativeShell() ? 'omit' : apiCredentials(),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }),
  openServer: {
    get: () => {
      try {
        return globalThis.localStorage?.getItem(OPEN_SERVER_KEY) ?? null
      } catch {
        return null
      }
    },
    set: (server) => {
      try {
        if (server === null) globalThis.localStorage?.removeItem(OPEN_SERVER_KEY)
        else globalThis.localStorage?.setItem(OPEN_SERVER_KEY, server)
      } catch {
        // No storage: the answer lasts until the next reload, as it did before.
      }
    },
  },
})
export const startDestination = guard.start
export const captureDestination = guard.capture
export const destinationCurrent = guard.current
export const destinationKnown = guard.known
export const unansweredDestination = guard.unanswered
/** Join a check already in progress without starting a new login lookup.
 * The caller must still recheck its original session and destination. */
export const pendingDestination = guard.pending
export const primeDestination = guard.prime
export const verifyDestination = guard.verify
export const forgetDestination = guard.forget
globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, forgetDestination)
