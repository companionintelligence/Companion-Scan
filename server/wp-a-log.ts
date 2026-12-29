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
import type { WorldJob } from '../src/world/types.ts'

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
 * a slash, or a path that starts with `./` or `../` (the server's own folder: `./scans/a.splat.ply` when SCANS_DIR is
 * left at its default); a Windows path is a drive letter and a backslash, with either separator after it: a runner's
 * fallback is its home folder and a POSIX tail (`C:\Users\someone/.local/micromamba/envs/colmap/bin/colmap`, as
 * `${home}/…` gives with USERPROFILE). A link into this API is not a file and is left
 * whole, and so is a relative name with no dot in front (`relative/name.glb`).
 */
export function withoutServerPaths(text: string): string {
  return text
    .replace(/(^|[\s'"`(=:,\[])((?:\/[^\s'"`/)\],;:]+){2,})/g, (whole, lead: string, path: string) =>
      API_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix)) ? whole : `${lead}${path.split('/').pop()}`)
    .replace(/(^|[\s'"`(=:,\[])(\.\.?(?:\/[^\s'"`/)\],;:]+)+)/g, (_whole, lead: string, path: string) => `${lead}${path.split('/').pop()}`)
    .replace(/(^|[\s'"`(=:,\[])([A-Za-z]:\\(?:[^\s'"`\\/)\],;]+[\\/])*([^\s'"`\\/)\],;]+))/g, (_whole, lead: string, _path: string, last: string) => `${lead}${last}`)
}

/**
 * The keys of a job artifact's metadata that hold words for a person: why the run was skipped or refused and what to do
 * about it (`jobSkip` in src/shared/capture-review.ts reads the first three). Every other key holds what code reads
 * back, such as a session id, a file name or a count, and is left as it is.
 */
const JOB_NOTE_KEYS: readonly string[] = ['skippedReason', 'reason', 'remediation', 'message', 'error']

/** The parts of a job that `jobWithoutServerPaths` reads. */
type JobWords = Pick<WorldJob, 'result' | 'error' | 'artifacts'>

/**
 * A job with `withoutServerPaths` applied to what it says to a person: its result, its error and the notes in its
 * artifacts' metadata (JOB_NOTE_KEYS). A skip names where the server looked for its tool ("COLMAP binary not found on
 * PATH or at /home/node/.local/micromamba/envs/colmap/bin/colmap"), a failure names the file it failed on, and a job is
 * served to anyone who can read its world, a view link included (FN-118). `commitWorldJob` in server/main.ts applies it
 * to every job it writes. GET /worlds/:slug/jobs and `redactWorldForCaller` apply it again to what they serve, for the
 * jobs a server stored before it cut them. Artifact URLs and labels and the other metadata keys are left as they are.
 * Returns the job itself when nothing in it names a path, else a copy: the job passed in is not changed.
 */
export function jobWithoutServerPaths<T extends JobWords>(job: T): T {
  const words: Partial<JobWords> = {}
  for (const key of ['result', 'error'] as const) {
    const text = job[key]
    if (typeof text !== 'string') continue
    const cut = withoutServerPaths(text)
    if (cut !== text) words[key] = cut
  }
  let notesCut = false
  const artifacts = Array.isArray(job.artifacts)
    ? job.artifacts.map((artifact) => {
      const notes = artifact?.metadata && typeof artifact.metadata === 'object' ? cutNotes(artifact.metadata) : null
      if (!notes) return artifact
      notesCut = true
      return { ...artifact, metadata: { ...artifact.metadata, ...notes } }
    })
    : job.artifacts
  if (notesCut) words.artifacts = artifacts
  return Object.keys(words).length > 0 ? { ...job, ...words } : job
}

/** The JOB_NOTE_KEYS of one artifact's metadata whose text names a server path, cut, or null when none does. */
function cutNotes(metadata: Record<string, unknown>): Record<string, string> | null {
  let notes: Record<string, string> | null = null
  for (const key of JOB_NOTE_KEYS) {
    const text = metadata[key]
    if (typeof text !== 'string') continue
    const cut = withoutServerPaths(text)
    if (cut !== text) (notes ??= {})[key] = cut
  }
  return notes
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
