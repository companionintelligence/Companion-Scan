/**
 * What is wrong with the Scan server, as Home's one card says it (A33, docs/factory/29-footprint-redesign/0016). One
 * problem at a time, in the design's order: no server, sign-in ended, wrong server, not answering, offline, then scans
 * waiting to send. It is read from what Home already asks: the places (`GET /projects`) and, only when they couldn't be
 * read, the server's `GET /health` (`checkServer`, src/ui/server-setting.ts).
 *
 * DOM-free, so tests/unit/node/footprint_problems.test.ts reads it as Home does.
 */
import type { PlaceListFailure } from './frame-sync.ts'
import type { ServerCheck } from '../ui/server-setting.ts'
import { SERVER_ANSWERED_KEY } from '../shared/storage-keys.ts'

// Both answers are common on hosts that serve files but have no Scan API.
// A gateway failure or timeout cannot establish that an origin is static.
export function missingScanRoute(status: number | null | undefined): boolean {
  return status === 404 || status === 405
}

export type ServerProblem =
  | { kind: 'no-server' }
  /** The page's own site runs no Scan server (the static public site). A browser has no address to change. */
  | { kind: 'site-without-server' }
  /** `redirected`: what asks is in front of the server, as a Companion Hub's login is (`ServerCheck`). */
  | { kind: 'sign-in', redirected?: true }
  | { kind: 'wrong-server' }
  /** `status` is what the server answered when it did answer and couldn't give the places. */
  | { kind: 'not-answering', status: number | null, lastAnswerAt: number | null }
  | { kind: 'offline' }
  | { kind: 'waiting', scans: number }

export interface ServerReading {
  /** No server is set at all. */
  noServer: boolean
  /** Why the places couldn't be read, or null when they were. */
  failure: PlaceListFailure | null
  /** The phone has a connection (`navigator.onLine`). */
  online: boolean
  /** What `GET /health` found, once it was asked. */
  check: ServerCheck | null
  /** Settings can change the address: a phone app. A browser's server is the page's own. */
  addressCanChange: boolean
  /** When a Scan server last answered at this address, or null when none ever did. */
  lastAnswerAt: number | null
  /** Scans the server didn't answer for, with none being sent now. */
  waiting: number
}

/** Home's card, or null with nothing to say. A failure the health check hasn't answered for yet says nothing. */
export function serverProblem(read: ServerReading): ServerProblem | null {
  if (read.noServer) return { kind: 'no-server' }
  if (read.failure) {
    // A 401 is always the sign-in, never Not answering.
    if (read.failure.status === 401) return { kind: 'sign-in' }
    // A phone with no connection can't say anything of the server.
    if (!read.online) return { kind: 'offline' }
    if (read.check === null) return null
    // A server on a Companion Hub, once the sign-in that passes the Hub's login is gone: an app's token, or the cookie a
    // browser got from that login. It won't answer again without one.
    if (read.check === 'redirected') return { kind: 'sign-in', redirected: true }
    if (read.check === 'not-scan' && read.addressCanChange) return { kind: 'wrong-server' }
    // A server that has answered here before is away, whatever its proxy says: a Hub's answers 404 while the app restarts.
    if (read.check === 'not-scan' && missingScanRoute(read.failure.status) && read.lastAnswerAt === null) return { kind: 'site-without-server' }
    return { kind: 'not-answering', status: read.failure.status, lastAnswerAt: read.lastAnswerAt }
  }
  if (!read.online) return { kind: 'offline' }
  return read.waiting > 0 ? { kind: 'waiting', scans: read.waiting } : null
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Whether what came back for the places is a Scan server's own answer, a refused sign-in's too. No answer isn't, nor is
 * a 404 or 405: a Scan server always has the places, so that one is a site with no server or a proxy in front of one.
 */
export function serverAnswered(failure: PlaceListFailure | null): boolean {
  return !failure || (failure.status !== null && !missingScanRoute(failure.status))
}

/** Keeps when this phone's server last answered, for that server alone. */
export function noteServerAnswered(origin: string, at: number, storage: Store | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(SERVER_ANSWERED_KEY, JSON.stringify({ origin, at }))
  } catch {
    // Storage blocked: Details leaves the time out.
  }
}

/** When `origin` last answered this phone, or null. */
export function serverAnsweredAt(origin: string, storage: Store | undefined = globalThis.localStorage): number | null {
  try {
    const kept = JSON.parse(storage?.getItem(SERVER_ANSWERED_KEY) ?? 'null') as { origin?: unknown, at?: unknown } | null
    return kept?.origin === origin && typeof kept.at === 'number' && Number.isFinite(kept.at) ? kept.at : null
  } catch {
    return null
  }
}
