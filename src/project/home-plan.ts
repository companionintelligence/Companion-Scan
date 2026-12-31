/**
 * The plan of a place's rooms on Home and their 48 px footprints (A07, docs/factory/29-footprint-redesign/0009). Each
 * room's floor is worked out from the model of the walk the room stands on, as the Room page works out its own
 * (./room-plan.ts), so nothing more is saved with a room or sent with a walk and every device draws the same plan.
 *
 * A lined-up room is drawn where its walk stands in the place (`replayedScanPlacement`), at one scale with the others.
 * A room that isn't lined up sits apart from the plan and has its footprint alone, in its walk's own frame. A place with
 * one room has nothing to line it up with, so that room is the plan either way. A room made from a video, photos or a
 * tripod has no floor anyone walked and no footprint (0014).
 *
 * DOM-free and Node-API-free (ADR 0002), so tests/unit/node/footprint_home_plan.test.ts reads it as Home does.
 */
import type { FootprintRoom, PlacedRoom } from '../ui/fp/footprint.ts'
import { HOME_COPY } from '../ui/fp/home-copy.ts'
import { placePlanRooms, roomsApart } from '../viewer/room-view-model.ts'
import { replayedScanPlacement } from '../world/scan-hand-placement.ts'
import type { ScanManifest, WorldProject } from '../world/types.ts'
import { fromPictures, scanLinedUp, type HomeModel } from './home-model.ts'
import { thingsOnPlan, type InventoryThing } from './room-model.ts'
import { planRoom, stoodSquare, type RoomFloor } from './room-plan.ts'

/** The walk a room stands on, for Home to read its floor from. */
export interface FloorScan {
  roomId: string
  name: string
  scan: ScanManifest
  /** Where the walk stands in the place, or null to draw it in its own frame. */
  placement: number[] | null
  /** Drawn on the plan. Every walk here is drawn as its room's own footprint. */
  onPlan: boolean
}

/** What Home draws of a place's floors. */
export interface HomeFloors {
  /** The rooms on the plan, where they stand. */
  plan: PlacedRoom[]
  /** The plan is still being read: its frame is kept, with nothing drawn in it yet. */
  reading: boolean
  /** Each room's footprint, by the room's id. */
  rooms: ReadonlyMap<string, FootprintRoom>
}

/** The walks a place's rooms stand on, in Home's order. */
export function floorScans(model: HomeModel, world: Pick<WorldProject, 'scans' | 'editPatches'>): FloorScan[] {
  return model.rooms.flatMap((room) => {
    const scan = room.latestScanId === null ? undefined : world.scans.find((candidate) => candidate.scanId === room.latestScanId)
    if (!scan || fromPictures(scan)) return []
    const linedUp = scanLinedUp(scan, world)
    const placement = linedUp ? replayedScanPlacement(world.editPatches ?? [], scan) : null
    return [{
      roomId: room.id,
      // The place's only room needs no telling apart, so one nobody named has no name on the plan.
      name: room.name ?? (model.rooms.length === 1 ? '' : HOME_COPY.noRoom),
      scan,
      placement: placement?.length === 16 ? placement : null,
      onPlan: linedUp || model.rooms.length === 1,
    }]
  })
}

/** Home's floors from the ones read so far. `things` are the place's, marked on the plan. */
export function homeFloors(
  scans: readonly FloorScan[], tilesOf: (scan: FloorScan) => RoomFloor | null | undefined, things: readonly InventoryThing[], reading: boolean,
): HomeFloors {
  const found = scans.flatMap((scan) => {
    const tiles = tilesOf(scan)
    return tiles ? [{ scan, tiles }] : []
  })
  // The rooms on the plan are turned as one, so they keep their places. A room apart from it stands square by itself.
  const together = found.filter(({ scan }) => scan.onPlan)
  const square = stoodSquare(together.map(({ tiles }) => tiles))
  const read = found.map(({ scan, tiles }) => {
    const stood = scan.onPlan ? square[together.findIndex((one) => one.scan === scan)]! : stoodSquare([tiles])[0]!
    return { scan, tiles: stood, room: planRoom(scan.name, stood, thingsOnPlan(scan.scan, things, scan.placement)) }
  })
  return {
    plan: reading ? [] : roomsApart(placePlanRooms(read.filter(({ scan }) => scan.onPlan).map(({ scan, tiles, room }) => ({
      id: scan.roomId, name: scan.name, tiles, things: [...room.things ?? []],
    })))),
    reading,
    rooms: new Map(read.map(({ scan, room }) => [scan.roomId, room])),
  }
}

/** Models read at a time: a place can have a dozen rooms and the phone may be on a slow connection. */
const READS_AT_ONCE = 3

/** A floor is a walk's where it stands: moved, the walk falls on other tiles. */
const keyOf = (scan: FloorScan): string => `${scan.scan.filename} ${scan.placement?.join(' ') ?? ''}`

/** The floors Home has read. They are kept while the page is open: a walk's model doesn't change where its floor is. */
export class FloorReader {
  private readonly floors = new Map<string, RoomFloor | null>()
  private readonly running = new Set<string>()
  private queue: FloorScan[] = []
  private readonly read: (filename: string, placement: number[] | null) => Promise<RoomFloor | null>
  private readonly changed: () => void

  constructor(read: (filename: string, placement: number[] | null) => Promise<RoomFloor | null>, changed: () => void) {
    this.read = read
    this.changed = changed
  }

  /** The walk's floor, null when its model gave none and undefined while it hasn't been read. */
  of(scan: FloorScan): RoomFloor | null | undefined {
    return this.floors.get(keyOf(scan))
  }

  /**
   * Reads these and drops what was still to be read before, which was another place's. `again` also asks for the ones that
   * gave no floor, which a lost connection does too. They count as read meanwhile.
   */
  want(scans: readonly FloorScan[], again = false): void {
    const asked = new Set<string>()
    this.queue = scans.filter((scan) => {
      const key = keyOf(scan)
      if (asked.has(key) || this.running.has(key)) return false
      asked.add(key)
      const floor = this.floors.get(key)
      return floor === undefined || (again && floor === null)
    })
    this.next()
  }

  private next(): void {
    while (this.running.size < READS_AT_ONCE && this.queue.length > 0) {
      const scan = this.queue.shift()!
      const key = keyOf(scan)
      this.running.add(key)
      void this.read(scan.scan.filename, scan.placement).catch(() => null).then((tiles) => {
        this.running.delete(key)
        this.floors.set(key, tiles)
        this.next()
        this.changed()
      })
    }
  }
}

/** The plan's space round the rooms and how tall it gets, in px: A07 draws four rooms 218 px tall at 20 px a tile. */
export const HOME_PLAN_PAD = 14
const HOME_PLAN_TILE_MAX = 28
/** The same on a tablet, which has the room for a bigger one. */
const HOME_PLAN_TILE_MAX_WIDE = 44
const HOME_PLAN_HEIGHT_MIN = 136
const HOME_PLAN_HEIGHT_SHARE = 0.8
const HOME_PLAN_SCREEN_SHARE = 0.46

/**
 * How tall the plan is drawn at this width: as tall as the rooms need at the width's scale. One small room isn't blown up
 * to the page's width and a long place is held to four fifths of it, where a pinch looks closer. On a tablet it is held
 * to under half of the screen as well, so the lists start on the first screen.
 */
export function homePlanHeight(rooms: readonly PlacedRoom[], width: number, screenHeight = Infinity): number {
  const across = Math.max(...rooms.map((placed) => placed.x + placed.room.cols)) - Math.min(...rooms.map((placed) => placed.x))
  const down = Math.max(...rooms.map((placed) => placed.y + placed.room.rows)) - Math.min(...rooms.map((placed) => placed.y))
  const tile = Math.min(width > 720 ? HOME_PLAN_TILE_MAX_WIDE : HOME_PLAN_TILE_MAX, (width - 2 * HOME_PLAN_PAD) / across)
  const tall = Math.round(down * tile + 2 * HOME_PLAN_PAD)
  return Math.max(HOME_PLAN_HEIGHT_MIN, Math.min(tall, Math.round(width * HOME_PLAN_HEIGHT_SHARE), Math.round(screenHeight * HOME_PLAN_SCREEN_SHARE)))
}

/**
 * The room at a spot of the plan, in tiles from its corner: the one with a tile there, else the one whose sides are round
 * it, for a tap on floor the walk didn't see. Null between the rooms.
 */
export function roomAt(rooms: readonly PlacedRoom[], x: number, y: number): string | null {
  const round = rooms.filter(({ room, x: left, y: top }) => x >= left && y >= top && x < left + room.cols && y < top + room.rows)
  const on = round.find(({ room, x: left, y: top }) => room.tiles[Math.floor(y - top) * room.cols + Math.floor(x - left)] != null)
  return (on ?? round[0])?.room.id ?? null
}
