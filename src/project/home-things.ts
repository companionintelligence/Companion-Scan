/**
 * Every thing in a place, by room, and the search that says where one is (A23, docs/factory/29-footprint-redesign/0013).
 *
 * The things are the place's inventory rows (`GET /worlds/:slug/inventory`, server/inventory.ts), as the Room page reads
 * them (`readInventory`, ./room-model.ts). Each is filed in the room of the newest scan that saw it, as Home files scans
 * (`scansInRoom`), and keeps when that scan was captured. A row whose scans are no longer in the place is left out.
 *
 * The phone keeps the place's things as Home last read them (`ThingsCopy`, the `things` store of `'ci-xr-projects'`,
 * ./project-store.ts), so the search answers offline. They are the inventory's rows with the room and the date added:
 * nothing here is a new kind of thing (ADR 0001).
 *
 * DOM-free and Node-API-free (ADR 0002): tests/unit/node/footprint_things.test.ts reads it as Home does.
 */
import type { PlaceArea, Project, ScanManifest, WorldProject } from '../world/types.ts'
import { NO_ROOM_ID } from './home-model.ts'
import { rowObjectId, thingIsUnsure, type InventoryThing, type RoomThing } from './room-model.ts'

/** A thing of the place, with the room it is filed in and when it was last seen. */
export interface HomeThing extends RoomThing {
  /** The room's area id, or NO_ROOM_ID. */
  roomId: string
  /** When the newest scan that saw it was captured (ms), or null when none says. */
  seenAt: number | null
}

/** What the phone keeps of a place's things: the rows as Home last read them, and when. */
export interface ThingsCopy {
  projectId: string
  savedAt: number
  things: HomeThing[]
}

/** The things under one room's header on Things. */
export interface ThingsRoom {
  roomId: string
  things: HomeThing[]
}

/** Things (A23): Check these first, then each room's things in Home's order. */
export interface HomeThingsView {
  /** Finds to check (under 60% sure) and things whose spot wasn't found, as the Room page's Check these. */
  check: HomeThing[]
  rooms: ThingsRoom[]
}

function capturedMs(scan: Pick<ScanManifest, 'capturedAt'>): number | null {
  if (!scan.capturedAt) return null
  const ms = Date.parse(scan.capturedAt)
  return Number.isFinite(ms) ? ms : null
}

function roomAreas(place: Pick<Project, 'areas'> | null): PlaceArea[] {
  return (place?.areas ?? []).filter((area) => area.kind !== 'site')
}

/** The place's things from its inventory, each in the room of the newest scan that saw it. */
export function homeThings(place: Pick<Project, 'areas'>, world: Pick<WorldProject, 'scans'>, inventory: readonly InventoryThing[]): HomeThing[] {
  const areaIds = new Set(roomAreas(place).map((area) => area.areaId))
  const scans = new Map(world.scans.map((scan) => [scan.scanId, scan]))
  const things: HomeThing[] = []
  for (const row of inventory) {
    const seen = row.scanIds.map((id) => scans.get(id)).filter((scan): scan is ScanManifest => scan !== undefined)
    if (seen.length === 0) continue
    const newest = [...seen].sort((a, b) => (capturedMs(b) ?? -Infinity) - (capturedMs(a) ?? -Infinity))[0]!
    const roomId = newest.areaId && areaIds.has(newest.areaId) ? newest.areaId : NO_ROOM_ID
    const objectId = rowObjectId(row.id, row.scanId)
    things.push({
      ...row,
      roomId,
      seenAt: capturedMs(newest),
      objectId,
      filename: objectId ? scans.get(row.scanId)?.filename ?? null : null,
    })
  }
  return things
}

/** Whether a thing goes under Check these: unsure, or its spot wasn't found. */
export function thingToCheck(thing: Pick<InventoryThing, 'positioned' | 'confidence' | 'labelSource'>): boolean {
  return !thing.positioned || thingIsUnsure(thing)
}

/**
 * Things (A23): Check these, then each room that has things in `roomOrder`'s order (Home's rows), with a room not in it
 * last. A room with nothing sure in it has no header.
 */
export function thingsByRoom(things: readonly HomeThing[], roomOrder: readonly string[]): HomeThingsView {
  const check = things.filter(thingToCheck)
  const rooms = new Map<string, HomeThing[]>()
  for (const thing of things) {
    if (thingToCheck(thing)) continue
    const list = rooms.get(thing.roomId)
    if (list) list.push(thing)
    else rooms.set(thing.roomId, [thing])
  }
  const rank = (id: string): number => {
    const at = roomOrder.indexOf(id)
    return at < 0 ? roomOrder.length : at
  }
  const ordered = [...rooms.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([roomId, list]) => ({ roomId, things: list }))
  return { check, rooms: ordered }
}

const WORD_BREAK = /[^\p{L}\p{N}]+/u

/** The words of a search or of a thing's name, lower case, with nothing empty. */
export function searchWords(text: string): string[] {
  return text.toLowerCase().split(WORD_BREAK).filter((word) => word.length > 0)
}

/** The words typed, as the answers' count repeats them: trimmed, with single spaces. */
export function typedWords(query: string): string {
  return query.trim().replace(/\s+/g, ' ')
}

/** Whether every word typed starts a word of the thing's name or its one-line description. */
export function thingMatches(thing: Pick<InventoryThing, 'label' | 'description'>, words: readonly string[]): boolean {
  if (words.length === 0) return false
  const own = searchWords(`${thing.label} ${thing.description ?? ''}`)
  return words.every((word) => own.some((candidate) => candidate.startsWith(word)))
}

/** The search's answers, the most recently seen first. Nothing for a query with no words. */
export function searchThings<T extends HomeThing>(things: readonly T[], query: string): T[] {
  const words = searchWords(query)
  if (words.length === 0) return []
  return things
    .filter((thing) => thingMatches(thing, words))
    .sort((a, b) => (b.seenAt ?? -Infinity) - (a.seenAt ?? -Infinity))
}

/** Reads a stored copy back, keeping only what a copy holds; null for anything else. */
export function readThingsCopy(value: unknown): ThingsCopy | null {
  if (!value || typeof value !== 'object') return null
  const copy = value as Partial<ThingsCopy>
  if (typeof copy.projectId !== 'string' || typeof copy.savedAt !== 'number' || !Array.isArray(copy.things)) return null
  const things = copy.things.filter((thing): thing is HomeThing =>
    Boolean(thing) && typeof thing.id === 'string' && typeof thing.label === 'string' && typeof thing.roomId === 'string'
      && Array.isArray(thing.scanIds))
  return { projectId: copy.projectId, savedAt: copy.savedAt, things }
}
