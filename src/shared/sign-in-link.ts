/**
 * The sign-in a browser starts from the scanner: the server's own sign-in page, which returns to the address it is
 * given (`?redirect=`). Apart from ../ui/ftue-status.ts, which draws the first-run row, so the pieces that only need the
 * address (the account chip, the server's scan list, the tests of the return) do not load the screens.
 */
import { placeSearch } from './place-link.ts'

/** The scanner root. */
export const SIGN_IN_HREF = '/authenticate/oidc?redirect=%2F'

/**
 * The same sign-in, returning to the Place the page was opened on when its address names one (a phone that opened a
 * Place's scan link), so signing in does not lose the Place. Only the Place's name goes into the return address, and only
 * when it is well formed (./place-link.ts): the server takes a return address that is a path on itself and nothing else
 * (`safeRelativePath`, server/portal_auth.ts).
 */
export function signInHref(search: string = globalThis.location?.search ?? ''): string {
  const place = placeSearch(search)
  return place ? `/authenticate/oidc?redirect=${encodeURIComponent(`/${place}`)}` : SIGN_IN_HREF
}
