/**
 * Whether the editor opens its event stream (/events) again after it closed, which it otherwise does 3 s later
 * (connectServerEvents in ./viewer.ts). A browser isn't told why a socket was refused, so a stream that closed without
 * opening while the server answers /health counts as refused. Two pages are refused on every try:
 *
 * - a page at the server's plain http address: the server takes the socket only from its own HTTPS page or an allowed
 *   origin (server/https_listen.ts isOwnHttpsPage, server/origin.ts);
 * - a link's page with no session: /events needs one but a browser sends no link token with a socket
 *   (src/shared/url-token.ts signedWsUrl).
 *
 * Those stop after {@link REFUSED_IN_A_ROW} refusals in a row. The http page says why once. A server that is away is
 * asked again every time as before. So is any other page, which a later sign-in or restart may let in. An app behind a
 * Companion Hub's login is one: that login turns its stream away on every try (docs/operations/COMPANION_HUB.md), and
 * asking again is how the editor notices that the sign-in has ended.
 */

/** Refusals in a row that stop the asking: one could be a server that was starting. */
export const REFUSED_IN_A_ROW = 2

/** Said once a page at the server's http address stops asking for live updates. */
export const LIVE_NEEDS_HTTPS =
  "This page won't update by itself: the server sends live updates only to its https:// address (port 8443 in the Docker image). " +
  'Open the editor there, or reload to see changes.'

export interface StreamClosed {
  /** The stream opened before it closed. */
  opened: boolean
  /** The server answered /health once it had closed. A proxy's 502 or more is no answer, nor is a login that asks an app for a sign-in. */
  answers: boolean
}

export interface StreamPage {
  /** The page holds a link's token. */
  linkToken: boolean
  /** A /scans request of the page was refused: it has no session. */
  scansRefused: boolean
  /**
   * The page is at a plain http address. Not the Windows desktop app's page at http://tauri.localhost: the server always
   * takes the socket from that origin, so its refusal is a sign-in's. The app's dev window at http://localhost:5199 is
   * one, which the server refuses without ALLOW_DEV_ORIGINS=1.
   */
  plainHttp: boolean
}

/**
 * What to do after the stream closed, with `refused` the refusals in a row before this one: ask `again`, `stop`, or stop
 * and say why (`stop-say-https`). Gives the refusals in a row with this one.
 */
export function afterStreamClosed(
  refused: number,
  closed: StreamClosed,
  page: StreamPage,
): { refused: number; then: 'again' | 'stop' | 'stop-say-https' } {
  const now = !closed.opened && closed.answers ? refused + 1 : 0
  // As before: a link holder with no session is refused by /events too.
  if (page.linkToken && page.scansRefused) return { refused: now, then: 'stop' }
  if (now >= REFUSED_IN_A_ROW && page.linkToken) return { refused: now, then: 'stop' }
  if (now >= REFUSED_IN_A_ROW && page.plainHttp) return { refused: now, then: 'stop-say-https' }
  return { refused: now, then: 'again' }
}
