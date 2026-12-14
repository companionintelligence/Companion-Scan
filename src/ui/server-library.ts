/**
 * "Scans on your server", on the scanner's start screen: the Places the Scan server holds and their scans, each with the way
 * into the editor (`/viewer.html?project=…&scan=…`, or the headset editor in a VR browser).
 *
 * Nothing new is asked of the server: the Places come from `GET /project-locations` and `GET /worlds`, and a Place's scans
 * from its world (`GET /projects/:id/world`), the same reads the editor makes. A Place's scans are read when it is opened.
 *
 * What is said about a scan comes only from what the server holds (ADR 0005 rule 3). The review verdict is read from the
 * scanner's own capture summary, never from the manifest's `status`, which reads 'ready' for a scan that was never
 * checked. A scan with no model file is not offered as a 3D view.
 *
 * The shaping of the server's answers is pure and tested (tests/unit/node/server_library.test.ts); the drawing at the foot
 * of this file is the only DOM code. Text goes in with textContent, and the only markup set is the fixed icon geometry.
 */
import { apiCredentials, apiUrl, appHasNoServer, editorPath, isNativeShell, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { beginShellSignIn } from '../shared/shell-sign-in.ts'
import { jobSkip } from '../shared/capture-review.ts'
import { captureVerdict, type VerdictChip } from '../viewer/scan-health.ts'
import { statusChip } from '../viewer/status-chip.ts'
import { unassignedWorldWithNewestScan } from '../viewer/world-rules.ts'
import type { ScanManifest, WorldJob } from '../world/types.ts'
import { SIGN_IN_FAILED } from './ftue-status.ts'
import { signInHref } from '../shared/sign-in-link.ts'
import { icon, type IconName } from './icons.ts'

/** The Place the server files scans under when none was chosen (`DEFAULT_PROJECT` in server/main.ts). */
export const UNASSIGNED_PLACE = 'proj-default'
/** The world that holds scans uploaded with no Place at all. */
const LOOSE_WORLD = 'default'

/** Places and scans drawn before the person asks for all of them. */
export const PLACES_SHOWN = 4
export const SCANS_SHOWN = 5

const TIMEOUT_MS = 10_000
/** A list older than this is read again when the page is looked at again. */
const STALE_AFTER_MS = 20_000
/** A server still silent after this gets the area with its loading line, so the screen settles early. */
const SLOW_AFTER_MS = 800

// ─── Shapes ──────────────────────────────────────────────────────────────────

export interface LibraryPlace {
  projectId: string
  name: string
  /** The most scans any of the server's answers counts for this Place. */
  scanCount: number
  /** When its newest scan was captured, when the server says. */
  capturedAt: string | null
}

/** Whether work on a scan is waiting or failed, or it has no model; null when there is nothing to say. */
export interface Processing {
  tone: 'busy' | 'problem' | 'info'
  label: string
  detail: string
}

export interface LibraryScan {
  scanId: string
  name: string
  capturedAt: string | null
  /** Objects the capture recorded, or null when the server holds no count. */
  objects: number | null
  verdict: VerdictChip
  processing: Processing | null
  /** False when the server has no model file for this scan, so there is nothing to view in 3D yet. */
  hasModel: boolean
  /** The world it was read from, which is what the editor opens. */
  worldSlug: string
  /** The Place it is filed in, as the editor names it. */
  projectId: string
}

export interface PlaceScans {
  scans: LibraryScan[]
  /** The world the headset editor opens for this Place, or null when there is no scan to edit. */
  vrSlug: string | null
  /** The server refuses this page as an editor of that world, so no Edit button is offered (maySave). */
  readOnly?: boolean
}

/**
 * Why there is no answer. `no-server`: nothing here is a Scan server, so the area is not offered at all. `closed`: the
 * server asks for a session while sign-in is off, so nothing can get in.
 */
export type LibraryProblem = 'no-server' | 'offline' | 'sign-in' | 'closed' | 'refused' | 'missing' | 'server-error'

export type Read<T> = { ok: true; value: T } | { ok: false; problem: LibraryProblem }

// ─── Links ───────────────────────────────────────────────────────────────────

/**
 * The query that opens a Place, and a scan in it, in the editor. Scans with no Place live in the `default` world, which the
 * editor lists under the Unassigned Place, so a link to one names both.
 */
export function editorSearch(
  place: { projectId: string | null; worldSlug?: string | null },
  scanId: string | null = null,
  edit = false,
): string {
  const loose = place.worldSlug === LOOSE_WORLD || !place.projectId
  const query = new URLSearchParams()
  query.set('project', loose ? UNASSIGNED_PLACE : place.projectId!)
  if (loose) query.set('world', LOOSE_WORLD)
  if (scanId) query.set('scan', scanId)
  if (edit) query.set('edit', '1')
  return `?${query.toString()}`
}

/** The headset editor for one world. A page of the web build only: no app bundles it for a phone or desktop. */
export function vrEditorHref(worldSlug: string): string {
  return `/xr-world.html?world=${encodeURIComponent(worldSlug)}`
}

/** A browser that can start an immersive VR session. Never an app: its bundle leaves the headset editor out. */
export async function headsetBrowser(
  nav: { xr?: { isSessionSupported(mode: 'immersive-vr'): Promise<boolean> } } | undefined = globalThis.navigator,
): Promise<boolean> {
  if (isNativeShell() || !nav?.xr) return false
  try {
    return await nav.xr.isSessionSupported('immersive-vr')
  } catch {
    return false
  }
}

// ─── Shaping ─────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const counted = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

const timeOf = (iso: string | null): number => {
  const at = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(at) ? at : -Infinity
}

/** Newest first; what has no date comes last, by name. */
function newestFirst<T extends { capturedAt: string | null; name: string }>(a: T, b: T): number {
  const byDate = timeOf(b.capturedAt) - timeOf(a.capturedAt)
  return Number.isNaN(byDate) || byDate === 0 ? a.name.localeCompare(b.name) : byDate
}

/**
 * The Places with scans, from `GET /project-locations` (names and dates) and `GET /worlds` (counts). The two count
 * differently: the first counts model files, the second the world's rows, which also hold video and photo uploads with no
 * model file yet. The larger is kept. Places with nothing in them are left out.
 */
export function shapePlaces(locations: readonly unknown[], worlds: readonly unknown[] = []): LibraryPlace[] {
  const rows = worlds.filter(isRecord)
  const countIn = (match: (world: Record<string, unknown>) => boolean): number =>
    rows.filter(match).reduce((most, world) => Math.max(most, counted(world['scanCount']), counted(world['scanCountTotal'])), 0)

  const places: LibraryPlace[] = []
  for (const row of locations.filter(isRecord)) {
    const projectId = row['projectId']
    if (typeof projectId !== 'string' || !projectId) continue
    const inWorlds = projectId === UNASSIGNED_PLACE
      // Two worlds, holding different scans: the Unassigned Place's own, and the one for uploads with no Place.
      ? countIn((w) => w['projectId'] === UNASSIGNED_PLACE) + countIn((w) => w['shareSlug'] === LOOSE_WORLD && !w['projectId'])
      : countIn((w) => w['projectId'] === projectId)
    const scanCount = Math.max(counted(row['scanCount']), inWorlds)
    if (!scanCount) continue
    const name = typeof row['name'] === 'string' && row['name'].trim() ? row['name'].trim() : 'Unnamed place'
    places.push({ projectId, name, scanCount, capturedAt: typeof row['capturedAt'] === 'string' ? row['capturedAt'] : null })
  }
  return places.sort(newestFirst)
}

/**
 * What the server's jobs and manifest say about work on a scan. Work that is waiting or running is named first, then a
 * failure of the newest job, then a scan with no model. A finished job is not reported: finishing is not a verdict.
 */
export function processingState(status: unknown, jobs: ReadonlyArray<Pick<WorldJob, 'status' | 'type' | 'createdAt' | 'error'>>): Processing | null {
  const active = jobs.filter((job) => job.status === 'queued' || job.status === 'processing')
  if (active.length) {
    const running = active.find((job) => job.status === 'processing')
    return running
      ? { tone: 'busy', label: 'Processing', detail: `Your server is working on it (${running.type}).` }
      : { tone: 'busy', label: 'Waiting to process', detail: `Queued on your server (${active[0]!.type}).` }
  }
  const newest = [...jobs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
  if (newest?.status === 'failed') {
    return { tone: 'problem', label: 'Processing failed', detail: newest.error ? `${newest.type}: ${newest.error}` : `${newest.type} did not finish.` }
  }
  if (status === 'error') return { tone: 'problem', label: 'Processing failed', detail: 'Your server reported an error for this scan.' }
  if (status === 'processing') return { tone: 'info', label: 'No 3D model yet', detail: 'Your server has no model file for this scan.' }
  return null
}

/**
 * Why a headset walk has no 3D model, or null when it may have one. A walk too short to solve keeps the file name its
 * model would have had, is marked for a rescan, and its camera solve records why it was skipped.
 */
function unsolvedWalk(scan: ScanManifest, jobs: readonly WorldJob[]): string | null {
  if (scan.status !== 'needs-rescan' || scan.filename !== `${scan.sessionId}.glb`) return null
  if (jobs.some((job) => job.artifacts?.some((artifact) => artifact.type === 'scan-glb'))) return null
  const why = jobs.flatMap((job) => job.type === 'colmap-poses' ? jobSkip(job)?.reason ?? [] : [])[0]
  return why ? why.charAt(0).toUpperCase() + why.slice(1) : null
}

/** The scans of one world as the list draws them. A world that also holds other Places' scans is narrowed to `projectId`. */
export function shapeScans(world: unknown, projectId: string): LibraryScan[] {
  if (!isRecord(world) || !Array.isArray(world['scans'])) return []
  const worldSlug = typeof world['shareSlug'] === 'string' ? world['shareSlug'] : LOOSE_WORLD
  const jobs = Array.isArray(world['jobs']) ? (world['jobs'] as unknown[]).filter(isRecord) as unknown as WorldJob[] : []
  const own = world['projectId'] === projectId
  const scans: LibraryScan[] = []
  for (const raw of world['scans'] as unknown[]) {
    if (!isRecord(raw)) continue
    const scan = raw as unknown as ScanManifest
    if (typeof scan.scanId !== 'string' || !scan.scanId) continue
    if (!own && (scan.projectId ?? UNASSIGNED_PLACE) !== projectId) continue
    const objects = typeof scan.detectionCount === 'number' && Number.isFinite(scan.detectionCount) ? scan.detectionCount : null
    const forScan = jobs.filter((job) => job.scanId === scan.scanId)
    const unsolved = unsolvedWalk(scan, forScan)
    scans.push({
      scanId: scan.scanId,
      name: typeof scan.name === 'string' && scan.name.trim() ? scan.name.trim() : 'Unnamed scan',
      capturedAt: typeof scan.capturedAt === 'string' ? scan.capturedAt : null,
      objects,
      verdict: unsolved ? { state: 'problem', label: 'Scan again', detail: unsolved } : captureVerdict(scan.qualitySummary, scan.status),
      processing: processingState(scan.status, forScan),
      hasModel: !unsolved && scan.status !== 'processing' && scan.status !== 'error',
      worldSlug,
      projectId,
    })
  }
  return scans.sort(newestFirst)
}

const plural = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** "Dec 5", with the year only when it is not this one. Empty for no date: none is made up. */
export function formatDay(iso: string | null, now: Date = new Date()): string {
  const at = timeOf(iso)
  if (!Number.isFinite(at)) return ''
  const date = new Date(at)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/** "Dec 5, 4:12 PM", or empty for no date. */
export function formatWhen(iso: string | null, now: Date = new Date()): string {
  const day = formatDay(iso, now)
  return day ? `${day}, ${new Date(timeOf(iso)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''
}

export function placeLine(place: LibraryPlace, now: Date = new Date()): string {
  return [plural(place.scanCount, 'scan'), formatDay(place.capturedAt, now)].filter(Boolean).join(' · ')
}

export function scanLine(scan: LibraryScan, now: Date = new Date()): string {
  return [formatWhen(scan.capturedAt, now), scan.objects === null ? '' : plural(scan.objects, 'object')].filter(Boolean).join(' · ')
}

/** The line under the heading once the list has been read. */
export function summaryLine(places: readonly LibraryPlace[]): string {
  if (!places.length) return 'No scans yet.'
  return `${plural(places.reduce((n, place) => n + place.scanCount, 0), 'scan')} in ${plural(places.length, 'place')}`
}

export interface ProblemCopy {
  /** The line under the heading. */
  short: string
  /** What to do about it. */
  long: string
  action: 'retry' | 'sign-in' | null
}

export function problemCopy(problem: Exclude<LibraryProblem, 'no-server'>, offline = false): ProblemCopy {
  switch (problem) {
    case 'offline':
      return offline
        ? { short: 'You are offline.', long: 'Your scans are on your server. Try again once you are connected.', action: 'retry' }
        : { short: 'Server not reachable.', long: 'Your server did not answer. Check that it is on and that this device is on its network.', action: 'retry' }
    case 'sign-in':
      return { short: 'Sign in needed.', long: 'Sign in to see the scans on your server.', action: 'sign-in' }
    case 'closed':
      return { short: 'Server closed.', long: 'This server only answers a signed-in request, and sign-in is turned off on it.', action: 'retry' }
    case 'refused':
      return { short: 'Not allowed.', long: 'Your server did not allow this list. Open the place with its share link instead.', action: 'retry' }
    case 'missing':
      return { short: 'Not found.', long: 'Your server no longer has this place.', action: 'retry' }
    case 'server-error':
      return { short: 'Server error.', long: 'Your server could not list your scans.', action: 'retry' }
  }
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** Whether a 401 is a sign-in the person can make (`GET /authenticate/status`), or a server nothing gets into. */
async function signInProblem(fetchFn: typeof fetch): Promise<'sign-in' | 'closed'> {
  try {
    const res = await fetchFn(apiUrl('/authenticate/status'), { credentials: apiCredentials(), signal: AbortSignal.timeout(TIMEOUT_MS) })
    const body = await res.json() as { enabled?: unknown }
    return body.enabled === false ? 'closed' : 'sign-in'
  } catch {
    return 'sign-in'
  }
}

async function readJson(fetchFn: typeof fetch, path: string): Promise<Read<unknown>> {
  let res: Response
  try {
    res = await fetchFn(apiUrl(path), { credentials: apiCredentials(), cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return { ok: false, problem: 'offline' }
  }
  if (res.status === 401) return { ok: false, problem: await signInProblem(fetchFn) }
  if (res.status === 403) return { ok: false, problem: 'refused' }
  if (res.status === 404) return { ok: false, problem: 'missing' }
  if (!res.ok) return { ok: false, problem: 'server-error' }
  try {
    return { ok: true, value: await res.json() as unknown }
  } catch {
    // A 200 that is not JSON: a static host answering every path with its page. There is no Scan server here.
    return { ok: false, problem: 'no-server' }
  }
}

/**
 * Whether the server would let this page save a change to the world. The share route asks for an editor, so a refusal
 * there means a move or a new name is refused too. A signed-in account is an editor of every Place on its server, so for
 * it the route answers; a page that is not signed in and holds no link is refused. A server that cannot be asked counts
 * as yes, so nothing is hidden on a guess.
 */
export async function maySave(worldSlug: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(apiUrl(`/worlds/${encodeURIComponent(worldSlug)}/share`), { credentials: apiCredentials(), cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
    return res.status !== 401 && res.status !== 403
  } catch {
    return true
  }
}

export async function readPlaces(fetchFn: typeof fetch = fetch): Promise<Read<LibraryPlace[]>> {
  if (appHasNoServer()) return { ok: false, problem: 'no-server' }
  const [locations, worlds] = await Promise.all([readJson(fetchFn, '/project-locations'), readJson(fetchFn, '/worlds')])
  // The public site and other static hosts answer 404: there is no server to list.
  if (!locations.ok) return locations.problem === 'missing' ? { ok: false, problem: 'no-server' } : locations
  if (!Array.isArray(locations.value)) return { ok: false, problem: 'no-server' }
  // A Scan server always lists the Unassigned Place. An empty list is what it sends when reading its Places failed.
  if (!locations.value.length) return { ok: false, problem: 'server-error' }
  const rows = worlds.ok && Array.isArray(worlds.value) ? worlds.value : []
  const places = shapePlaces(locations.value, rows)
  // "No scans" is only said when both answers came: video uploads are counted by the worlds alone.
  if (!places.length && !worlds.ok) return worlds
  return { ok: true, value: places }
}

export async function readPlaceScans(projectId: string, fetchFn: typeof fetch = fetch): Promise<Read<PlaceScans>> {
  const own = readJson(fetchFn, `/projects/${encodeURIComponent(projectId)}/world`)
  if (projectId !== UNASSIGNED_PLACE) {
    const read = await own
    if (!read.ok) return read
    const scans = shapeScans(read.value, projectId)
    return { ok: true, value: { scans, vrSlug: scans[0]?.worldSlug ?? null } }
  }
  // Unassigned scans are in two worlds: the Place's own, and the one for uploads with no Place, which may not exist.
  const [placed, loose] = await Promise.all([own, readJson(fetchFn, `/worlds/${LOOSE_WORLD}`)])
  if (!placed.ok && placed.problem !== 'missing') return placed
  if (!loose.ok && loose.problem !== 'missing') return loose
  const fromPlace = placed.ok ? shapeScans(placed.value, projectId) : []
  const fromLoose = loose.ok ? shapeScans(loose.value, projectId) : []
  const seen = new Set(fromPlace.map((scan) => scan.scanId))
  const scans = [...fromPlace, ...fromLoose.filter((scan) => !seen.has(scan.scanId))].sort(newestFirst)
  const newest = unassignedWorldWithNewestScan(fromPlace, fromLoose)
  return { ok: true, value: { scans, vrSlug: scans.length ? newest : null } }
}

/**
 * The server's id for a file this page has just uploaded, so a link can open that scan: the server owns scan ids, and its
 * upload reply names only the file. Null when the list cannot be read or does not hold it yet; the link then opens the Place.
 */
export async function findUploadedScanId(
  upload: { projectId: string | null; filename: string },
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const path = upload.projectId ? `/projects/${encodeURIComponent(upload.projectId)}/world` : `/worlds/${LOOSE_WORLD}`
  const read = await readJson(fetchFn, path)
  if (!read.ok || !isRecord(read.value) || !Array.isArray(read.value['scans'])) return null
  const found = (read.value['scans'] as unknown[]).filter(isRecord).find((scan) => scan['filename'] === upload.filename)
  return typeof found?.['scanId'] === 'string' ? found['scanId'] : null
}

/**
 * Points the saved card's "View in 3D" (src/ui/scan-summary.ts) at the Place the scan went to, and then at the scan
 * itself. A queued scan has no file on the server yet, so its link opens the Place.
 */
export function pointSavedScanLink(
  link: { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void },
  saved: { where: string; projectId?: string | null; filename?: string },
  fetchFn: typeof fetch = fetch,
): void {
  if (saved.where === 'kept' || saved.projectId === undefined) return
  link.setAttribute('href', editorPath(editorSearch({ projectId: saved.projectId })))
  if (saved.where === 'uploaded' && saved.filename) void addUploadedScan(link, { projectId: saved.projectId, filename: saved.filename }, fetchFn)
}

/**
 * Adds `&scan=` to an editor link once the server says which scan the uploaded file is. The link already opens the Place,
 * so nothing waits on this; a link a later upload has taken over is left alone.
 */
export async function addUploadedScan(
  link: { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void },
  upload: { projectId: string | null; filename: string },
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const href = link.getAttribute('href')
  if (!href?.includes('?')) return
  link.setAttribute('data-upload', upload.filename)
  const scanId = await findUploadedScanId(upload, fetchFn)
  if (!scanId || link.getAttribute('data-upload') !== upload.filename || link.getAttribute('href') !== href) return
  link.setAttribute('href', `${href}&scan=${encodeURIComponent(scanId)}`)
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

export interface ServerLibraryOptions {
  fetchFn?: typeof fetch
  /** Whether the headset editor is offered. Tests pass their own. */
  headset?: () => Promise<boolean>
}

export interface ServerLibrary {
  /** Show the area and read the list. Nothing is drawn or asked before this. */
  start(): void
  /** Read the list again, after a sign-in or an upload. Ignored before start(). */
  refresh(): void
}

/** Draws the area into `root` (index.html `#server-library`, shipped empty and hidden) and keeps it current. */
export function mountServerLibrary(root: HTMLElement | null, options: ServerLibraryOptions = {}): ServerLibrary {
  if (!root) return { start: () => {}, refresh: () => {} }
  const doc = root.ownerDocument
  const fetchFn: typeof fetch = options.fetchFn ?? ((input, init) => fetch(input, init))

  let started = false
  let generation = 0
  let places: LibraryPlace[] | null = null
  let problem: Exclude<LibraryProblem, 'no-server'> | null = null
  let readAt = 0
  let busy = false
  let headset = false
  let allPlaces = false
  /** Whether the person has opened or closed a Place themselves. Until then the newest one is open. */
  let chosen = false
  let signInNote: string | null = null
  const opened = new Set<string>()
  const allScans = new Set<string>()
  const scansOf = new Map<string, Read<PlaceScans>>()

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text) node.textContent = text
    return node
  }
  /** Fixed geometry from src/ui/icons.ts, never data. */
  const iconSpan = (name: IconName): HTMLSpanElement => {
    const span = element('span', 'server-library-icon')
    span.setAttribute('aria-hidden', 'true')
    span.innerHTML = icon(name)
    return span
  }
  const button = (key: string, label: string, className: string, name: IconName | null, run: () => void): HTMLButtonElement => {
    const node = element('button', className)
    node.type = 'button'
    node.dataset['key'] = key
    if (name) node.append(iconSpan(name))
    node.append(element('span', '', label))
    node.addEventListener('click', run)
    return node
  }
  const link = (key: string, label: string, className: string, name: IconName, href: string, spoken = ''): HTMLAnchorElement => {
    const node = element('a', className)
    node.href = href
    node.dataset['key'] = key
    if (spoken) node.setAttribute('aria-label', spoken)
    node.append(iconSpan(name), element('span', '', label))
    return node
  }

  const head = element('div', 'server-library-head')
  const headings = element('div', 'server-library-headings')
  const title = element('h2', 'server-library-title', 'Scans on your server')
  title.id = 'server-library-title'
  const status = element('p', 'server-library-status')
  status.setAttribute('role', 'status')
  headings.append(title, status)
  const again = element('button', 'server-library-refresh')
  again.type = 'button'
  again.setAttribute('aria-label', 'Refresh the list')
  again.append(iconSpan('refresh'))
  // Marked busy, not disabled: a disabled button drops the keyboard's place.
  again.addEventListener('click', () => { if (!busy) void load() })
  head.append(iconSpan('cloud'), headings, again)
  const body = element('div', 'server-library-body')
  root.setAttribute('aria-labelledby', title.id)
  root.replaceChildren(head, body)

  function signInControl(): HTMLElement {
    if (!isNativeShell()) {
      return link('sign-in', 'Sign in', 'server-library-action is-primary', 'link', apiUrl(signInHref(doc.defaultView?.location.search)), 'Sign in with Companion Account')
    }
    // An app signs in through the system browser; main.ts calls refresh() when it comes back.
    return button('sign-in', 'Sign in', 'server-library-action is-primary', 'link', () => {
      signInNote = null
      void beginShellSignIn().catch(() => {
        signInNote = SIGN_IN_FAILED
        render()
      })
    })
  }

  function notice(key: string, kind: Exclude<LibraryProblem, 'no-server'>, retry: () => void, stale = false): HTMLElement {
    const copy = problemCopy(kind, doc.defaultView?.navigator.onLine === false)
    const box = element('div', 'server-library-notice')
    box.dataset['problem'] = kind
    const text = element('p', '', stale ? `${copy.long} Showing the list read earlier.` : copy.long)
    box.append(iconSpan(kind === 'sign-in' ? 'info' : 'warning'), text)
    if (copy.action === 'sign-in') {
      box.append(signInControl())
      if (signInNote) box.append(element('p', 'server-library-failed', signInNote))
    } else if (copy.action === 'retry') {
      box.append(button(key, 'Try again', 'server-library-action', 'refresh', retry))
    }
    return box
  }

  function scanRow(scan: LibraryScan, readOnly: boolean): HTMLLIElement {
    const row = element('li', 'server-library-scan')
    row.append(element('strong', 'server-library-scan-name', scan.name))
    const when = scanLine(scan)
    if (when) row.append(element('span', 'server-library-meta', when))

    const chips = element('div', 'server-library-chips')
    chips.append(statusChip(doc, scan.verdict.state, scan.verdict.label, scan.verdict.detail))
    if (scan.processing) chips.append(statusChip(doc, scan.processing.tone, scan.processing.label, scan.processing.detail))
    row.append(chips)
    // A title is only for a pointer that can hover: what is wrong is also written out.
    const why = scan.processing?.tone === 'problem' ? scan.processing.detail
      : scan.verdict.state === 'check' || scan.verdict.state === 'problem' ? scan.verdict.detail : ''
    if (why) row.append(element('p', 'server-library-why', why))

    const actions = element('div', 'server-library-actions')
    if (scan.hasModel) {
      actions.append(link(`view:${scan.scanId}`, 'View 3D', 'server-library-action is-primary', 'eye', editorPath(editorSearch(scan, scan.scanId)), `View 3D: ${scan.name}`))
      if (!readOnly) actions.append(link(`edit:${scan.scanId}`, 'Edit', 'server-library-action', 'pencil', editorPath(editorSearch(scan, scan.scanId, true)), `Edit: ${scan.name}`))
    } else {
      actions.append(link(`edit:${scan.scanId}`, 'Open in editor', 'server-library-action', 'pencil', editorPath(editorSearch(scan, scan.scanId)), `Open in editor: ${scan.name}`))
    }
    row.append(actions)
    return row
  }

  function fillPanel(panel: HTMLElement, place: LibraryPlace): void {
    const read = scansOf.get(place.projectId)
    if (!read) {
      panel.replaceChildren(element('p', 'server-library-note', 'Loading scans…'))
      return
    }
    if (!read.ok) {
      const kind = read.problem === 'no-server' ? 'server-error' : read.problem
      panel.replaceChildren(notice(`retry:${place.projectId}`, kind, () => { void loadPlace(place.projectId) }))
      return
    }
    const { scans, vrSlug, readOnly = false } = read.value
    const parts: HTMLElement[] = []
    if (readOnly) parts.push(element('p', 'server-library-note', 'Moving and renaming need this Place’s Edit link.'))
    if (headset && vrSlug && !readOnly) {
      parts.push(link(`vr:${place.projectId}`, 'Edit this place in VR', 'server-library-action server-library-vr', 'headset', vrEditorHref(vrSlug), `Edit this place in VR: ${place.name}`))
    }
    if (!scans.length) parts.push(element('p', 'server-library-note', 'No scans to show for this place.'))
    const list = element('ul', 'server-library-scans')
    const shown = allScans.has(place.projectId) ? scans : scans.slice(0, SCANS_SHOWN)
    list.append(...shown.map((scan) => scanRow(scan, readOnly)))
    parts.push(list)
    if (shown.length < scans.length) {
      parts.push(button(`more:${place.projectId}`, `Show all ${plural(scans.length, 'scan')}`, 'server-library-action', 'list', () => {
        allScans.add(place.projectId)
        fillPanel(panel, place)
      }))
    }
    keepFocus(panel, () => panel.replaceChildren(...parts))
  }

  /** Redraw without dropping the keyboard or screen-reader position. */
  function keepFocus(scope: HTMLElement, draw: () => void): void {
    const active = doc.activeElement as HTMLElement | null
    const key = active && scope.contains(active) ? active.dataset['key'] : undefined
    draw()
    if (key) [...scope.querySelectorAll<HTMLElement>('[data-key]')].find((node) => node.dataset['key'] === key)?.focus()
  }

  function placeItem(place: LibraryPlace, index: number): HTMLLIElement {
    const item = element('li', 'server-library-place')
    const toggle = element('button', 'server-library-toggle')
    toggle.type = 'button'
    toggle.dataset['key'] = `place:${place.projectId}`
    const panel = element('div', 'server-library-panel')
    panel.id = `server-library-place-${index}`
    panel.dataset['place'] = place.projectId
    const names = element('span', 'server-library-names')
    names.append(element('span', 'server-library-name', place.name), element('span', 'server-library-meta', placeLine(place)))
    const chevron = element('span', 'server-library-chevron')
    chevron.setAttribute('aria-hidden', 'true')
    toggle.append(iconSpan('pin'), names, chevron)
    toggle.setAttribute('aria-controls', panel.id)
    const show = (open: boolean): void => {
      toggle.setAttribute('aria-expanded', String(open))
      panel.hidden = !open
    }
    show(opened.has(place.projectId))
    if (opened.has(place.projectId)) fillPanel(panel, place)
    toggle.addEventListener('click', () => {
      chosen = true
      const open = !opened.has(place.projectId)
      if (open) opened.add(place.projectId)
      else opened.delete(place.projectId)
      show(open)
      if (!open) return
      fillPanel(panel, place)
      if (!scansOf.get(place.projectId)?.ok) void loadPlace(place.projectId)
    })
    item.append(toggle, panel)
    return item
  }

  function render(): void {
    again.setAttribute('aria-busy', String(busy))
    const summary = busy && !places ? 'Loading…'
      : problem ? problemCopy(problem, doc.defaultView?.navigator.onLine === false).short
        : places ? summaryLine(places) : ''
    // Written only when it changes, so a screen reader is not told the same line again.
    if (status.textContent !== summary) status.textContent = summary
    keepFocus(body, () => {
      const parts: HTMLElement[] = []
      if (problem) parts.push(notice('retry', problem, () => { void load() }, Boolean(places?.length)))
      if (places && !places.length && !problem) parts.push(element('p', 'server-library-note', 'Scans you upload to your server show up here.'))
      if (places?.length) {
        const list = element('ul', 'server-library-places')
        const shown = allPlaces ? places : places.slice(0, PLACES_SHOWN)
        list.append(...shown.map(placeItem))
        parts.push(list)
        if (shown.length < places.length) {
          parts.push(button('all-places', `Show all ${plural(places.length, 'place')}`, 'server-library-action', 'list', () => {
            allPlaces = true
            render()
          }))
        }
      }
      body.replaceChildren(...parts)
    })
  }

  async function loadPlace(projectId: string): Promise<void> {
    const asked = generation
    const place = places?.find((candidate) => candidate.projectId === projectId)
    if (!place) return
    let read = await readPlaceScans(projectId, fetchFn)
    // The list answered and this Place did not: if the list still does, the world's own rules refuse it, not sign-in.
    if (!read.ok && (read.problem === 'sign-in' || read.problem === 'closed') && (await readJson(fetchFn, '/project-locations')).ok) {
      read = { ok: false, problem: 'refused' }
    }
    if (read.ok && read.value.vrSlug && !(await maySave(read.value.vrSlug, fetchFn))) {
      read = { ok: true, value: { ...read.value, readOnly: true } }
    }
    if (asked !== generation) return
    scansOf.set(projectId, read)
    const panel = [...body.querySelectorAll<HTMLElement>('.server-library-panel')].find((node) => node.dataset['place'] === projectId)
    const current = places?.find((candidate) => candidate.projectId === projectId)
    if (panel && current) fillPanel(panel, current)
  }

  async function load(): Promise<void> {
    if (!started) return
    if (appHasNoServer()) {
      root!.hidden = true
      return
    }
    const asked = ++generation
    busy = true
    render()
    const slow = setTimeout(() => { if (asked === generation) root!.hidden = false }, SLOW_AFTER_MS)
    const read = await readPlaces(fetchFn)
    clearTimeout(slow)
    if (asked !== generation) return
    busy = false
    readAt = Date.now()
    if (!read.ok && read.problem === 'no-server') {
      root!.hidden = true
      return
    }
    root!.hidden = false
    if (read.ok) {
      places = read.value
      problem = null
      for (const id of [...scansOf.keys()]) if (!opened.has(id)) scansOf.delete(id)
      // The newest Place is open, so the last scans are one tap away.
      if (!chosen && places.length) {
        opened.clear()
        opened.add(places[0]!.projectId)
      }
    } else {
      problem = read.problem as Exclude<LibraryProblem, 'no-server'>
      // Without a session, what an earlier one could read is not left on the screen.
      if (problem === 'sign-in' || problem === 'closed' || problem === 'refused') {
        places = null
        scansOf.clear()
      }
    }
    render()
    if (read.ok) await Promise.all((places ?? []).filter((place) => opened.has(place.projectId)).map((place) => loadPlace(place.projectId)))
  }

  function reset(): void {
    generation += 1
    places = null
    problem = null
    busy = false
    allPlaces = false
    chosen = false
    signInNote = null
    opened.clear()
    allScans.clear()
    scansOf.clear()
  }

  function listen(): void {
    const view = doc.defaultView
    // The start screen is removed when a scan begins: nothing is read for a list that is gone.
    const stale = (): boolean => root!.isConnected && Date.now() - readAt > STALE_AFTER_MS
    globalThis.addEventListener(SCAN_SERVER_CHANGE_EVENT, () => {
      if (!root!.isConnected) return
      // Another server's Places must not stay on screen while the new one is asked.
      reset()
      root!.hidden = true
      void load()
    })
    view?.addEventListener('online', () => { if (root!.isConnected) void load() })
    view?.addEventListener('pageshow', (event) => { if ((event as PageTransitionEvent).persisted && root!.isConnected) void load() })
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible' && stale()) void load() })
  }

  return {
    start: () => {
      if (started) return
      started = true
      listen()
      void (options.headset ?? headsetBrowser)().then((supported) => {
        headset = supported
        if (supported && places) render()
      })
      void load()
    },
    refresh: () => { void load() },
  }
}
