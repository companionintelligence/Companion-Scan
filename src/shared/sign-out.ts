/**
 * Signing out, in a browser and in the native shells (GAP-04 of the 2026-12-04 conformance matrix).
 *
 * - A browser page (the web scanner and the editor a Scan server serves) holds that server's session cookie.
 *   POST /authenticate/logout clears it (server/portal_auth.ts). With sign-in off the server has no such route (404),
 *   and there is nothing to end.
 * - A native shell holds tokens instead, and no cookie. It first sends POST /authenticate/logout to its Scan server with
 *   each token it holds for it, so a server that ends the session a Bearer token names refuses that token from then on
 *   (src/shared/shell-sign-in.ts, endServerSessions). A Companion Portal sign-in is then revoked at the Portal (RFC 7009,
 *   POST /api/auth/oauth2/revoke) and forgotten (src/shared/portal-session.ts), and the session the Scan server issued
 *   through its own sign-in is forgotten. A sign-in in progress, of either kind, is forgotten too. Everything on the
 *   device goes even when the server or the Portal cannot be told; the answer says whether they were.
 */
import { stopNativeDeliveries } from './field-dispatch.ts'
import { beginPlaceSignOut } from './place-access.ts'
import { forgetDestination } from './scan-destination.ts'
import { apiCredentials, apiUrl, isNativeShell } from './api-base.ts'
import type { PortalTransport } from './portal-http.ts'
import { revokePortalSession } from './portal-session.ts'
import { endServerSessions } from './shell-sign-in.ts'
import { dropShellSession } from './shell-session-store.ts'
import { PORTAL_SIGN_IN_PENDING_KEY, SHELL_SIGN_IN_PENDING_KEY } from './storage-keys.ts'

export interface SignOutResult {
  /** A shell: whether the Portal confirmed it revoked the sign-in, or null when the device held no Portal sign-in. */
  portalTold: boolean | null
  /**
   * Whether the Scan server answered the sign-out (or has sign-in off, so there was nothing to end), or null when a
   * shell held no token for it.
   */
  serverTold: boolean | null
  /** True in a shell, which forgets its own tokens whatever the server and the Portal said. A browser forgets nothing. */
  forgotten: boolean
  /** A previously authorized native transfer may still finish. */
  deliveryUnconfirmed?: true
}

const SIGN_OUT_TIMEOUT_MS = 8_000

function forget(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key)
  } catch {
    // Blocked storage holds nothing to forget.
  }
}

/** Signs this page out. Never rejects. */
export async function signOut(options: { fetchFn?: typeof fetch; transport?: PortalTransport } = {}): Promise<SignOutResult> {
  const end = beginPlaceSignOut()
  try {
    const stopping = stopNativeDeliveries()
    const stopped = !stopping || await stopping
    const result = await endSessions(options)
    return stopped ? result : { ...result, deliveryUnconfirmed: true }
  } finally {
    end()
  }
}

async function endSessions(options: { fetchFn?: typeof fetch; transport?: PortalTransport }): Promise<SignOutResult> {
  forgetDestination()
  const send = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
  if (!isNativeShell()) {
    try {
      const res = await send(apiUrl('/authenticate/logout'), {
        method: 'POST',
        credentials: apiCredentials(),
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
      })
      return { portalTold: null, serverTold: res.ok || res.status === 404, forgotten: false }
    } catch {
      return { portalTold: null, serverTold: false, forgotten: false }
    }
  }
  forget(PORTAL_SIGN_IN_PENDING_KEY)
  forget(SHELL_SIGN_IN_PENDING_KEY)
  // The server first, while the tokens it is told about are still here to send.
  const serverTold = await endServerSessions(send)
  const portalTold = await revokePortalSession({ transport: options.transport })
  await dropShellSession()
  return { portalTold, serverTold, forgotten: true }
}
