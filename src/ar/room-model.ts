/**
 * The Room setting: R-18 of the 2026-12-02 iOS review, a prototype. With Room on, on an iPhone with LiDAR, Stop opens Apple's
 * RoomPlan on the scan's own ARKit session before the scan is saved, and the room it takes (walls, doors, windows, openings
 * and floors) goes up with the scan (NativeARProvider.captureRoom, src/ar/native.ts; the upload's `roomPlan` part,
 * src/export/gltf.ts).
 *
 * Off by default, and offered only where the plugin says RoomPlan runs (`capabilities().roomPlan`, which is
 * RoomCaptureSession.isSupported): the button stays hidden on the web, on Android and on an iPhone without LiDAR. A scan
 * made with Room off, or where it is not offered, is the scan it always was.
 *
 * Kept under ROOM_MODEL_KEY, the name wave 23's plan gives the room-model setting
 * (docs/factory/23-roomplan-capture/0003-room-scene.md). That plan has it on unless it says `'off'`; this prototype has it
 * on only when it says `'on'`. Both write the same two values, so a choice made now reads the same then. Which default
 * ships is the owners' decision.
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

/** Whether the person turned Room on. Off when they have not chosen, and when storage cannot be read. */
export function roomModelWanted(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  try {
    return storage?.getItem(ROOM_MODEL_KEY) === 'on'
  } catch {
    return false
  }
}

/** Keeps the person's choice. Storage that refuses it keeps nothing, and Room then reads as off. */
export function rememberRoomModel(on: boolean, storage: Pick<Storage, 'setItem'> | null = pageStorage()): void {
  try {
    storage?.setItem(ROOM_MODEL_KEY, on ? 'on' : 'off')
  } catch (e) {
    console.warn('[room] the choice could not be kept', e)
  }
}
