/**
 * The LiDAR layer's setting. On an iPhone or iPad with a LiDAR scanner, a walk can keep the scanner's own depth points, with the
 * camera's colour at each one, as a layer of the scan's 3D model (src/scene/lidar-cloud.ts collects them; src/export/lidar-gltf.ts
 * writes them into the GLB as the `lidar-points` group; the editor shows them as its Depth layer).
 *
 * It is the person's choice, made on the start screen, because the native plugin is told at the session's start whether to run the
 * scanner's depth at all (`start({ lidar })`, src/ar/native.ts): a switch inside the scan could not change a session already running.
 * On by default since 2026-12-30, by the owner's decision: a scan made without it has no measured depth, and nobody found the switch.
 * Off, the plugin is not asked for depth, no listener is added, nothing is collected and the GLB has the nodes it had before the
 * layer.
 *
 * The points are a denser picture of the room than anything else Scan keeps (the feature cloud is a few hundred thousand points
 * at most and has no colour), and they go wherever the 3D model goes: into the file saved on the phone, and with it to the Scan
 * server when there is one, and into anything the person shares of it. So the choice is asked in those words, and what was kept is
 * said again when the scan is saved (`lidarStopLine`). The words are a proposal: docs/operations/PRIVACY.md, section 10, has the
 * decision open.
 *
 * Kept under LIDAR_LAYER_KEY, `'on'` or `'off'`; on unless it says otherwise. Storage that can't be read may hold an Off, so it
 * reads as off.
 */
import { LIDAR_LAYER_KEY } from '../shared/storage-keys.ts'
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
 * Whether the scanner offers the layer: the scan runs on the native session (`nativeActive`), and the plugin that runs it says this
 * device has a LiDAR scanner (`capabilities().lidar`, which is ARKit's `.sceneDepth` frame semantics being supported). Every other
 * answer, an absent one included, hides it: the web runtimes, Android, and an iPhone or iPad without LiDAR.
 */
export function lidarLayerOffered(capabilities: Pick<NativeARCapabilities, 'supported' | 'lidar'> | null, nativeActive: boolean): boolean {
  return nativeActive && capabilities?.supported === true && capabilities.lidar === true
}

/** Whether to keep the layer: on until the person turns it off. Off when storage cannot be read, as their Off may be in it. */
export function lidarLayerWanted(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  if (!storage) return false
  try {
    const kept = storage.getItem(LIDAR_LAYER_KEY)
    return kept === null || kept === 'on'
  } catch {
    return false
  }
}

/** Keeps the person's choice. Storage that refuses it keeps nothing. */
export function rememberLidarLayer(on: boolean, storage: Pick<Storage, 'setItem'> | null = pageStorage()): void {
  try {
    storage?.setItem(LIDAR_LAYER_KEY, on ? 'on' : 'off')
  } catch (e) {
    console.warn('[lidar] the choice could not be kept', e)
  }
}

/**
 * The line the Finish sheet carries when the walk kept LiDAR points, or null when it kept none (the layer was off, or nothing
 * came): what was kept, and that it is in the 3D model, and where that model goes.
 */
export function lidarStopLine(points: number, where: 'server' | 'phone'): string | null {
  if (!Number.isFinite(points) || points <= 0) return null
  const count = Math.floor(points).toLocaleString('en-US')
  return `LiDAR depth: ${count} ${points === 1 ? 'point' : 'points'}, saved in the 3D model ${where === 'server' ? 'on your server' : 'on this phone'}. Sharing the model shares them.`
}

/** The status shown when the first points arrive, with the layer on and the scanner's depth running: "Tracking" and a second line. */
export const LIDAR_TRACKING_STATUS = 'Tracking\n• LiDAR depth on'
