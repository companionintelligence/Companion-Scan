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
import type { GeoPose, PlaceKind, Project } from '../world/types.ts'
import { fetchPlaceList, type PlaceListFailure, preferHigherRevision, readCreatedPlace, withPendingFrame } from './frame-sync.ts'
import { NEW_PLACE_DEFAULT_TYPE } from './new-place-type.ts'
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
 * the server yet stands in for it (`withPendingFrame`).
 */
export async function listPlaces(
  store: PlaceStore | null,
  list: () => ReturnType<typeof fetchPlaceList> = fetchPlaceList,
): Promise<PlaceListing> {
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
      return withPendingFrame(preferHigherRevision(place, mirror), waiting)
    }))
    return { places, offline: false, failure: null }
  }
  const kept = store ? await store.listProjects().catch(() => [] as Project[]) : []
  return {
    places: kept.filter((place) => place.projectId !== UNASSIGNED_PLACE_ID).map((place) => withPendingFrame(place, waiting)),
    offline: true,
    failure: read.failure ?? { status: null },
  }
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
  const body = { name: name.trim(), placeType: NEW_PLACE_DEFAULT_TYPE, placeKind: kind, ...(geoPose ? { geoPose } : {}) }
  const response = await send(JSON.stringify(body))
  const created = response ? await readCreatedPlace(response) : { ok: false as const, reason: 'needs-connection' as const }
  if (!created.ok) return created
  await store?.updateProject({ ...created.place }).catch(() => undefined)
  return created
}

/** Moves each scan into the place, one request each. Answers how many the server took. */
export async function moveScans(
  scanIds: readonly string[],
  projectId: string,
  patch: (path: string) => Promise<Response | null>,
): Promise<number> {
  let moved = 0
  for (const scanId of scanIds) {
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

/** Why a place wasn't deleted. */
export type PlaceDeletionProblem = 'needs-connection' | 'has-places' | 'still-deleting' | 'refused'

export type PlaceDeletion = { ok: true } | { ok: false, reason: PlaceDeletionProblem }

/** How many times the place is asked for again while a scan it held is still being deleted, then how long apart. */
export const DELETE_PLACE_TRIES = 6
export const DELETE_PLACE_WAIT_MS = 2000

/**
 * Deletes a place from the server (Place settings > Delete place, A31). The server refuses a place that holds scans, so
 * its scans go first, one `DELETE /scans/:filename` each, then `DELETE /projects/:id`. A scan is deleted when it
 * answers 200 or 404. One a job is working on answers 202 and goes when the job stops, so the place is asked for again
 * a few times while the server still counts it. Never queued for later, as New place isn't.
 *
 * A scan the server kept (409 after a resave, or any other refusal) stops it there, with the place and its other scans
 * as they are. A place with places inside it is refused by the server until they are taken out of it.
 */
export async function deletePlace(
  projectId: string,
  filenames: readonly string[],
  send: (method: 'DELETE', path: string) => Promise<Response | null>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<PlaceDeletion> {
  let ending = false
  for (const filename of filenames) {
    const response = await send('DELETE', `/scans/${encodeURIComponent(filename)}`)
    if (!response) return { ok: false, reason: 'needs-connection' }
    if (response.status === 202) ending = true
    else if (!response.ok && response.status !== 404) return { ok: false, reason: 'refused' }
  }
  for (let attempt = 1; ; attempt += 1) {
    const response = await send('DELETE', `/projects/${encodeURIComponent(projectId)}`)
    if (!response) return { ok: false, reason: 'needs-connection' }
    // 404: the place is gone already.
    if (response.ok || response.status === 404) return { ok: true }
    if (response.status !== 409) return { ok: false, reason: 'refused' }
    const body = await response.json().catch(() => null) as { childCount?: unknown, scanCount?: unknown } | null
    if (typeof body?.childCount === 'number' && body.childCount > 0) return { ok: false, reason: 'has-places' }
    // A scan count with no scan still ending is a scan the world didn't list: asking again won't change it.
    if (typeof body?.scanCount === 'number' && !ending) return { ok: false, reason: 'refused' }
    // A scan still ending, a map job or scans being handed over: each says to try again in a moment.
    if (attempt >= DELETE_PLACE_TRIES) return { ok: false, reason: 'still-deleting' }
    await wait(DELETE_PLACE_WAIT_MS)
  }
}
