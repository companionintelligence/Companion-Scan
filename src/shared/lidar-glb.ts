/**
 * What the LiDAR layer looks like in a scan's GLB, in one place: the exporter writes it (src/export/lidar-gltf.ts), the editor
 * finds it (src/viewer/viewer.ts), and the scan audit checks it (scripts/audit-scan-glb.mjs, which reads these names as text, since
 * it is plain JavaScript and cannot import this).
 *
 * The layer is a group `lidar-points` in the room group, beside `point-cloud`, with one THREE.Points child for each tracking epoch the
 * walk had (`lidar-points-e0`, `lidar-points-e1`, …). The epochs are separate nodes because the AR world is not the same one after a
 * tracking discontinuity: the points of two epochs are not in one frame, and a viewer that drew them as one would smear a room across
 * two. A scan that never lost tracking has one child.
 *
 * Each child's attributes:
 *   POSITION   float32 × 3   metres, the AR session's world, as `point-cloud`'s are
 *   COLOR_0    uint8 × 3     normalized: the camera's colour at the point
 *   _CONFIDENCE uint8        normalized: 0 low, 128 medium (0.5), 255 high (1.0)
 * and its node's extras say `type` (below), `epoch` and `count`. **Never a 16-bit custom attribute**: the server's optimize pass
 * (`quantize()` in server/pipeline.ts) rewrites 16-bit custom attributes as normalized 16-bit values, and an epoch of 0 or 1 comes out
 * as 0 or 65535; the epoch is in the node's extras for that reason, and the test that holds the shape through an optimize pass is
 * tests/unit/node/lidar_layer_glb.test.ts.
 *
 * Pure: no three.js, so the viewer, the exporter, the audit and the tests all read the same names.
 */

/** The `extras.type` of the layer's nodes: the group and each of its Points. The editor files a Points node of this type under Depth. */
export const LIDAR_NODE_TYPE = 'lidar_depth_points'

/** The group's name. */
export const LIDAR_GROUP_NAME = 'lidar-points'

/** The name of the Points node of tracking epoch `epoch`. */
export function lidarNodeName(epoch: number): string {
  return `lidar-points-e${epoch}`
}

/** What measured the depth. Only ARKit's scene depth (the LiDAR scanner) is written today. */
export const LIDAR_SOURCE_ID = 'arkit_scene_depth'

/** `scene.extras.lidar` and the upload sidecar's `lidar`: what the layer in the GLB is. Written only for a scan that has one. */
export interface LidarLayerRecord {
  source: typeof LIDAR_SOURCE_ID
  unit: 'm'
  /** The frame the positions are in: the AR session's world, as `point-cloud`'s and the poses are. One frame to an epoch (`epochs`). */
  frame: 'arkit_world'
  /** Where each point's colour came from: the camera image, sampled at the depth pixel's place in it. */
  colour: 'camera_rgb'
  /** How a `_CONFIDENCE` byte reads: the bytes for low, medium and high. */
  confidenceBytes: number[]
  /** Points in all epochs. */
  pointCount: number
  /** The voxel the points were thinned to, in metres: one point to a voxel of this edge, in each epoch. Larger than it began when the walk reached the cap. */
  voxelM: number
  /** How many times the cap made the voxel double. */
  enlargements: number
  /** How many points each epoch holds. */
  epochs: Array<{ epoch: number; count: number }>
  // The rest is what the plugin said it unprojected with, left out when it did not say.
  /** Every Nth depth pixel was read, in both directions. */
  stride?: number
  /** The lowest ARKit confidence kept. */
  confidenceMin?: 'low' | 'medium' | 'high'
  /** The nearest and farthest depth kept, metres. */
  rangeM?: [number, number]
  /** The depth map's size in pixels, as ARKit gave it. */
  depthSize?: [number, number]
}

/** The words for ARKit's three confidence levels. */
export const LIDAR_CONFIDENCE_NAMES = ['low', 'medium', 'high'] as const
