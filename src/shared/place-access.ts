/**
 * A local mirror is not a grant. Remember only which ids the last successful list
 * allowed for this server. Leave projects, walks and pending frames in IndexedDB
 * so a returning owner can recover them. Older unscoped mirrors need one online read.
 */
import { PLACE_ACCESS_KEY, PLACE_SELECTION_SESSION_KEY, WALK_ACCOUNT_BOUNDARY_KEY } from './storage-keys.ts'

export const PLACE_ACCESS_ENDED = 'companion-place-access-ended'
let epoch = 0
let signingOut = 0

function revoke(): void {
  epoch++
  try { globalThis.localStorage?.removeItem(PLACE_ACCESS_KEY) } catch { /* inaccessible storage grants no access */ }
}

function resetHome(): void {
  globalThis.dispatchEvent?.(new Event(PLACE_ACCESS_ENDED))
  // Home clears the active selection first. Removing the empty selection then
  // lets the next account open its own default place.
  try { globalThis.sessionStorage?.removeItem(PLACE_SELECTION_SESSION_KEY) } catch { /* blocked */ }
  try { globalThis.localStorage?.removeItem(PLACE_SELECTION_SESSION_KEY) } catch { /* blocked */ }
}

// Only an interactive credential replacement rotates this boundary. A token
// refresh for the same sign-in keeps the allowlist, never the credential.
export function forgetPlaceAccess(): void {
  try { globalThis.localStorage?.setItem(WALK_ACCOUNT_BOUNDARY_KEY, '1') } catch { /* storage blocked */ }
  revoke()
  resetHome()
}

export function beginPlaceSignOut(): () => void {
  signingOut++
  forgetPlaceAccess()
  return () => { signingOut--; revoke() }
}

globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== PLACE_ACCESS_KEY || event.newValue !== null) return
  epoch++
  resetHome()
})

/** Capture the boundary before the first await, including a request crossing logout. */
export function placeAccess(server: string, session: { signed: boolean; current(): boolean }) {
  const ticket = epoch
  const current = () => !signingOut && ticket === epoch && session.current()
  return {
    current,
    remember(ids: string[]): void {
      if (!current()) return
      try {
        const { signed } = session
        globalThis.localStorage?.setItem(PLACE_ACCESS_KEY, JSON.stringify({ server, signed, ids }))
      } catch { revoke() }
    },
    offline(status: number | null): Set<string> {
      if (current() && (status === 401 || status === 403)) revoke()
      if (!current()) return new Set()
      try {
        const grant = JSON.parse(globalThis.localStorage?.getItem(PLACE_ACCESS_KEY) ?? 'null')
        if (grant?.server === server && grant.signed === session.signed && Array.isArray(grant.ids)) return new Set(grant.ids)
      } catch { /* no readable grant */ }
      return new Set()
    },
  }
}

/** A device-only walk predating account binding can be recovered in standalone
 * mode or on a server that explicitly does not use accounts. */
export function legacyWalkAccess(): boolean {
  try { return !globalThis.localStorage?.getItem(WALK_ACCOUNT_BOUNDARY_KEY) } catch { return false }
}
