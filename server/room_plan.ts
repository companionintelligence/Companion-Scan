/**
 * The RoomPlan room an upload may carry (R-18 of the 2026-12-02 iOS review, a prototype): on an iPhone with LiDAR, with
 * Room turned on in the scanner's More sheet (off by default), the iOS app takes the room with Apple's RoomPlan as the scan
 * ends and sends it with the scan, as the upload's `roomPlan` part, JSON text beside `file` and `metadata`
 * (src/export/gltf.ts). Its shape is RoomPlanRoom (src/world/types.ts), read by src/world/room-plan.ts.
 *
 * The server keeps it beside the scan as `<base>.roomplan.json`, written before the scan's `.glb` appears
 * (server/world/scan_store.ts), serves it at `GET /scans/<base>.roomplan.json` with the scan's other sidecars, and deletes
 * it with the scan (server/scan_deletion.ts). What it keeps is the room as the reader has it: the fields it knows, nothing
 * else, and no surface that is not well formed.
 *
 * A room that is not kept never costs the scan: the upload is stored as it would be without one, and the reply says why
 * (`roomPlanRejected`). No 4xx, because the page's queue, like public/sw.js, drops a queued upload on most 4xx answers, and
 * that would lose a scan the phone was told is safe.
 *
 * Nothing reads the room yet: the floor plan is still drawn from the scan's planes (server/floor_plan.ts, `sceneGraph` in
 * the sidecar). How it could be: each wall's transform and dimensions give a segment in plan axes (u, v) = (x, −z), as a
 * wall plane does in `floorPlanFromScenePlanes`; a door, window or opening goes on the wall its `parentId` names; and a
 * floor's polygon corners, carried into the room's frame by its transform, give the room's outline. Whether RoomPlan's room
 * replaces the planes for that is the owners' decision, after a run on a phone.
 */
import { readRoomPlanRoom, roomPlanSurfaceCount } from '../src/world/room-plan.ts'

/** The file beside a scan that holds its RoomPlan room. */
export const ROOM_PLAN_SUFFIX = '.roomplan.json'

/**
 * The longest room text the server reads, in characters. A surface is about 600 characters, so this is well over a thousand
 * surfaces, and a room RoomPlan can capture has tens. An adopted bound, not a measured one.
 */
export const ROOM_PLAN_MAX_CHARS = 1_000_000

/** What an upload's room came to: the text to keep with its counts, or why it is not kept. */
export type UploadedRoomPlan =
  | { text: string; surfaces: number; dropped: number }
  | { rejected: string }

/**
 * The room an upload sent in its `roomPlan` part, ready to keep, or why it is not kept. Null when the upload sent none.
 * `part` is what `FormData.get` gave: the page sends a string, and anything else is refused.
 */
export function uploadedRoomPlan(part: unknown): UploadedRoomPlan | null {
  if (part === null || part === undefined) return null
  if (typeof part !== 'string') return { rejected: 'not-text' }
  if (part.length > ROOM_PLAN_MAX_CHARS) return { rejected: 'too-large' }
  let parsed: unknown
  try {
    parsed = JSON.parse(part)
  } catch {
    return { rejected: 'not-json' }
  }
  const read = readRoomPlanRoom(parsed)
  if ('rejected' in read) return { rejected: read.rejected }
  return { text: JSON.stringify(read.room), surfaces: roomPlanSurfaceCount(read.room), dropped: read.dropped }
}
