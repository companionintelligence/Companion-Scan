/**
 * The cloud a splat starts from when the phone measured the room itself: a session's registered depth maps, fused in the
 * scan frame (server/layers/lidar_layer.ts), as the coloured PLY the trainers read (`sparse_pc.ply`).
 *
 * A session trained on its own capture poses had no cloud to start from, because COLMAP's and LingBot-Map's are in frames of
 * their own, so the trainer began with random points and had to find every wall, a plain one with nothing to match included.
 * This cloud is in the same frame as those poses, in metres. It is only a start: the training moves, adds and removes points.
 *
 * Coarser than the LiDAR layer, and from fewer frames: a start needs the surfaces, not the detail, and each frame read for its
 * colour is a JPEG decoded on the server's one thread.
 */
import { pointsToPly } from '../colmap/colmap_model.ts'
import type { KeyframeRecord } from '../splat/splat_train_dataset.ts'
import { depthRecordOf, FULL_CONFIDENCE_VIEWS, fuseRegisteredDepth, hasUsablePose, type LidarLayerOptions } from './lidar_layer.ts'
import { linearToSrgb } from './splat_layer.ts'

const SEED_VOXEL_M = 0.03
const SEED_MIN_RANGE_M = 0.1
/** Less than the layer's 6 m: a phone's LiDAR reaches about 5, and a wrong start is worse than none. */
const SEED_MAX_RANGE_M = 5
/** Frames read, spread evenly over the walk. */
const SEED_MAX_FRAMES = 150
/** Points written, spread evenly over the cloud. About 100 m² of surface at the cell above is 110,000. */
const SEED_MAX_POINTS = 200_000
/** Fewer than this says nothing of a room, and a random start covers more of it. */
export const SEED_MIN_POINTS = 500

export interface DepthSeed {
  ply: Uint8Array<ArrayBuffer>
  points: number
  /** The keyframes whose depth is in it. */
  keyframes: number
}

function evenly<T>(items: readonly T[], most: number): T[] {
  if (items.length <= most) return [...items]
  return Array.from({ length: most }, (_, i) => items[Math.floor(i * items.length / most)]!)
}

/** Whether a record's depth can be placed by its own pose: a phone's grid registered to its picture, or a measured map. */
export function hasPlaceableDepth(record: KeyframeRecord): boolean {
  const depth = depthRecordOf(record)
  return depth !== null && hasUsablePose(record) && (depth['kind'] === 'z' || depth['registration'] === 'color-frame')
}

/** The seed from `records`, which must be of one stretch of tracking, or null when there is not enough to start from. */
export async function depthSeed(
  sessionDir: string,
  records: readonly KeyframeRecord[],
  decode?: LidarLayerOptions['_decodeImage'],
): Promise<DepthSeed | null> {
  const chosen = evenly(records.filter(hasPlaceableDepth), SEED_MAX_FRAMES)
  if (chosen.length === 0) return null
  const { cloud, used } = await fuseRegisteredDepth(
    { sessionDir, ...(decode ? { _decodeImage: decode } : {}) },
    chosen,
    { voxelM: SEED_VOXEL_M, minRangeM: SEED_MIN_RANGE_M, maxRangeM: SEED_MAX_RANGE_M },
  )
  const all = Array.from({ length: cloud.positions.length / 3 }, (_, i) => i)
  // A cell only one frame saw is often the smear between a near edge and the wall behind it. They go, unless the walk saw
  // most of the room once.
  const twice = all.filter((i) => cloud.confidence[i]! > Math.round(255 / FULL_CONFIDENCE_VIEWS))
  const kept = evenly(twice.length * 2 >= all.length ? twice : all, SEED_MAX_POINTS)
  if (kept.length < SEED_MIN_POINTS) return null
  const byte = (value: number): number => Math.round(Math.min(1, Math.max(0, linearToSrgb(value))) * 255)
  const ply = pointsToPly(kept.map((i) => ({
    xyz: [cloud.positions[i * 3]!, cloud.positions[i * 3 + 1]!, cloud.positions[i * 3 + 2]!],
    rgb: [byte(cloud.colors[i * 3]!), byte(cloud.colors[i * 3 + 1]!), byte(cloud.colors[i * 3 + 2]!)],
  })))
  return { ply, points: kept.length, keyframes: used }
}
