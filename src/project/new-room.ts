/**
 * A room a walk is saved into before its place has it (docs/factory/29-footprint-redesign/0009).
 *
 * ADR 0001: a room is an area of its place (`PlaceArea`) and adding one is the whole-place write `putPlaceChange` makes.
 * A save can't wait for that write. With no answer from the server the scan would sit in memory until the request gave up.
 * A write that failed lost the name the person typed. So the phone makes the area, its id included. The scan is kept on
 * the phone with it and the outbox adds the room to the place just before it sends the scan (src/capture/scan-outbox.ts).
 * Until then Home draws the room from the rows that wait (`withWaitingRooms`).
 *
 * Node-API-free (ADR 0002): the network comes in as an argument.
 */
import { capturePlaceRequest } from '../shared/api-base.ts'
import { captureDestination, destinationCurrent, placeOwnerHeaders } from '../shared/scan-destination.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import type { PlaceArea, Project } from '../world/types.ts'
import { type PlaceRoom, roomNamed } from '../ui/fp/room-name.ts'
import { browserFrameSyncEnv, fetchWithin, type FrameSyncEnv, readCreatedPlace } from './frame-sync.ts'
import { putPlaceChange } from './place-write.ts'

/** A room to add and the place it goes into. */
export interface NewRoom {
  projectId: string
  area: PlaceArea
}

/** What asking the place for the room came to. `status` is the answer's, 0 when none came. */
export type RoomAnswer =
  /** The place has the room. Its id is another one when the place already had a room of that name. */
  | { kind: 'room'; areaId: string }
  /** The place is gone, or it doesn't take rooms from this account: the scan goes into it with no room. */
  | { kind: 'none' }
  /** The server couldn't be asked: no answer, a sign-in first, or an answer that gave no place. */
  | { kind: 'not-now'; status: number }
  /** The server read the place and failed to write it. */
  | { kind: 'not-written'; status: number }

/** Answers to a write that ask for the same write later. Any other refusal is the place's last word. */
const LATER = [408, 409, 429]

const rooms = (place: Project): PlaceArea[] => (place.areas ?? []).filter((area) => area.kind !== 'site')

/** A room of this name for the place, with an id of the phone's own. */
export function newRoomArea(name: string): PlaceArea {
  return { areaId: `area-${crypto.randomUUID()}`, name, kind: 'room', parentAreaId: null }
}

/** The place with the room under its site. A place that has the room is returned as it is. */
export function withRoom(place: Project, area: PlaceArea): Project {
  const areas = place.areas ?? []
  if (areas.some((one) => one.areaId === area.areaId)) return place
  const site = areas.find((one) => one.kind === 'site')
  return { ...place, areas: [...areas, { ...area, parentAreaId: site?.areaId ?? null }] }
}

/** The place as this phone knows it: with the rooms that go to the server with a scan still on the phone. */
export function withWaitingRooms(place: Project, waiting: readonly NewRoom[]): Project {
  return waiting.filter((room) => room.projectId === place.projectId).reduce((known, room) => withRoom(known, room.area), place)
}

/**
 * The waiting rooms of the place that go into another room of the same name when their scans are sent, by area id: a room
 * of the place, or a waiting room listed before it. `place` is the phone's, with the waiting rooms in it or not. `listed`
 * is the rooms to look in, the place's own by default: Place settings passes the ones the editor's panel lists, which
 * leaves out a floor or a building nobody has scanned. When the scan is sent, `addRoomToPlace` answers with that other
 * room and the scan is filed there, so the place doesn't get a second room of that name. Of two waiting rooms of one
 * name, the first sent is added and the next is filed in it.
 */
export function waitingRoomsNamedTwice(place: Project, waiting: readonly NewRoom[], listed: readonly PlaceRoom[] = rooms(place)): Set<string> {
  const owed = waiting.filter((room) => room.projectId === place.projectId).map((room) => room.area)
  const ids = new Set(owed.map((area) => area.areaId))
  const shown = new Set(listed.map((room) => room.areaId))
  const into: PlaceRoom[] = listed.filter((room) => !ids.has(room.areaId))
  const twice = new Set<string>()
  for (const area of owed) {
    // Several waiting scans can bring the one room. It is looked at once.
    if (twice.has(area.areaId) || into.some((room) => room.areaId === area.areaId)) continue
    if (roomNamed(into, area.name)) twice.add(area.areaId)
    else if (shown.has(area.areaId)) into.push(area)
  }
  return twice
}

/**
 * The room a name saves into, with no request: the place's room of that name, else a waiting one, else a new one. `area` is
 * there when the place may not have the room yet, so the scan has to bring it.
 */
export function roomForSave(place: Project, name: string, waiting: readonly NewRoom[]): { areaId: string; area?: PlaceArea } {
  const owed = waiting.filter((room) => room.projectId === place.projectId).map((room) => room.area)
  const known = roomNamed([...rooms(place), ...owed], name)
  if (!known) {
    const area = newRoomArea(name)
    return { areaId: area.areaId, area }
  }
  const area = owed.find((one) => one.areaId === known.areaId)
  return { areaId: known.areaId, ...(area ? { area } : {}) }
}

/**
 * Adds the room to its place on the server, unless the place has it or has another of its name. Asking twice adds one room:
 * the id is the phone's, so a write whose reply was lost is found by the next ask. Never throws.
 */
export async function addRoomToPlace(room: NewRoom, env: FrameSyncEnv = browserFrameSyncEnv()): Promise<RoomAnswer> {
  const active = capturePlaceRequest()
  const owner = env.bindOwner ? captureDestination() : null
  const current = () => active() && (!owner || destinationCurrent(owner)) && (!env.current || env.current())
  const stale = { kind: 'not-now', status: 0 } as const
  if (!current()) return stale
  const url = env.url(`/projects/${encodeURIComponent(room.projectId)}`)
  const has = (place: Project): string | null =>
    rooms(place).find((area) => area.areaId === room.area.areaId)?.areaId ?? roomNamed(rooms(place), room.area.name)?.areaId ?? null
  try {
    const read = await fetchWithin(env, url, {})
    if (!current()) return stale
    if (read.status === 404) return { kind: 'none' }
    if (!read.ok) return { kind: 'not-now', status: read.status }
    const place = await read.json() as Project
    if (!current() || place.projectId !== room.projectId) return stale
    const there = has(place)
    if (there) return { kind: 'room', areaId: there }
    const response = await putPlaceChange((update) => fetchWithin(env, url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...env.noQueue?.(), ...placeOwnerHeaders(owner) },
      redirect: 'error',
      body: JSON.stringify(update),
    }), place, (base) => (has(base) ? base : withRoom(base, room.area)))
    if (!current() || !response || isQueuedOffline(response)) return stale
    if (response.ok) {
      const saved = await readCreatedPlace(response)
      if (!current()) return stale
      const added = saved.ok ? has(saved.place) : null
      return added ? { kind: 'room', areaId: added } : { kind: 'none' }
    }
    const { status } = response
    if (status === 401) return { kind: 'not-now', status }
    return status >= 500 || LATER.includes(status) ? { kind: 'not-written', status } : { kind: 'none' }
  } catch {
    return { kind: 'not-now', status: 0 }
  }
}
