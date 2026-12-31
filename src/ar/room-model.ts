/**
 * The Room outline setting. With it on, on an iPhone or iPad with LiDAR, saving a room or whole-home walk first keeps the
 * whole scan on the device, and then opens Apple's RoomPlan on the scan's own ARKit session. What it measures (walls, doors,
 * windows, open doorways, floors and furniture) becomes part of the scan's room scene (./room-plan-scene.ts), and goes up as
 * RoomPlan gave it too (the upload's `roomPlan` part, src/export/gltf.ts).
 *
 * On by default, so one scan gives a measured plan, and offered only where the plugin says RoomPlan runs
 * (`capabilities().roomPlan`, which is RoomCaptureSession.isSupported): never on the web, on Android or on a device without
 * LiDAR. Skip on RoomPlan's screen saves the scan without it, and turning the setting off means it is not asked again.
 *
 * Kept under ROOM_MODEL_KEY as `'on'` or `'off'` (docs/factory/23-roomplan-capture/0003-room-scene.md).
 */
import { ROOM_MODEL_KEY } from '../shared/storage-keys.ts'
import type { NativeARCapabilities } from './native-bridge.ts'

/** The page's localStorage, or null where reading it throws (storage turned off). */
function pageStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * Whether the scanner offers Room: the scan runs on the native session (`nativeActive`), and the plugin that runs it says
 * RoomPlan can run here. Every other answer, an absent one included, hides it.
 */
export function roomModelOffered(capabilities: Pick<NativeARCapabilities, 'supported' | 'roomPlan'> | null, nativeActive: boolean): boolean {
  return nativeActive && capabilities?.supported === true && capabilities.roomPlan === true
}

/** Whether to take the room: yes unless the person turned it off. RoomPlan's own screen has Skip. */
export function roomModelWanted(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  try {
    return storage?.getItem(ROOM_MODEL_KEY) !== 'off'
  } catch {
    return true
  }
}

/** Keeps the person's choice. Storage that refuses it keeps nothing, and Room then reads as on. */
export function rememberRoomModel(on: boolean, storage: Pick<Storage, 'setItem'> | null = pageStorage()): void {
  try {
    storage?.setItem(ROOM_MODEL_KEY, on ? 'on' : 'off')
  } catch (e) {
    console.warn('[room] the choice could not be kept', e)
  }
}
