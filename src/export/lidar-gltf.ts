/**
 * The LiDAR layer as GLB nodes: one group, `lidar-points`, with a THREE.Points child for each tracking epoch (src/shared/lidar-glb.ts says
 * what each carries and why). Built by exportToGLB (./gltf.ts) only for a scan that has LiDAR points, so a scan made with the layer off
 * exports exactly the nodes it always has.
 *
 * `lidarSnapshot` reads the cloud once, before anything is built, and the group and the upload's sidecar are both made from that one
 * reading: GLTFExporter yields to the event loop, and a cloud that kept growing meanwhile would otherwise split the file from its record.
 */
import * as THREE from 'three'
import { LIDAR_CONFIDENCE_BYTES, type LidarCloud, type LidarEpochData } from '../scene/lidar-cloud.ts'
import {
  LIDAR_CONFIDENCE_NAMES,
  LIDAR_GROUP_NAME,
  LIDAR_NODE_TYPE,
  LIDAR_SOURCE_ID,
  lidarNodeName,
  type LidarLayerRecord,
} from '../shared/lidar-glb.ts'
import type { ScanProvenance } from '../shared/provenance.ts'

/** The LiDAR points of one export: the points themselves, copied out, and the record that describes them. */
export interface LidarSnapshot {
  /** Every epoch's points, lowest epoch first. */
  epochs: LidarEpochData[]
  /** The total over every epoch: the number the scene extras and the sidecar carry as `lidarPointCount`. */
  count: number
  record: LidarLayerRecord
}

/** The cloud's points as an export reads them, or null for a scan with none: no cloud, or an empty one. */
export function lidarSnapshot(cloud: LidarCloud | null | undefined): LidarSnapshot | null {
  if (!cloud || cloud.count === 0) return null
  const epochs = cloud.toEpochData()
  const count = epochs.reduce((sum, layer) => sum + layer.count, 0)
  if (count === 0) return null
  const named = cloud.source
  const record: LidarLayerRecord = {
    source: LIDAR_SOURCE_ID,
    unit: 'm',
    frame: 'arkit_world',
    colour: 'camera_rgb',
    confidenceBytes: [...LIDAR_CONFIDENCE_BYTES],
    pointCount: count,
    voxelM: cloud.voxelM,
    enlargements: cloud.enlargements,
    epochs: epochs.map((layer) => ({ epoch: layer.epoch, count: layer.count })),
    ...(named
      ? {
          stride: named.stride,
          confidenceMin: LIDAR_CONFIDENCE_NAMES[named.minConfidence] ?? 'medium',
          rangeM: [named.minDepthM, named.maxDepthM] as [number, number],
          depthSize: [named.depthWidth, named.depthHeight] as [number, number],
        }
      : {}),
  }
  return { epochs, count, record }
}

/** ARKit's confidence levels (0, 1, 2) as the normalized bytes the GLB stores. A level past high is high; the cloud refuses those. */
function confidenceBytes(levels: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(levels.length)
  for (let i = 0; i < levels.length; i++) bytes[i] = LIDAR_CONFIDENCE_BYTES[Math.min(levels[i]!, 2)]!
  return bytes
}

/**
 * The `lidar-points` group for a snapshot. Every node carries the scan's provenance stamp, as every other node the exporter writes does
 * (./gltf.ts says why), and the same `roomName` and `floorName` as the nodes beside it.
 */
export function lidarGroup(
  snapshot: LidarSnapshot,
  names: { roomName: string; floorName: string },
  provenance: ScanProvenance,
): THREE.Group {
  const group = new THREE.Group()
  group.name = LIDAR_GROUP_NAME
  group.userData = { type: LIDAR_NODE_TYPE, ...snapshot.record, ...names, ...provenance }
  for (const layer of snapshot.epochs) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(layer.positions, 3))
    // Normalized bytes: glTF reads a byte as byte / 255, which three's exporter writes as `normalized: true`.
    geometry.setAttribute('color', new THREE.BufferAttribute(layer.colors, 3, true))
    // Named `confidence`: three's exporter writes a custom attribute as `_CONFIDENCE`.
    geometry.setAttribute('confidence', new THREE.BufferAttribute(confidenceBytes(layer.confidence), 1, true))
    const material = new THREE.PointsMaterial({ vertexColors: true, size: 0.02, sizeAttenuation: true })
    const points = new THREE.Points(geometry, material)
    points.name = lidarNodeName(layer.epoch)
    points.userData = { type: LIDAR_NODE_TYPE, epoch: layer.epoch, count: layer.count, ...names, ...provenance }
    group.add(points)
  }
  return group
}
