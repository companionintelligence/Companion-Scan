/**
 * `GET /worlds/:slug/summary.md`: a place, or the room of one of its scans, written out to read (wave 29's 0015, Share >
 * Download > Summary). Each room has when its scans were made and its things, the same ones counted together, with what
 * the scan says of them.
 *
 * Made from the world, its Place's rooms and its inventory rows (server/inventory.ts) on every request: nothing is kept.
 * It holds no position, value or photo.
 */
import type { PlaceArea, ScanManifest } from '../../src/world/types.ts'
import type { InventoryRow } from '../inventory.ts'

export type SummaryScan = Pick<ScanManifest, 'scanId' | 'capturedAt' | 'areaId'>
export type SummaryThing = Pick<InventoryRow, 'label' | 'description' | 'scanId'>

export interface PlaceSummaryInput {
  placeName: string
  areas: readonly PlaceArea[]
  scans: readonly SummaryScan[]
  things: readonly SummaryThing[]
  /** One of the place's scans: only its room is written. */
  scanId?: string | null
}

const NO_ROOM = 'No room'

/** One line of plain words: what a person typed must not start a heading, a list or a link. */
function words(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>#|])/g, '\\$1')
}

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

/** 2026-12-15 16:20 UTC */
function when(capturedAt: string): string | null {
  const ms = Date.parse(capturedAt)
  return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : null
}

interface Room {
  /** The area, or null for the scans with no room. */
  id: string | null
  name: string
  scans: SummaryScan[]
  things: SummaryThing[]
}

/** The rooms in the place's own order, then the scans with no room. A room with no scan is left out. */
function roomsOf(input: PlaceSummaryInput): Room[] {
  // The area that stands for the whole place is no room.
  const areas = input.areas.filter((area) => area.kind !== 'site')
  const known = new Set(areas.map((area) => area.areaId))
  const roomOf = (scan: SummaryScan): string | null => (scan.areaId && known.has(scan.areaId) ? scan.areaId : null)
  const roomOfScan = new Map(input.scans.map((scan) => [scan.scanId, roomOf(scan)]))
  // A name the registry could not serve as text is left out of the Area (`withTextNames`, server/wp-a-projects.ts): its heading is empty.
  return [...areas.map((area) => ({ id: area.areaId as string | null, name: typeof area.name === 'string' ? area.name : '' })), { id: null, name: NO_ROOM }]
    .map(({ id, name }) => ({
      id,
      name,
      scans: input.scans.filter((scan) => roomOfScan.get(scan.scanId) === id),
      things: input.things.filter((thing) => roomOfScan.has(thing.scanId) && roomOfScan.get(thing.scanId) === id),
    }))
    .filter((room) => room.scans.length > 0)
    .filter((room) => !input.scanId || room.scans.some((scan) => scan.scanId === input.scanId))
}

function roomLines(room: Room): string[] {
  const times = room.scans.map((scan) => when(scan.capturedAt ?? '')).filter((at): at is string => at !== null).sort().reverse()
  const lines = [...(times.length ? [`Scanned ${times.join(', ')}.`] : []), `${count(room.things.length, 'thing')}.`]
  const groups = new Map<string, SummaryThing[]>()
  for (const thing of room.things) {
    const key = thing.label.trim().toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), thing])
  }
  const things = [...groups.values()]
    .sort((a, b) => b.length - a.length || a[0]!.label.localeCompare(b[0]!.label))
    .flatMap((group) => {
      const label = words(group[0]!.label)
      const name = label.charAt(0).toUpperCase() + label.slice(1)
      const said = [...new Set(group.map((thing) => words(thing.description ?? '')).filter(Boolean))]
      const title = group.length > 1 ? `${name} (${group.length})` : name
      if (said.length <= 1) return [`- ${title}${said[0] ? `: ${said[0]}` : ''}`]
      return [`- ${title}`, ...said.map((line) => `  - ${line}`)]
    })
  return [lines.join(' '), ...(things.length ? ['', ...things] : [])]
}

/** The document, or null when `scanId` names no scan of the place. */
export function placeSummary(input: PlaceSummaryInput): string | null {
  const rooms = roomsOf(input)
  if (input.scanId) {
    const room = rooms[0]
    if (!room) return null
    return [`# ${words(room.name)}`, '', `A room in ${words(input.placeName)}.`, '', ...roomLines(room), ''].join('\n')
  }
  const things = rooms.reduce((sum, room) => sum + room.things.length, 0)
  const named = rooms.filter((room) => room.id !== null).length
  const head = [`# ${words(input.placeName)}`, '', `${count(named, 'room')}. ${count(things, 'thing')}.`]
  return [...head, ...rooms.flatMap((room) => ['', `## ${words(room.name)}`, '', ...roomLines(room)]), ''].join('\n')
}
