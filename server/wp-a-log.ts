/**
 * Request logging that never writes a query string.
 *
 * Hono's logger prints the full URL, query included. This app sends capability
 * tokens in query strings (`?token=` on share links and the owner link, and the
 * five-minute URL tokens on media, download and socket URLs), so the stock logger
 * writes live credentials to stdout. This keeps the same logger and drops the
 * query from every line it prints.
 */
import { logger } from 'hono/logger'

/**
 * Remove the query string from one request log line:
 * `--> GET /events?token=abc 101` becomes `--> GET /events 101`.
 */
export function stripQueryFromLogLine(line: string): string {
  return line.replace(/\?\S*/, '')
}

/** Hono's request logger, printing through `sink` with query strings removed. */
export function redactedRequestLogger(sink: (line: string) => void = console.log) {
  return logger((line: string) => sink(stripQueryFromLogLine(line)))
}

/**
 * The query parameters that carry a credential in this app's addresses: a share or URL token, then the one-time values
 * of a sign-in or a pairing. redactTokens blanks them, compared without case. The service worker keeps none of them in
 * its cache (CREDENTIAL_PARAMETERS in public/sw.js, a classic script that cannot import this);
 * tests/unit/node/sw_offline_queue.test.ts holds the two lists equal.
 */
export const TOKEN_PARAMETERS: readonly string[] = ['access_token', 'token', 'code', 'state', 'session']

const TOKEN_PARAMETER_VALUE = new RegExp(`([?&#](?:${TOKEN_PARAMETERS.join('|')})=)[^&\\s"'<>#),\\]}]*`, 'gi')

/**
 * Client-reported text (a log message or stack trace) with token-like parameters blanked, so a
 * URL pasted into a message cannot carry a credential into the log or the event stream.
 */
export function redactTokens(text: string): string {
  return text.replace(TOKEN_PARAMETER_VALUE, '$1[redacted]')
}

/**
 * C0 controls, DEL and C1 controls: the characters that end a line or drive a terminal (ESC starts a cursor move). Also
 * the Unicode line and paragraph separators (U+2028, U+2029), which an editor or a web log viewer breaks a line at, and
 * the bidi marks, embeddings, overrides and isolates (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), which
 * make what follows them on the line display in another order.
 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const SHORT_ESCAPES: Readonly<Record<string, string>> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/**
 * Caller text made safe to print inside one server log line. Every character CONTROL_CHARS names is written as an
 * escape: `\n`, `\r` or `\t` where it has one, otherwise `\u001b`, `\u2028` and the like. So one call prints one line.
 * The text cannot start a forged line, move the terminal's cursor, recolour what follows or reorder it. Everything else
 * is kept as it is. Non-text input is printed as `String()` prints it, as a template literal would.
 */
export function escapeControlChars(value: unknown): string {
  return String(value).replace(
    CONTROL_CHARS,
    (ch) => SHORT_ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/** A client-reported page URL without its query string or fragment. Non-text input gives undefined. */
export function pageUrlWithoutQuery(url: unknown): string | undefined {
  return typeof url === 'string' ? url.split(/[?#]/, 1)[0] : undefined
}

/**
 * The paths this server answers at. A string that starts with one is a link into this API (an artifact's `url`, a
 * route named in a message), not a file on the server, and is left whole.
 */
const API_ROUTE_PREFIXES = ['/scans/', '/sessions/', '/worlds/', '/projects/', '/takes/', '/jobs/', '/authenticate/', '/api/mcp/models/', '/editor', '/viewer.html', '/scanner.html']

/**
 * Text that is about to reach a client (an error reply, a job's error) with every server file path cut to its last
 * name: `No such file or directory (os error 2): readfile '/srv/scan/scans/a.glb'` becomes `…: readfile 'a.glb'`. A file
 * error names the path it failed on, and where this server keeps its files is no client's business (FN-118). The
 * detail stays in the server log, which is written before this is applied. A POSIX path is two or more segments after
 * a slash; a Windows path is a drive letter and a backslash. A link into this API is not a file and is left whole.
 */
export function withoutServerPaths(text: string): string {
  return text
    .replace(/(^|[\s'"`(=:,\[])((?:\/[^\s'"`/)\],;:]+){2,})/g, (whole, lead: string, path: string) =>
      API_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix)) ? whole : `${lead}${path.split('/').pop()}`)
    .replace(/(^|[\s'"`(=:,\[])([A-Za-z]:\\(?:[^\s'"`\\)\],;]+\\)*([^\s'"`\\)\],;]+))/g, (_whole, lead: string, _path: string, last: string) => `${lead}${last}`)
}

/**
 * A parsed JSON document with `withoutServerPaths` applied to every string in it, and whether anything changed. For a
 * JSON file served as it was written (a runner's manifest): a manifest records where its run read and wrote, as
 * absolute paths, and a reader of it needs the names at most. Keys are kept as they are.
 */
export function jsonWithoutServerPaths(value: unknown): { value: unknown; changed: boolean } {
  let changed = false
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') {
      const cut = withoutServerPaths(item)
      if (cut !== item) changed = true
      return cut
    }
    if (Array.isArray(item)) return item.map(walk)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([key, inner]) => [key, walk(inner)]))
    }
    return item
  }
  const out = walk(value)
  return { value: out, changed }
}
