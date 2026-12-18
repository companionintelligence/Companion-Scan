import { planeOutline, pointInPolygon, poseInverseApply, rotateInverse, unitQuat } from '../../src/ar/scene-geometry.ts'
import { readSyncAnchor } from '../../src/shared/room-sync.ts'
import { readQuat, readVec3 } from './sidecar_detections.ts'

/** Native scans only. The generic headset reader permits a near miss at a
 * corner. A phone must still pass the measured floor check used at Finish,
 * including on a plan rebuilt from an older upload. */
export function stalePhoneSync(sidecar: Record<string, unknown>): boolean {
  const g = sidecar.sceneGraph
  if (!g || typeof g !== 'object' || !('syncAnchor' in g)) return false
  const graph = g as Record<string, unknown>
  if (graph.source !== 'arkit' && graph.source !== 'arcore') return false
  const raw = graph.syncAnchor as Record<string, unknown> | null
  const p = readVec3(raw?.position)
  const floor = graph.floorY
  if (!p || typeof floor !== 'number' || !Number.isFinite(floor) || Math.abs(p.y - floor) > 0.08) return true
  const frames = sidecar.frameEpochs as Record<string, unknown> | undefined
  if (frames && frames.currentEpoch !== graph.epoch) return true
  if (!Array.isArray(sidecar.detections) || !sidecar.detections.some((tag) =>
    tag?.origin === 'user' && tag.label === 'Sync point' &&
    tag.worldPos?.x === p.x && tag.worldPos.y === p.y && tag.worldPos.z === p.z)) return true

  // Cast down from 20 cm over the mark in each plane's local coordinates.
  // A plane outline may be omitted from a large sidecar. The measured polygon stays.
  if (!Array.isArray(graph.planes)) return true
  let nearest = 10
  let support: Array<[number, number]> | undefined
  for (const plane of graph.planes.slice(0, 2000)) {
    if (plane?.semanticLabel !== 'floor' || plane.epoch !== graph.epoch) continue
    const position = readVec3(plane.pose?.position)
    const q = readQuat(plane.pose?.rotation)
    const polygon: unknown = plane.polygon
    if (!position || !q || !Array.isArray(polygon) || polygon.length < 3 || polygon.length > 4096 ||
      !polygon.every(v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite))) continue
    const rotation = unitQuat(q)
    const start = poseInverseApply({ position, rotation }, { ...p, y: p.y + 0.2 })
    const down = rotateInverse(rotation, { x: 0, y: -1, z: 0 })
    if (Math.abs(down.y) < 1e-9) continue
    const t = -start.y / down.y
    if (!(t >= 0.1 && t <= nearest)) continue
    const x = start.x + t * down.x, z = start.z + t * down.z
    if (!pointInPolygon(x, z, polygon)) continue
    nearest = t
    support = Math.abs(down.y) < 0.95 || Math.abs(p.y + 0.2 - t - floor) > 0.1
      ? undefined
      : planeOutline({ position, rotation }, polygon).map(([u, , v]) => [u, v])
  }
  return !support || !readSyncAnchor(raw, graph.epoch, floor, [support])
}

/**
 * A tracking reset changes the coordinate system. Keep the archive intact and build a
 * view of just the measured segment containing the user's confirmed floor mark.
 * Never infer a mark from camera counts, a floor estimate or a label on its own.
 */
export function markedPhoneSegment(sidecar: Record<string, unknown>): Record<string, unknown> | null {
  const g = sidecar.sceneGraph as Record<string, unknown> | undefined
  const history = sidecar.frameEpochs as Record<string, unknown> | undefined
  if (!g || (g.source !== 'arkit' && g.source !== 'arcore') || !g.syncAnchor || !Array.isArray(g.planes))
    return null
  const epoch = g.epoch
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0 || history?.currentEpoch !== epoch)
    return null

  const planes = g.planes.slice(0, 2000)
  const earlier = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n < epoch
  if (planes.some(p => p?.epoch !== epoch && !earlier(p?.epoch))) return null
  if (history.floorEpoch != null && history.floorEpoch !== epoch && !earlier(history.floorEpoch)) return null
  if (!(history.mixedEpochs === true || planes.some(p => earlier(p.epoch)) || earlier(history.floorEpoch)))
    return null
  if (stalePhoneSync(sidecar)) return null

  // Aggregated heights, objects and mesh data can outlive the tracking interval
  // they were measured in. Derive the ceiling from the selected planes instead.
  // stalePhoneSync already required a user tag with this exact position.
  const mark = readVec3((g.syncAnchor as Record<string, unknown>).position)
  if (!mark) return null
  return {
    arRunId: sidecar.arRunId,
    walk: { arRunId: (sidecar.walk as Record<string, unknown> | undefined)?.arRunId },
    scaleKind: sidecar.scaleKind,
    sceneGraph: {
      source: g.source,
      epoch,
      floorY: g.floorY,
      syncAnchor: g.syncAnchor,
      planes: planes.filter(p => p.epoch === epoch),
      meshes: [],
      volumes: [],
    },
    detections: [{ label: 'Sync point', origin: 'user', worldPos: mark }],
    frameEpochs: { currentEpoch: epoch, floorEpoch: epoch, mixedEpochs: false },
  }
}
