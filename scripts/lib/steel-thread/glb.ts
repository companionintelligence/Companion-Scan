/**
 * The GLB of a synthetic scan, laid out as the scanner's export lays its own (src/export/gltf.ts; the same shape as the
 * test homes in scripts/generate-test-homes.mjs): a room under a floor, a point cloud, the camera path, the floor, and one
 * node per detection whose extras carry its objectId, label, confidence and position. The points are drawn from the
 * room's own surfaces, so they are synthetic too.
 */
import { Document, NodeIO } from '@gltf-transform/core'
import type { Plane, TruthRoom } from '../eval-rooms/format.ts'
import { yawQuat, rotateY, type Vec3 } from '../eval-rooms/geometry.ts'

export interface GlbDetection {
  objectId: string
  label: string
  confidence: number
  center: Vec3
  yaw: number
  size: Vec3
  description: string
}

export interface ScanGlbInput {
  roomId: string
  scanName: string
  sessionId: string
  capturedAt: string
  detections: GlbDetection[]
  points: Float32Array<ArrayBuffer>
  cameraPath: Vec3[]
  floor: { widthM: number; depthM: number }
}

/** Points on the room's walls, floor and ceiling, `count` of them, drawn with `random` (a stream of numbers in [0, 1)). */
export function roomSurfacePoints(truth: TruthRoom, count: number, random: () => number): Float32Array<ArrayBuffer> {
  const surfaces = truth.planes.filter((plane) => plane.kind === 'wall' || plane.kind === 'floor' || plane.kind === 'ceiling')
  if (surfaces.length === 0) throw new Error(`${truth.roomId}: no surface to sample points from`)
  const out = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const plane: Plane = surfaces[Math.min(surfaces.length - 1, Math.floor(random() * surfaces.length))]!
    const u = (random() - 0.5) * plane.size[0]
    const v = (random() - 0.5) * plane.size[1]
    const local: Vec3 = plane.kind === 'wall' ? [u, v, 0] : [u, 0, v]
    const world = rotateY(local, plane.yaw)
    out[i * 3] = plane.center[0] + world[0]
    out[i * 3 + 1] = plane.center[1] + world[1]
    out[i * 3 + 2] = plane.center[2] + world[2]
  }
  return out
}

/** The floor's extent across the room: the bounding box of its floor rectangles' corners, metres. */
export function floorExtent(truth: TruthRoom): { widthM: number; depthM: number } {
  const floors = truth.planes.filter((plane) => plane.kind === 'floor')
  if (floors.length === 0) throw new Error(`${truth.roomId}: the room has no floor plane`)
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const plane of floors) {
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const corner = rotateY([(a! * plane.size[0]) / 2, 0, (b! * plane.size[1]) / 2], plane.yaw)
      minX = Math.min(minX, plane.center[0] + corner[0])
      maxX = Math.max(maxX, plane.center[0] + corner[0])
      minZ = Math.min(minZ, plane.center[2] + corner[2])
      maxZ = Math.max(maxZ, plane.center[2] + corner[2])
    }
  }
  return { widthM: maxX - minX, depthM: maxZ - minZ }
}

const UNIT_CUBE_VERTICES = new Float32Array([
  -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
  -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
])
const UNIT_CUBE_INDICES = new Uint16Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
  1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
])

/** The scan as GLB bytes. Every detection node is named by its objectId, which the sidecar also names. */
export async function buildScanGlb(input: ScanGlbInput): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene('room-scan')
  const provenance = { sessionId: input.sessionId, capturedAt: input.capturedAt }
  const pointCount = input.points.length / 3
  scene.setExtras({
    generator: 'ci-xr-scan-steel-thread',
    version: '2.0',
    capturedAt: input.capturedAt,
    sessionId: input.sessionId,
    scanName: input.scanName,
    floorName: 'Floor_Ground',
    roomName: `Room_${input.roomId}`,
    pointCount,
    detectionCount: input.detections.length,
    floorY: 0,
  })

  const roomNode = doc.createNode(`Room_${input.roomId}`)
    .setExtras({ type: 'room', roomName: `Room_${input.roomId}`, floorName: 'Floor_Ground', ...provenance })
  const floorGroup = doc.createNode('Floor_Ground').setExtras({ type: 'floor', floorName: 'Floor_Ground', ...provenance })
  floorGroup.addChild(roomNode)
  scene.addChild(floorGroup)

  const positions = doc.createAccessor('positions').setType('VEC3').setArray(input.points).setBuffer(buffer)
  roomNode.addChild(doc.createNode('point-cloud')
    .setMesh(doc.createMesh('point-cloud').addPrimitive(doc.createPrimitive().setMode(0).setAttribute('POSITION', positions)))
    .setExtras({ type: 'slam_feature_points', count: pointCount, ...provenance }))

  const path = new Float32Array(input.cameraPath.flat())
  const pathAccessor = doc.createAccessor('path').setType('VEC3').setArray(path).setBuffer(buffer)
  roomNode.addChild(doc.createNode('camera-path')
    .setMesh(doc.createMesh('camera-path').addPrimitive(doc.createPrimitive().setMode(3).setAttribute('POSITION', pathAccessor)))
    .setExtras({ type: 'camera_trajectory', poseCount: input.cameraPath.length, ...provenance }))

  const half = { x: input.floor.widthM / 2, z: input.floor.depthM / 2 }
  const floorVertices = new Float32Array([-half.x, 0, -half.z, half.x, 0, -half.z, half.x, 0, half.z, -half.x, 0, half.z])
  const floorIndices = new Uint16Array([0, 2, 1, 0, 3, 2])
  const floorMaterial = doc.createMaterial('floor-mat').setBaseColorFactor([0.15, 0.19, 0.22, 0.45]).setAlphaMode('BLEND').setDoubleSided(true)
  roomNode.addChild(doc.createNode('floor-plane')
    .setMesh(doc.createMesh('floor-plane').addPrimitive(doc.createPrimitive().setMode(4)
      .setAttribute('POSITION', doc.createAccessor('floor-pos').setType('VEC3').setArray(floorVertices).setBuffer(buffer))
      .setIndices(doc.createAccessor('floor-idx').setType('SCALAR').setArray(floorIndices).setBuffer(buffer))
      .setMaterial(floorMaterial)))
    .setExtras({ objectType: 'estimated_floor', tag: 'floor', y: 0, widthM: input.floor.widthM, depthM: input.floor.depthM, ...provenance }))

  const detectionsNode = doc.createNode('detections').setExtras({ type: 'detections', ...provenance })
  roomNode.addChild(detectionsNode)
  const cubePositions = doc.createAccessor('cube-pos').setType('VEC3').setArray(UNIT_CUBE_VERTICES).setBuffer(buffer)
  const cubeIndices = doc.createAccessor('cube-idx').setType('SCALAR').setArray(UNIT_CUBE_INDICES).setBuffer(buffer)
  const boxMaterial = doc.createMaterial('detection-mat').setBaseColorFactor([0.5, 0.5, 0.5, 0.3]).setAlphaMode('BLEND').setDoubleSided(true)
  for (const detection of input.detections) {
    const primitive = doc.createPrimitive().setMode(4).setAttribute('POSITION', cubePositions).setIndices(cubeIndices).setMaterial(boxMaterial)
    detectionsNode.addChild(doc.createNode(detection.objectId)
      .setMesh(doc.createMesh(detection.objectId).addPrimitive(primitive))
      .setTranslation(detection.center)
      .setRotation(yawQuat(detection.yaw))
      .setScale(detection.size)
      .setExtras({
        objectId: detection.objectId,
        objectType: 'detection',
        label: detection.label,
        tag: detection.label,
        confidence: detection.confidence,
        description: detection.description,
        worldPos: { x: detection.center[0], y: detection.center[1], z: detection.center[2] },
        dimensions: { w: detection.size[0], h: detection.size[1], d: detection.size[2] },
        ...provenance,
        sourceScanIds: [input.sessionId],
      }))
  }

  return new Uint8Array(await new NodeIO().writeBinary(doc))
}
