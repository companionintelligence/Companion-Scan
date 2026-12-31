/**
 * The places Home and the place switcher show, and what the switcher does to them (docs/factory/29-footprint-redesign/
 * 0004): the list, kept on the phone so it reads offline; the scans that have no place; New place; Move.
 *
 * ADR 0001: a place is a `Project`. The list is `GET /projects` through `fetchPlaceList` (./frame-sync.ts), the one reader
 * of it, and each place it returns is written to `ProjectStore` (`'ci-xr-projects'`), whose `listProjects()` is the list
 * when the server can't be asked. `proj-default` is where the server files scans with no place, so it is not a place.
 * New place is today's `POST /projects`; Move is the editor's `PATCH /projects/:id/scans/:scanId`.
 *
 * Node-API-free (ADR 0002): the network and the store come in as arguments.
 */
import { capturePlaceRequest } from '../shared/api-base.ts'
import type { GeoPose, PlaceKind, Project } from '../world/types.ts'
import { fetchPlaceList, type PlaceListFailure, preferHigherRevision, readCreatedPlace, withPendingFrame } from './frame-sync.ts'
import { NEW_PLACE_DEFAULT_TYPE } from './new-place-type.ts'
import { type NewRoom, withWaitingRooms } from './new-room.ts'
import type { ProjectStore } from './project-store.ts'

/** The place the server files scans under when none was chosen (`DEFAULT_PROJECT` in server/main.ts). */
export const UNASSIGNED_PLACE_ID = 'proj-default'

export interface PlaceListing {
  places: Project[]
  /** Read from the phone's copy, because the server couldn't be asked. */
  offline: boolean
  /** Why the server's list couldn't be read, when it couldn't. */
  failure: PlaceListFailure | null
}

type PlaceStore = Pick<ProjectStore, 'listProjects' | 'updateProject' | 'getProject' | 'listPendingFrames'>

/**
 * The places, newest change first, from the server when it answers and from the phone's copy when it doesn't. Each is
 * the place as the scanner works with it, as the place a visit starts on is (`resolveInitialPlace`, ./frame-sync.ts):
 * the frame of the higher revision of the server's copy and the phone's, and a frame calibrated here that hasn't reached
 * the server yet stands in for it (`withPendingFrame`). A room named here that goes to the server with its scan is in it
 * too (`withWaitingRooms`). The phone's copy of the place has neither.
 */
export async function listPlaces(
  store: PlaceStore | null,
  list: () => ReturnType<typeof fetchPlaceList> = fetchPlaceList,
  waitingRooms: () => Promise<readonly NewRoom[]> = async () => [],
): Promise<PlaceListing> {
  // Read before the server's list: the other way round, a room sent in between would be in neither.
  const rooms = await waitingRooms().catch(() => [])
  const read = await list()
  const waiting = store ? await store.listPendingFrames().catch(() => []) : []
  if (read.ok) {
    const listed = read.places.filter((place) => place.projectId !== UNASSIGNED_PLACE_ID)
    const places = await Promise.all(listed.map(async (place) => {
      const mirror = store ? await store.getProject(place.projectId).catch(() => null) : null
      // Kept on the phone, so the switcher can still list it offline. The store stamps what it is given, so it gets a
      // copy: the place keeps the server's updatedAt, which a later write names (TAM-7). A write that fails costs only
      // the offline list.
      await store?.updateProject({ ...place }).catch(() => undefined)
      return withWaitingRooms(withPendingFrame(preferHigherRevision(place, mirror), waiting), rooms)
    }))
    return { places, offline: false, failure: null }
  }
  const kept = store && read.mirroredIds?.size !== 0 ? await store.listProjects().catch(() => [] as Project[]) : []
  return {
    places: kept
      .filter((place) => place.projectId !== UNASSIGNED_PLACE_ID && (!read.mirroredIds || read.mirroredIds.has(place.projectId)))
      .map((place) => withWaitingRooms(withPendingFrame(place, waiting), rooms)),
    offline: true,
    failure: read.failure ?? { status: null },
  }
}

/**
 * Whether this account can change a place and scan into it: its own, or one shared with it to edit. The editor asks it of a
 * link's role too (src/viewer/place-role.ts).
 */
export function canEditPlace(place: Pick<Project, 'access'>): boolean {
  return !place.access || place.access.owned || place.access.role === 'editor' || place.access.role === 'owner'
}

/**
 * The place the kept Place choice (the value under `PLACE_SELECTION_SESSION_KEY`) names when the person picked it in
 * Your places or made it there, and null for one Home opened by itself, a link's, none or one an older build kept. The
 * first run's Start keeps only such a place for its walk (K-766).
 */
export function placeChosenByHand(stored: string | null): string | null {
  if (!stored) return null
  try {
    const kept = JSON.parse(stored) as { projectId?: unknown, chosen?: unknown }
    return kept.chosen === true && typeof kept.projectId === 'string' ? kept.projectId : null
  } catch {
    return null
  }
}

/**
 * The place this phone opens on with none chosen: the one its latest scan is in, else the account's only place. Null
 * when it has several and scanned in none of them, because the list's order says nothing of which one is meant.
 */
export async function placeOfThisPhone(
  store: Pick<ProjectStore, 'listScans'> | null,
  places: readonly Project[],
): Promise<Project | null> {
  const open = places.filter((place) => place.projectId !== UNASSIGNED_PLACE_ID && canEditPlace(place))
  let latest: { place: Project, at: number } | null = null
  for (const place of store ? open : []) {
    const at = (await store!.listScans(place.projectId).catch(() => []))[0]?.capturedAt
    if (at !== undefined && (latest === null || at > latest.at)) latest = { place, at }
  }
  if (latest) return latest.place
  // Not one that someone shared: the person opens that one from Your places.
  const own = open.filter((place) => !place.access || place.access.owned)
  return own.length === 1 ? own[0]! : null
}

export type NewPlaceResult = { ok: true, place: Project } | { ok: false, reason: 'needs-connection' | 'rejected' }

/**
 * Makes a place with a name and what it's used as. It is a building in the place hierarchy (`NEW_PLACE_DEFAULT_TYPE`),
 * as today's form started on. Where the phone has a fix, the place is made there, with the fix's pose and the north of
 * its bearing, as the Place sheet made it; the design asks for no position (A08), so with no fix the place has none.
 * Never queued for later: a queued request would make the place after the person was told it wasn't made.
 */
export async function createPlace(
  name: string,
  kind: PlaceKind,
  send: (body: string) => Promise<Response | null>,
  store: PlaceStore | null,
  geoPose: GeoPose | null = null,
): Promise<NewPlaceResult> {
  const current = capturePlaceRequest()
  if (!current()) return { ok: false, reason: 'needs-connection' }
  const body = { name: name.trim(), placeType: NEW_PLACE_DEFAULT_TYPE, placeKind: kind, ...(geoPose ? { geoPose } : {}) }
  const response = await send(JSON.stringify(body))
  const created = response ? await readCreatedPlace(response) : { ok: false as const, reason: 'needs-connection' as const }
  if (!current()) return { ok: false, reason: 'needs-connection' }
  if (!created.ok) return created
  await store?.updateProject({ ...created.place }).catch(() => undefined)
  return current() ? created : { ok: false, reason: 'needs-connection' }
}

/** Moves each scan into the place, one request each. Answers how many the server took. */
export async function moveScans(
  scanIds: readonly string[],
  projectId: string,
  patch: (path: string) => Promise<Response | null>,
): Promise<number> {
  let moved = 0
  const current = capturePlaceRequest()
  for (const scanId of scanIds) {
    if (!current()) break
    const response = await patch(`/projects/${encodeURIComponent(projectId)}/scans/${encodeURIComponent(scanId)}`)
    if (response?.ok) moved += 1
  }
  return moved
}

/** The kinds New place offers, keyed by the words it shows them with. */
export const PLACE_KIND_BY_WORD: Readonly<Record<string, PlaceKind>> = {
  Home: 'home',
  Workshop: 'workshop',
  Shop: 'shop',
  Rental: 'rental',
  Office: 'office',
  Other: 'other',
}

/** The word a place's type is shown with, or null for a place made before places had one. */
export function typeWord(place: Project): string | null {
  if (!place.placeKind) return null
  return Object.keys(PLACE_KIND_BY_WORD).find((word) => PLACE_KIND_BY_WORD[word] === place.placeKind) ?? null
}

/** Whether this account can delete a place: its own. */
export function canDeletePlace(place: Project): boolean {
  return !place.access || place.access.owned || place.access.role === 'owner'
}

/** Why a place wasn't deleted. */
export type PlaceDeletionProblem = 'needs-connection' | 'has-places' | 'has-scans' | 'pending' | 'refused'

export type PlaceDeletion = { ok: true } | { ok: false, reason: PlaceDeletionProblem }

/**
 * Only the server can tell whether the place is empty. Never issue global scan deletes from a cached world:
 * another device may have moved the scans, or the server may refuse to remove a parent place. Do not retry a
 * destructive request after a conflict. The person must see the new state and confirm again.
 */
export async function deletePlace(
  projectId: string,
  send: (method: 'DELETE', path: string) => Promise<Response | null>,
  pending: () => Promise<boolean>,
): Promise<PlaceDeletion> {
  const current = capturePlaceRequest()
  if (await pending().catch(() => true)) return { ok: false, reason: 'pending' }
  if (!current()) return { ok: false, reason: 'refused' }
  const response = await send('DELETE', `/projects/${encodeURIComponent(projectId)}`)
  if (!response) return { ok: false, reason: 'needs-connection' }
  const body = await response.json().catch(() => null) as { ok?: unknown, childCount?: unknown, scanCount?: unknown } | null
  if (!current()) return { ok: false, reason: 'refused' }
  if (response.status === 200 && body?.ok === true) return { ok: true }
  if (response.status === 409) {
    if (typeof body?.childCount === 'number' && body.childCount > 0) return { ok: false, reason: 'has-places' }
    if (typeof body?.scanCount === 'number' && body.scanCount > 0) return { ok: false, reason: 'has-scans' }
  }
  return { ok: false, reason: 'refused' }
}
