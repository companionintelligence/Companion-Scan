/**
 * What the Scan server holds, read for the scanner: its Places and their scans, each with the way into the editor
 * (`/viewer.html?project=…&scan=…`, or the headset editor in a VR browser).
 *
 * Nothing new is asked of the server: the Places come from `GET /project-locations` and `GET /worlds`, and a Place's scans
 * from its world (`GET /projects/:id/world`), the same reads the editor makes. A Place's scans are read when it is opened.
 *
 * What is said about a scan comes only from what the server holds (ADR 0005 rule 3). The review verdict is read from the
 * scanner's own capture summary, never from the manifest's `status`, which reads 'ready' for a scan that was never
 * checked. A scan with no model file is not offered as a 3D view.
 *
 * The shaping of the server's answers is pure and tested (tests/unit/node/server_library.test.ts). Home draws what it
 * reads (src/ui/fp/home-screen.ts); the list this file used to draw on the start screen went with it.
 */
import type { ProjectLocationEntry } from '../viewer/geomap.ts'
import { apiCredentials, apiUrl, appHasNoServer, isNativeShell } from '../shared/api-base.ts'
import { jobSkip } from '../shared/capture-review.ts'
import { captureVerdict, type VerdictChip } from '../viewer/scan-health.ts'
import { unassignedWorldWithNewestScan } from '../viewer/world-rules.ts'
import type { EditPatch, PlaceArea, Project, ScanManifest, WorldJob, WorldProject } from '../world/types.ts'
import { aboutScanName, shownScanName } from '../world/scan-name.ts'
import { scanFileNeverMade } from '../project/home-model.ts'
import { canEditPlace, UNASSIGNED_PLACE_ID } from '../project/place-list.ts'
import { readInventory, type InventoryThing } from '../project/room-model.ts'
import { readRoomTiles, type RoomFloor } from '../project/room-plan.ts'
import { loginAsks } from './server-setting.ts'

/** The Place the server files scans under when none was chosen (`DEFAULT_PROJECT` in server/main.ts). */
export const UNASSIGNED_PLACE = UNASSIGNED_PLACE_ID
/** The world that holds scans uploaded with no Place at all. */
const LOOSE_WORLD = 'default'

const TIMEOUT_MS = 10_000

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

/**
 * Home's Edit this place in VR: the headset editor for the place, on a headset's browser and for a place this person
 * can change. Null anywhere else, and for a place shared with them only to look at.
 */
export function placeVrEditor(place: Pick<Project, 'projectId' | 'access'> | null, headset: boolean): string | null {
  return headset && place && canEditPlace(place) ? vrEditorHref(`project-${place.projectId}`) : null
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
 * Why a headset walk has no 3D model, or null when it may have one or its solve gave no reason. A walk too short to solve
 * keeps the file name its model would have had, is marked for a rescan, and its camera solve records why it was skipped.
 */
function unsolvedWalk(scan: ScanManifest, jobs: readonly WorldJob[]): string | null {
  // A walk still processing has no file either (scanFileNeverMade), but nothing says to walk it again.
  if (scan.status !== 'needs-rescan' || !scanFileNeverMade(scan, jobs)) return null
  const why = jobs.flatMap((job) => job.type === 'colmap-poses' ? jobSkip(job)?.reason ?? [] : [])[0]
  return why ? why.charAt(0).toUpperCase() + why.slice(1) : null
}

/**
 * The scans of one world as the list draws them. A world that also holds other Places' scans is narrowed to `projectId`.
 * `areas` are the Place's, so a scan with no name of its own is called by its room (shownScanName, src/world/scan-name.ts).
 */
export function shapeScans(world: unknown, projectId: string, areas: readonly PlaceArea[] | null = null): LibraryScan[] {
  if (!isRecord(world) || !Array.isArray(world['scans'])) return []
  const worldSlug = typeof world['shareSlug'] === 'string' ? world['shareSlug'] : LOOSE_WORLD
  const jobs = Array.isArray(world['jobs']) ? (world['jobs'] as unknown[]).filter(isRecord) as unknown as WorldJob[] : []
  const own = world['projectId'] === projectId
  const patches = Array.isArray(world['editPatches']) ? world['editPatches'] as EditPatch[] : []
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
      name: libraryName(scan, patches, areas),
      capturedAt: typeof scan.capturedAt === 'string' ? scan.capturedAt : null,
      objects,
      verdict: unsolved ? { state: 'problem', label: 'Scan again', detail: unsolved } : captureVerdict(scan.qualitySummary, scan.status),
      processing: processingState(scan.status, forScan),
      hasModel: !scanFileNeverMade(scan, forScan) && scan.status !== 'processing' && scan.status !== 'error',
      worldSlug,
      projectId,
    })
  }
  return scans.sort(newestFirst)
}

/**
 * A scan's name in the list: its own, else its room's (shownScanName). The line under it has the time, so one with
 * neither is an unnamed scan, not its session id or its walk's file name.
 */
function libraryName(scan: ScanManifest, patches: readonly EditPatch[], areas: readonly PlaceArea[] | null): string {
  const named = { ...scan, name: typeof scan.name === 'string' ? scan.name.trim() : '' }
  return shownScanName(named, aboutScanName(named, patches, areas), 'Unnamed scan')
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
  const silent = AbortSignal.timeout(TIMEOUT_MS)
  let res: Response
  try {
    res = await fetchFn(apiUrl(path), { credentials: apiCredentials(), cache: 'no-store', signal: silent })
  } catch {
    // A login in front of the server answers at once, so there is none to ask about where nothing did in all that time.
    return { ok: false, problem: !silent.aborted && await loginAsks(0) ? 'sign-in' : 'offline' }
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

/**
 * A Place's inventory (`GET /worlds/:slug/inventory`, server/inventory.ts): one row per thing its scans saw, with the name a
 * person set, its confidence, whether its spot was found and the keyframes that show it. For the Room page (0011).
 */
export async function readPlaceInventory(projectId: string, fetchFn: typeof fetch = fetch): Promise<InventoryThing[] | null> {
  const read = await readJson(fetchFn, `/worlds/${encodeURIComponent(`project-${projectId}`)}/inventory`)
  return read.ok ? readInventory(read.value) : null
}

/** The address of a scan's first picture (`GET /worlds/:slug/frames/:scanId`): the photo of a room whose size isn't known (0014). */
export async function readFirstFrame(projectId: string, scanId: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  const read = await readJson(fetchFn, `/worlds/${encodeURIComponent(`project-${projectId}`)}/frames/${encodeURIComponent(scanId)}?limit=1`)
  const url = read.ok ? (read.value as { frames?: Array<{ rgbUrl?: unknown }> } | null)?.frames?.[0]?.rgbUrl : null
  return typeof url === 'string' ? url : null
}

/**
 * The floor a scan saw, from its model on the server, for the Room page's rough plan (src/project/room-plan.ts). With
 * `placement` it is where the scan stands in the place, for Home's plan (src/project/home-plan.ts).
 */
export function readScanTiles(filename: string, placement: readonly number[] | null = null, fetchFn: typeof fetch = fetch): Promise<RoomFloor | null> {
  return readRoomTiles(filename, (path) => fetchFn(apiUrl(path), { credentials: apiCredentials() }), placement)
}

/** A Place's world as the server lists it (`GET /projects/:id/world`): its scans, things and jobs, for Home (wave 29). */
export async function readPlaceWorld(projectId: string, fetchFn: typeof fetch = fetch): Promise<Read<WorldProject>> {
  const read = await readJson(fetchFn, `/projects/${encodeURIComponent(projectId)}/world`)
  if (!read.ok) return read
  const world = read.value as Partial<WorldProject> | null
  if (!world || !Array.isArray(world.scans)) return { ok: false, problem: 'server-error' }
  return { ok: true, value: { ...world, things: world.things ?? [], jobs: world.jobs ?? [], editPatches: world.editPatches ?? [] } as WorldProject }
}

/** Where every Place is on the map (`GET /project-locations`), the ones with no location among them. */
export async function readPlaceLocations(fetchFn: typeof fetch = fetch): Promise<Read<ProjectLocationEntry[]>> {
  const read = await readJson(fetchFn, '/project-locations')
  if (!read.ok) return read
  return Array.isArray(read.value) ? { ok: true, value: read.value as ProjectLocationEntry[] } : { ok: false, problem: 'server-error' }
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
