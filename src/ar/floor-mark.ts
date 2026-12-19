import type { SceneCapability } from './provider.ts'
import type { FrameEpochsSidecar } from './frame-epoch.ts'
import type { Vec3, SceneGraphSummary } from '../world/types.ts'
import { castSceneRay, type SceneRayHit } from '../spatial/scene-raycast.ts'
import type { StoredDetection } from '../scene/store.ts'
import { isFiniteVec3 } from './scene-geometry.ts'

/** Use a baseline long enough to compare the direction across phones and headsets. */
export const MIN_SYNC_DISTANCE_M = 0.6

interface Origin {
  position: Vec3
  epoch: number
}

export interface FloorMark extends Origin {
  label: 'Sync point'
  forward: Vec3
}

/** Do not infer an origin from an unlabelled, upward-facing table or a
 * synthetic floor height. Both rays must hit a measured floor. */
export function floorHit(room: SceneGraphSummary, hit: SceneRayHit | null): Origin | null {
  if (!hit || hit.normal.y < 0.95 || !isFiniteVec3(hit.point)) return null
  // A global mesh can win the raycast even where it coincides with a floor
  // plane. Require that same floor polygon directly under the hit, in the
  // same tracking epoch. Do not project furniture onto the floor.
  if (hit.kind === 'mesh' && (!hit.tag || hit.tag === 'floor')) {
    const targetId = hit.targetId
    const epoch = room.meshes.find((m) => m.id === targetId)?.epoch
    if (epoch === undefined) return null
    const planes = room.planes.filter((p) => p.epoch === epoch && p.semanticLabel === 'floor')
    const origin = { ...hit.point, y: hit.point.y + 0.2 }
    const measured = castSceneRay({ ...room, planes, meshes: [], volumes: [] }, origin, { x: 0, y: -1, z: 0 })
    if (!measured || Math.abs(measured.point.y - hit.point.y) > 0.025) return null
    hit = measured
  }
  if (hit.kind !== 'plane' || hit.tag !== 'floor' || hit.normal.y < 0.95) return null
  const plane = room.planes.find((p) => p.id === hit.targetId && p.semanticLabel === 'floor')
  const epoch = plane?.epoch
  if (
    typeof epoch !== 'number' ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    room.floorY === null ||
    !Number.isFinite(room.floorY) ||
    Math.abs(room.floorY - hit.point.y) > 0.1
  )
    return null
  return { epoch, position: { x: hit.point.x, y: room.floorY, z: hit.point.z } }
}

/** Native hit tests can also report furniture, feature points or depth. Require
 * agreement with the actual floor polygon in the same tracking frame. */
export function phoneFloorHit(room: SceneGraphSummary, epoch: number, point: Vec3) {
  if (room.source !== 'arkit' && room.source !== 'arcore') return null
  if (room.floorY === null || !(Math.abs(point.y - room.floorY) <= 0.08)) return null
  const planes = room.planes.filter((p) => p.semanticLabel === 'floor' && p.epoch === epoch)
  const hit = castSceneRay({ ...room, planes, meshes: [], volumes: [] }, { ...point, y: point.y + 0.2 }, { x: 0, y: -1, z: 0 })
  return floorHit(room, hit)
}

export function floorMark(origin: Origin, heading: Origin): FloorMark | null {
  if (origin.epoch !== heading.epoch || Math.abs(origin.position.y - heading.position.y) > 0.1) return null
  const dx = heading.position.x - origin.position.x,
    dz = heading.position.z - origin.position.z
  const length = Math.hypot(dx, dz)
  if (!Number.isFinite(length) || length < MIN_SYNC_DISTANCE_M) return null
  return { ...origin, label: 'Sync point', forward: { x: dx / length, y: 0, z: dz / length } }
}

/** A mark survives XR shutdown for Finish. It can only accompany the same
 * scene and the same saved tag. Removing that tag also removes its direction. */
const marks = new WeakMap<SceneCapability, FloorMark>()
export function rememberFloorMark(scene: SceneCapability, mark: FloorMark): void {
  marks.set(scene, mark)
}
export function forgetFloorMark(scene: SceneCapability): void {
  marks.delete(scene)
}
export function roomWithMark(
  scene: SceneCapability | undefined | null,
  room: SceneGraphSummary,
  detections: readonly StoredDetection[],
  currentEpoch?: number,
): SceneGraphSummary & { syncAnchor?: FloorMark; epoch?: number } {
  return withFloorMark(scene ? marks.get(scene) : undefined, room, detections, currentEpoch)
}

export function withFloorMark(
  a: FloorMark | undefined,
  room: SceneGraphSummary,
  detections: readonly StoredDetection[],
  currentEpoch?: number,
): SceneGraphSummary & { syncAnchor?: FloorMark; epoch?: number } {
  if (!a) return room
  // Save and autosave can run after Finish checked the live floor. Recheck the
  // exact native planes being exported. Keep the editable tag on a stale floor,
  // but never promote it to a directed alignment anchor.
  if (room.source === 'arkit' || room.source === 'arcore') {
    if (currentEpoch !== undefined && a.epoch !== currentEpoch) return room
    if (!phoneFloorHit(room, a.epoch, a.position)) return room
  } else if (!room.planes.some((p) => p.epoch === a.epoch && p.semanticLabel === 'floor')) return room
  if (
    !detections.some(
      (d) =>
        d.origin === 'user' &&
        d.label === a.label &&
        d.worldPos.x === a.position.x &&
        d.worldPos.y === a.position.y &&
        d.worldPos.z === a.position.z,
    )
  )
    return room
  return { ...room, epoch: a.epoch, syncAnchor: a }
}

/** NativeScene.snapshot returns independent plane records. The last photo can take seconds
 * and RoomPlan can end AR, so capture them at Save, alongside the reviewed tag and epoch.
 * Never attach this to a different walk or a replacement tag. */
export interface ReviewedSync {
  scene: SceneCapability
  room: SceneGraphSummary
  mark: FloorMark
  frameEpochs: FrameEpochsSidecar
  key: string
  tag: StoredDetection
}

export function reviewPhoneSync(
  scene: SceneCapability | undefined, frameEpochs: FrameEpochsSidecar,
  detections: ReadonlyMap<string, StoredDetection>, key: string | null,
): ReviewedSync | null {
  if (!scene || !key) return null
  const tag = detections.get(key)
  if (!tag) return null
  const room = scene.snapshot()
  if (room.source !== 'arkit' && room.source !== 'arcore') return null
  const mark = roomWithMark(scene, room, [tag], frameEpochs.currentEpoch).syncAnchor
  if (!mark) return null
  return { scene, room, frameEpochs, key, mark: structuredClone(mark), tag: structuredClone(tag) }
}

export function stillReviewed(review: ReviewedSync, detections: ReadonlyMap<string, StoredDetection>): boolean {
  const tag = detections.get(review.key)
  return !!tag && tag.detectionId === review.tag.detectionId && tag.objectId === review.tag.objectId &&
    tag.arRunId === review.tag.arRunId &&
    !!withFloorMark(review.mark, review.room, [tag], review.frameEpochs.currentEpoch).syncAnchor
}

export class SyncReviewChanged extends Error {
  constructor() { super('Check the sync point before saving this walk.') }
}
