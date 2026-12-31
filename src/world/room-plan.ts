/**
 * Reading a RoomPlan room (RoomPlanRoom, ./types.ts): the room the iOS app takes with Apple's RoomPlan right after a walk.
 *
 * The page reads the plugin's answer with it before the room goes up with the scan (src/ar/native.ts), and the server
 * reads the upload's `roomPlan` part with it again before it keeps the room (server/room_plan.ts). Pure and browser-safe
 * (ADR 0002): this file is the contract between the two, and the Swift that writes the room
 * (mobile/ios/App/App/ScanARPlugin+RoomPlan.swift, `roomObject`) writes this shape.
 *
 * It keeps the fields it knows and nothing else, so nothing rides along with a room that this file has not named. A room of
 * another version, or one with more surfaces than the bound, is refused whole. A surface that is not well formed is left out
 * and counted, and the rest of the room is kept.
 */
import type { RoomPlanObject, RoomPlanRoom, RoomPlanSurface } from './types.ts'

/** The version of the room this file reads. A reader refuses one it does not know. */
export const ROOM_PLAN_VERSION = 1

/** The upload's multipart part that carries the room, as JSON text, beside `file` and `metadata` (src/export/gltf.ts). */
export const ROOM_PLAN_PART = 'roomPlan'

/** The surface lists of a room, in the order the Swift writes them. */
export const ROOM_PLAN_KINDS = ['walls', 'doors', 'windows', 'openings', 'floors'] as const

/**
 * The most surfaces of one kind a room may have. RoomPlan advises a room of at most about 186 m² (WWDC 2023, session 10192),
 * which holds tens of walls, not hundreds. An adopted bound, not a measured one.
 */
export const ROOM_PLAN_MAX_SURFACES = 500

/** The most polygon corners one surface may have. An adopted bound, not a measured one. */
export const ROOM_PLAN_MAX_CORNERS = 256

/** The largest coordinate, dimension or matrix entry, in metres: the bound the floor plan puts on a scene (server/floor_plan.ts). */
export const ROOM_PLAN_MAX_COORD_M = 1000

/** What a read gives: the room, with how many surfaces it left out, or why the room is not kept. */
export type RoomPlanRead = { room: RoomPlanRoom; dropped: number } | { rejected: RoomPlanRejection }

/** Why a room is not kept, in words a log line and an upload reply can carry. */
export type RoomPlanRejection = 'not-a-room' | 'unknown-version' | 'not-a-list' | 'too-many-surfaces'

const CONFIDENCES = new Set(['high', 'medium', 'low'])

/** RoomPlan's identifiers are UUIDs. Anything else that is short and plain is kept as it was sent, in lower case. */
const ID = /^[0-9A-Za-z-]{1,64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bounded(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= ROOM_PLAN_MAX_COORD_M
}

function numbers(value: unknown, length: number): number[] | null {
  if (!Array.isArray(value) || value.length !== length || !value.every(bounded)) return null
  return value as number[]
}

function surfaceOf(value: unknown, kind: (typeof ROOM_PLAN_KINDS)[number]): RoomPlanSurface | null {
  if (!isRecord(value)) return null
  const id = typeof value['id'] === 'string' && ID.test(value['id']) ? value['id'].toLowerCase() : null
  const dimensions = numbers(value['dimensions'], 3)
  const transform = numbers(value['transform'], 16)
  const confidence = value['confidence']
  if (!id || !dimensions || dimensions.some((d) => d < 0) || !transform) return null
  if (typeof confidence !== 'string' || !CONFIDENCES.has(confidence)) return null
  const surface: RoomPlanSurface = {
    id,
    dimensions: [dimensions[0]!, dimensions[1]!, dimensions[2]!],
    transform: [...transform],
    confidence: confidence as RoomPlanSurface['confidence'],
  }
  if (value['isOpen'] !== undefined) {
    if (kind !== 'doors' || typeof value['isOpen'] !== 'boolean') return null
    surface.isOpen = value['isOpen']
  }
  if (value['curved'] !== undefined) {
    if (typeof value['curved'] !== 'boolean') return null
    if (value['curved']) surface.curved = true
  }
  if (value['parentId'] !== undefined) {
    if (typeof value['parentId'] !== 'string' || !ID.test(value['parentId'])) return null
    surface.parentId = value['parentId'].toLowerCase()
  }
  if (value['polygonCorners'] !== undefined) {
    const corners = value['polygonCorners']
    if (!Array.isArray(corners) || corners.length > ROOM_PLAN_MAX_CORNERS) return null
    const read = corners.map((corner) => numbers(corner, 3))
    if (read.some((corner) => corner === null)) return null
    surface.polygonCorners = read.map((corner) => [corner![0]!, corner![1]!, corner![2]!])
  }
  return surface
}

function objectOf(value: unknown): RoomPlanObject | null {
  if (!isRecord(value)) return null
  const { id, category, confidence } = value
  const dimensions = numbers(value['dimensions'], 3)
  const transform = numbers(value['transform'], 16)
  if (typeof id !== 'string' || !ID.test(id) || typeof category !== 'string' || !/^[A-Za-z]{1,40}$/.test(category)) return null
  if (!dimensions || dimensions.some((d) => d < 0) || !transform) return null
  if (typeof confidence !== 'string' || !CONFIDENCES.has(confidence)) return null
  return {
    id: id.toLowerCase(),
    category,
    dimensions: [dimensions[0]!, dimensions[1]!, dimensions[2]!],
    transform: [...transform],
    confidence: confidence as RoomPlanObject['confidence'],
  }
}

/** The version of RoomPlan's own data, a whole number, or null. */
function roomPlanVersionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : null
}

/** An iOS version, digits and dots only, or null. */
function osVersionOf(value: unknown): string | null {
  return typeof value === 'string' && /^\d{1,4}(?:\.\d{1,4}){0,3}$/.test(value) ? value : null
}

/** A time a date parser reads, as sent, or null. */
function capturedAtOf(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null
}

/**
 * The room in `value`, as the plugin answers it or as JSON.parse reads the upload's part, with only the fields this file
 * names. `frame` is `scan` only when the room says so: anything else reads as `unverified`.
 */
export function readRoomPlanRoom(value: unknown): RoomPlanRead {
  if (!isRecord(value)) return { rejected: 'not-a-room' }
  if (value['version'] !== ROOM_PLAN_VERSION || value['source'] !== 'roomplan') return { rejected: 'unknown-version' }
  let dropped = 0
  const lists = {} as Record<(typeof ROOM_PLAN_KINDS)[number], RoomPlanSurface[]>
  for (const kind of ROOM_PLAN_KINDS) {
    const sent = value[kind] ?? []
    if (!Array.isArray(sent)) return { rejected: 'not-a-list' }
    if (sent.length > ROOM_PLAN_MAX_SURFACES) return { rejected: 'too-many-surfaces' }
    const kept: RoomPlanSurface[] = []
    for (const entry of sent) {
      const surface = surfaceOf(entry, kind)
      if (surface) kept.push(surface)
      else dropped += 1
    }
    lists[kind] = kept
  }
  const sentObjects = value['objects'] ?? []
  if (!Array.isArray(sentObjects)) return { rejected: 'not-a-list' }
  if (sentObjects.length > ROOM_PLAN_MAX_SURFACES) return { rejected: 'too-many-surfaces' }
  const objects = sentObjects.map(objectOf).filter((object): object is RoomPlanObject => object !== null)
  dropped += sentObjects.length - objects.length
  return {
    room: {
      version: ROOM_PLAN_VERSION,
      source: 'roomplan',
      roomPlanVersion: roomPlanVersionOf(value['roomPlanVersion']),
      osVersion: osVersionOf(value['osVersion']),
      capturedAt: capturedAtOf(value['capturedAt']),
      frame: value['frame'] === 'scan' ? 'scan' : 'unverified',
      ...lists,
      ...(objects.length > 0 ? { objects } : {}),
    },
    dropped,
  }
}

/** How many surfaces a room holds, of every kind. Furniture is not a surface. */
export function roomPlanSurfaceCount(room: RoomPlanRoom): number {
  return ROOM_PLAN_KINDS.reduce((sum, kind) => sum + room[kind].length, 0)
}
