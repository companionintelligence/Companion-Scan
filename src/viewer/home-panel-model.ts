/**
 * What the editor's left panel lists (./home-panel.ts draws it): the place's rooms, the things of a room or of all of them
 * and where each room goes on the small plan.
 *
 * The rooms are Home's (src/project/home-model.ts), with the ones that have no scan yet: Home leaves those out until a walk
 * has been sent. The words are Home's and the Room page's (src/ui/fp/home-copy.ts, room-copy.ts).
 *
 * DOM-free: tests/unit/node/home_panel.test.ts reads it.
 */
import { NO_ROOM_ID, type HomeModel } from '../project/home-model.ts'
import type { RoomPhoto } from '../project/room-model.ts'
import { checkTheseCount, HOME_COPY, roomMeta, scannedWhen } from '../ui/fp/home-copy.ts'
import type { PlacedRoom } from '../ui/fp/footprint.ts'
import { roomMeta as roomHeadLine } from '../ui/fp/room-copy.ts'
import { notSureLine } from '../ui/fp/walk-copy.ts'
import type { PlaceArea, Project } from '../world/types.ts'

export interface PanelRoom {
  id: string
  name: string
  /** Null until its scans are drawn, when their things are known. */
  things: number | null
  scans: number
  scannedAt: number | null
  /** A floor id, NO_FLOOR for unassigned rooms, or null if there is no switch. */
  floor: string | null
  linedUp: boolean
  building: boolean
}

export interface PanelFloor { id: string; name: string }

/** The areas a person walks into, as against what holds them. */
const HOLDS_ROOMS: ReadonlySet<PlaceArea['kind']> = new Set<PlaceArea['kind']>(['site', 'building', 'floor'])

/** Real links are nonempty. This picker value never becomes a saved floor. */
export const NO_FLOOR = ''

/** One choice per occupied level. A room without a known level must not appear on every floor. */
export function placeFloors(place: Pick<Project, 'areas' | 'floors'> | null, scanned: readonly { id: string }[] = []): PanelFloor[] {
  const areas = place?.areas ?? []
  const ids = new Set([...roomAreas(place).map((area) => area.areaId), ...scanned.map((room) => room.id)])
  const byId = new Map(areas.map((area) => [area.areaId, area]))
  const on = new Set([...ids].map((id) => linkedFloor(byId, id)))
  const levels = new Map<string, string>()
  const parents = new Map<string, string>()
  for (const floor of [...(place?.floors ?? [])].sort((a, b) => a.level - b.level)) {
    if (floor.floorId && on.has(floor.floorId)) levels.set(floor.floorId, floor.name)
  }
  for (const area of areas) {
    if (area.kind !== 'floor') continue
    const id = area.floorId || area.areaId
    if (id && on.has(id) && !levels.has(id)) levels.set(id, area.name)
    if (area.parentAreaId) parents.set(id, area.parentAreaId)
  }
  if (!levels.size) return []
  if ([...on].some((id) => !id || !levels.has(id))) levels.set(NO_FLOOR, 'No floor set')
  if (levels.size === 1) return []
  // Identically named levels in different buildings should remain distinguishable, including in Find.
  const floors = [...levels].map(([id, name]) => ({ id, name }))
  const counts = new Map<string, number>()
  for (const { name } of floors) counts.set(name, (counts.get(name) ?? 0) + 1)
  const names = new Set<string>()
  for (const floor of floors) {
    if (floor.id && counts.get(floor.name)! > 1) {
      let parent: string | undefined | null = parents.get(floor.id)
      const seen = new Set<string>()
      while (parent && !seen.has(parent)) {
        seen.add(parent)
        const area = byId.get(parent)
        if (area?.kind === 'building') { floor.name = area.name + ' · ' + floor.name; break }
        parent = area?.parentAreaId
      }
    }
    const base = floor.name
    for (let i = 2; names.has(floor.name); i++) floor.name = base + ' (' + i + ')'
    names.add(floor.name)
  }
  return floors
}

/** A global result or assignment must disambiguate the same room name on two levels. */
export function roomNamesByFloor(rooms: readonly PanelRoom[], floors: readonly PanelFloor[]): Map<string, string> {
  const levels = new Map(floors.map((floor) => [floor.id, floor.name]))
  return new Map(rooms.map((room) => {
    const name = room.floor === null ? null : levels.get(room.floor)
    return [room.id, name ? room.name + ' · ' + name : room.name]
  }))
}

function roomAreas(place: Pick<Project, 'areas'> | null): PlaceArea[] {
  return (place?.areas ?? []).filter((area) => !HOLDS_ROOMS.has(area.kind))
}

/** The floor a room is on: its own link to one, else the nearest area around it that is a floor. */
export function floorOf(place: Pick<Project, 'areas'> | null, roomId: string): string | null {
  return linkedFloor(new Map((place?.areas ?? []).map((area) => [area.areaId, area])), roomId)
}

function linkedFloor(areas: ReadonlyMap<string, PlaceArea>, roomId: string): string | null {
  const seen = new Set<string>()
  for (let area = areas.get(roomId); area && !seen.has(area.areaId); area = area.parentAreaId ? areas.get(area.parentAreaId) : undefined) {
    seen.add(area.areaId)
    if (area.floorId) return area.floorId
    if (area.kind === 'floor') return area.areaId
  }
  return null
}

/**
 * Every room of the place, in Home's order with the ones nobody has scanned where they were added, and the scans with no
 * room last. `things` and `scans` count a room's.
 */
export function panelRooms(
  place: Pick<Project, 'areas' | 'floors'> | null, home: HomeModel,
  count: { things: (roomId: string) => number | null; scans: (roomId: string) => number },
  choices: readonly PanelFloor[] = placeFloors(place, home.rooms),
): PanelRoom[] {
  const byId = new Map((place?.areas ?? []).map((area) => [area.areaId, area]))
  const floors = new Set(choices.map((floor) => floor.id))
  const known = new Map(home.rooms.map((room) => [room.id, room]))
  // With one room there is nothing to line up with.
  const apart = new Set(home.tray.map((room) => room.id))
  const row = (id: string, name: string): PanelRoom => {
    const room = known.get(id)
    const floor = linkedFloor(byId, id)
    return {
      id,
      name,
      things: room?.latestScanId ? count.things(id) : null,
      scans: count.scans(id),
      scannedAt: room?.scannedAt ?? null,
      floor: floor !== null && floors.has(floor) ? floor : floors.has(NO_FLOOR) ? NO_FLOOR : null,
      linedUp: !apart.has(id),
      building: room?.building ?? false,
    }
  }
  const areas = roomAreas(place).map((area) => row(area.areaId, area.name))
  const listed = new Set(areas.map((room) => room.id))
  return [...areas, ...home.rooms.filter((room) => !listed.has(room.id)).map((room) => row(room.id, room.name ?? HOME_COPY.noRoom))]
}

/**
 * How many rooms the panel lists, the scans with no room left out: what Place settings counts, here and on the phone.
 * `leaveOut` names, of the rooms listed, the ones not to count, by id: the phone's waiting rooms that go into another
 * listed room of the same name.
 */
export function panelRoomCount(
  place: Pick<Project, 'areas' | 'floors'> | null, home: HomeModel,
  leaveOut: (listed: readonly { areaId: string; name: string }[]) => ReadonlySet<string> = () => new Set(),
): number {
  const listed = panelRooms(place, home, { things: () => null, scans: () => 0 }).filter((room) => room.id !== NO_ROOM_ID)
  const out = leaveOut(listed.map((room) => ({ areaId: room.id, name: room.name })))
  return listed.filter((room) => !out.has(room.id)).length
}

export const PANEL_COPY = {
  noScan: 'No scan yet.',
  noRooms: 'No rooms yet',
  noRoomsMore: 'Each room you scan joins this plan.',
  noRoomsSeen: 'Each room scanned here joins this plan.',
  scanIt: 'Scan it and its things appear here.',
  notScanned: 'Its things appear here once it is scanned.',
  scan: 'Scan',
  addRoom: 'Add a room',
  sure: 'Sure',
  noNotes: 'No notes yet.',
  noPhotos: 'No photos.',
  /** A room none of whose scans could be drawn, under its name in the list. */
  didntOpen: "Didn't open in 3D.",
} as const

/** Under "No rooms yet": how the plan fills, to somebody who may scan, and what fills it, to a link that can't. */
export function noRoomsLine(canEdit: boolean): string {
  return canEdit ? PANEL_COPY.noRoomsMore : PANEL_COPY.noRoomsSeen
}

/** The note under a room nobody has scanned, said the same two ways. */
export function notScannedLine(canEdit: boolean): string {
  return canEdit ? PANEL_COPY.scanIt : PANEL_COPY.notScanned
}

/** A room's second line in the list: "18 things. Scanned today." A place's only room has none to line up with. */
export function roomRowLine(room: PanelRoom, now: number, only = false): string {
  if (room.scans === 0) return PANEL_COPY.noScan
  return roomMeta(room.things, room.scannedAt === null ? null : scannedWhen(room.scannedAt, now), room.linedUp || only)
}

/** The line under the open room's name: "Scanned today at 21:20. 18 things." */
export function roomHereLine(room: PanelRoom, now: number): string {
  return room.scans === 0 ? PANEL_COPY.noScan : roomHeadLine(room.scannedAt, room.things, now)
}

/** Why the open room's block is beside the plan: "Not lined up with Home's other rooms, so it's shown on its own." */
export function apartLine(place: string): string {
  return `Not lined up with ${place}'s other rooms, so it's shown on its own.`
}

export interface PanelThing {
  id: string
  roomId: string
  name: string
  description: string | null
  confidence: number | null
  unsure: boolean
  photo: RoomPhoto | null
}

export interface ThingGroup {
  title: string | null
  count: string
  things: PanelThing[]
}

/** A thing's second line: what the AI made of it, or that it isn't sure. */
export function thingLine(thing: PanelThing): string {
  return thing.unsure ? notSureLine(thing.confidence ?? 0) : thing.description ?? ''
}

/**
 * The things by group: the ones to check first, for somebody who can answer, then each room's. In one room the rest are
 * under Sure, or under nothing when there is nothing to check.
 */
export function thingGroups(things: readonly PanelThing[], rooms: readonly PanelRoom[], roomId: string | null, canAnswer: boolean): ThingGroup[] {
  const shown = roomId === null ? things : things.filter((thing) => thing.roomId === roomId)
  const checks = canAnswer ? shown.filter((thing) => thing.unsure) : []
  const rest = shown.filter((thing) => !checks.includes(thing))
  const groups: ThingGroup[] = checks.length > 0 ? [{ title: checkTheseCount(checks.length), count: '', things: checks }] : []
  if (roomId !== null) {
    if (rest.length > 0) groups.push({ title: checks.length > 0 ? PANEL_COPY.sure : null, count: '', things: rest })
    return groups
  }
  for (const room of rooms) {
    const own = rest.filter((thing) => thing.roomId === room.id)
    if (own.length > 0) groups.push({ title: room.name, count: String(own.length), things: own })
  }
  return groups
}

/** The gap between blocks on the plan, in tiles. */
const BLOCK_GAP = 1.5

/**
 * Where the rooms go on the panel's plan. The lined-up ones keep their places as one block. Each of the others gets a block
 * of its own after it, in rows, filled so that the drawing is as big as `width` by `height` allows.
 */
export function planBlocks(linedUp: readonly PlacedRoom[], apart: readonly PlacedRoom[], box: { width: number; height: number }): PlacedRoom[] {
  const blocks = [...(linedUp.length > 0 ? [[...linedUp]] : []), ...apart.map((room) => [room])].map((rooms) => {
    const x = Math.min(...rooms.map((room) => room.x))
    const y = Math.min(...rooms.map((room) => room.y))
    return {
      rooms, x, y,
      wide: Math.max(...rooms.map((room) => room.x + room.room.cols)) - x,
      tall: Math.max(...rooms.map((room) => room.y + room.room.rows)) - y,
    }
  })
  if (blocks.length === 0) return []
  const inRows = (most: number): { at: Array<{ x: number; y: number }>; wide: number; tall: number } => {
    const at: Array<{ x: number; y: number }> = []
    let [x, y, row, wide] = [0, 0, 0, 0]
    for (const block of blocks) {
      if (x > 0 && x + block.wide > most) { x = 0; y += row + BLOCK_GAP; row = 0 }
      at.push({ x, y })
      wide = Math.max(wide, x + block.wide)
      row = Math.max(row, block.tall)
      x += block.wide + BLOCK_GAP
    }
    return { at, wide, tall: y + row }
  }
  // Every width at which a row breaks somewhere else.
  const widths = new Set<number>()
  for (let from = 0; from < blocks.length; from += 1) {
    let sum = -BLOCK_GAP
    for (let to = from; to < blocks.length; to += 1) widths.add(sum += blocks[to]!.wide + BLOCK_GAP)
  }
  let best = inRows(Infinity)
  const size = (layout: { wide: number; tall: number }): number => Math.min(box.width / layout.wide, box.height / layout.tall)
  for (const most of widths) {
    const layout = inRows(most + 1e-6)
    if (size(layout) > size(best) + 1e-9) best = layout
  }
  return blocks.flatMap((block, index) => block.rooms.map((room) => ({ ...room, x: room.x - block.x + best.at[index]!.x, y: room.y - block.y + best.at[index]!.y })))
}
