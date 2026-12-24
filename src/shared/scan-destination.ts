/** Hold a queued model for the server and account that captured it. Only the
 * origin and stable account subject may be serialized, never a credential. */
import {
  apiBase,
  apiCredentials,
  apiUrl,
  appHasNoServer,
  isNativeShell,
  SCAN_SERVER_CHANGE_EVENT,
  shellSessionReady,
  captureSession,
} from './api-base.ts'

export interface ScanDestination {
  server: string
  /** null requires an explicit answer that sign-in is disabled. */
  subject: string | null
}

type Runtime = {
  origin(): string | null
  ready(): Promise<void>
  /** Only for checking a change during an asynchronous read. */
  session(): { signed: boolean; current(): boolean }
  read(path: string): Promise<Response>
}

export function destinationGuard(env: Runtime) {
  let last: { destination: ScanDestination; current: () => boolean } | null = null
  let request: Promise<ScanDestination | null> | null = null
  let generation = 0
  function forget() {
    generation++
    last = null
    request = null
  }
  function capture(): ScanDestination | null {
    if (!last || !last.current()) return null
    return { ...last.destination }
  }
  function current(expected: ScanDestination): boolean {
    const actual = capture()
    return !!expected && !!actual && actual.server === expected.server && actual.subject === expected.subject
  }
  async function discover(ticket: number): Promise<ScanDestination | null> {
    const server = env.origin()
    if (!server) return null
    await env.ready()
    const session = env.session()
    const valid = () => ticket === generation && server === env.origin() && session.current()
    if (!valid()) return null
    const reply = await env.read('/authenticate/whoami')
    if (!valid()) return null
    last = null // Any real response supersedes the previous identity, including an unreadable one.
    let subject: string | null
    if (reply.status === 404) {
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
    last = { destination: { server, subject }, current: valid }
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
  // so a server that turned sign-in on since holds the scan.
  async function start(): Promise<ScanDestination | null> {
    const ticket = generation
    const server = env.origin()
    if (request) await request
    if (ticket !== generation || server !== env.origin()) return null
    const result = await prime()
    if (ticket !== generation || server !== env.origin()) return null
    if (result) return result
    const known = capture()
    return known && (env.session().signed || known.subject === null) ? known : null
  }
  return { prime, start, capture, verify, current, forget }
}

/** The origin of the Scan server the app uses now, or null with none. */
export function destinationServer(): string | null {
  if (appHasNoServer()) return null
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
  read: (path) =>
    fetch(apiUrl(path), {
      credentials: isNativeShell() ? 'omit' : apiCredentials(),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }),
})
export const startDestination = guard.start
export const captureDestination = guard.capture
export const destinationCurrent = guard.current
export const primeDestination = guard.prime
export const verifyDestination = guard.verify
export const forgetDestination = guard.forget
globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, forgetDestination)
