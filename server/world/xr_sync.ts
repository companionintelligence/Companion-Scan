import { planeOutline, polygonArea, rotateInverse, unitQuat } from '../../src/ar/scene-geometry.ts'
import { MIN_SYNC_DISTANCE_M, onFloor, readSyncAnchor } from '../../src/shared/room-sync.ts'
import { readQuat, readVec3 } from './sidecar_detections.ts'

/** Unity's Android XR sidecar shares a scene source with the native Quest room.
 * Only Unity sends both endpoints. Leave the earlier Quest wire format alone.
 * The same check runs on upload and when reopening a saved scan. */
export function xrSyncStatus(sidecar: Record<string, unknown>): 'saved' | 'rejected' | undefined {
  const graph = sidecar.sceneGraph as Record<string, unknown> | null
  if (!graph || typeof graph !== 'object') return
  const paired = Object.hasOwn(graph, 'syncTarget')
  if (!paired && (sidecar.generator !== 'companion-unity-scan' || !Object.hasOwn(graph, 'syncAnchor'))) return
  if (graph.source !== 'meta-openxr') return 'rejected'
  const { epoch, floorY, planes } = graph
  const history = sidecar.frameEpochs as Record<string, unknown> | undefined
  if (
    typeof epoch !== 'number' ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    typeof floorY !== 'number' ||
    !Number.isFinite(floorY) ||
    Math.abs(floorY) > 1000 ||
    !Array.isArray(planes) ||
    planes.length > 2000 ||
    (history != null &&
      (history.currentEpoch !== epoch ||
        history.mixedEpochs === true ||
        (history.floorEpoch != null && history.floorEpoch !== epoch)))
  )
    return 'rejected'

  const a = readVec3((graph.syncAnchor as Record<string, unknown> | null)?.position)
  const b = readVec3(graph.syncTarget)
  if (!a || !b || Math.abs(a.y - floorY) > 0.002 || Math.abs(b.y - floorY) > 0.002) return 'rejected'
  const dx = b.x - a.x,
    dz = b.z - a.z
  const distance = Math.hypot(dx, dz)
  // The exporter rounds each endpoint to seven decimal places.
  if (distance + 2e-7 < MIN_SYNC_DISTANCE_M) return 'rejected'

  // Bound work to the geometry the plan reader can retain. Both points must
  // lie on the same measured contour, as required by the Unity raycast.
  const floors: [number, number][][] = []
  let remaining = 65536
  for (const plane of planes) {
    const polygon = plane?.polygon
    const outline = plane?.outline
    remaining -= Math.max(
      Array.isArray(polygon) ? polygon.length : 0,
      Array.isArray(outline) ? outline.length : 0,
    )
    if (remaining < 0) return 'rejected'
    // MeasuredFloorSync checks the complete room snapshot, including furniture planes.
    if (plane?.epoch !== epoch || plane.source !== graph.source) return 'rejected'
    if (
      plane.semanticLabel !== 'floor' ||
      (plane.boundary !== undefined && plane.boundary !== 'contour') ||
      plane.estimated === true ||
      plane.rawSemanticLabel !== 'FLOOR' ||
      plane.orientation !== 'horizontal'
    )
      continue
    const position = readVec3(plane.pose?.position)
    const q = readQuat(plane.pose?.rotation)
    if (
      !position ||
      Math.abs(position.x) > 1000 ||
      Math.abs(position.z) > 1000 ||
      Math.abs(position.y) > 1000 ||
      Math.abs(position.y - floorY) > 0.0011 ||
      !q ||
      Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.001 ||
      !Array.isArray(polygon) ||
      polygon.length < 3 ||
      polygon.length > 4096 ||
      !polygon.every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)) ||
      polygonArea(polygon) <= 0.0001
    )
      continue
    const rotation = unitQuat(q)
    if (rotateInverse(rotation, { x: 0, y: 1, z: 0 }).y < 0.999) continue
    const world = planeOutline({ position, rotation }, polygon)
    if (
      !world.every(
        ([x, y, z]) =>
          Math.abs(x) <= 1000 && Math.abs(y) <= 1000 && Math.abs(z) <= 1000 && Math.abs(y - floorY) <= 0.021,
      )
    )
      continue
    // The floor-plan reader prefers the precomputed outline. Reject conflicting
    // geometry rather than approving a mark on a different footprint.
    if (
      outline != null &&
      (!Array.isArray(outline) ||
        outline.length !== world.length ||
        world.some(
          (v, i) =>
            !Array.isArray(outline[i]) ||
            outline[i].length !== 3 ||
            v.some(
              (n, j) =>
                !Number.isFinite(outline[i][j]) ||
                Math.abs(outline[i][j]) > 1000 ||
                Math.abs(n - outline[i][j]) > 0.01,
            ),
        ))
    )
      return 'rejected'
    const footprint: [number, number][] = world.map(([x, , z]) => [x, z])
    if (!onFloor(a.x, a.z, footprint, 0.0002) || !onFloor(b.x, b.z, footprint, 0.0002)) continue
    if (outline != null) {
      const retained: [number, number][] = outline.map(([x, , z]: number[]) => [x!, z!])
      if (
        polygonArea(retained) <= 0.0001 ||
        !onFloor(a.x, a.z, retained, 0.0002) ||
        !onFloor(b.x, b.z, retained, 0.0002)
      )
        continue
    }
    floors.push(footprint)
  }
  const mark = readSyncAnchor(graph.syncAnchor, epoch, floorY, floors)
  if (!mark || Math.hypot(dx / distance - mark.forward.x, dz / distance - mark.forward.z) > 0.01)
    return 'rejected'
  return 'saved'
}
