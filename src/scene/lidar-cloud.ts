import { samplePositions, spansWithinEpoch } from './point-span.ts'

/**
 * LidarCloud: the raw LiDAR depth points of one scan, kept as a layer of their own.
 *
 * On an iPhone or iPad with a LiDAR scanner, the iOS app's ScanAR plugin turns ARKit's scene depth (the
 * distances the scanner measured, not a model's guess) into points in the AR world, each with the colour the
 * camera saw there, a couple of times a second (`mobile/ios/App/App/ScanARPlugin+Lidar.swift`). This is
 * where they gather until the scan is exported, when `src/export/gltf.ts` writes them into the GLB as the
 * `lidar-points` group.
 *
 * This is not the SLAM feature cloud (`./pointcloud.ts`). That one is sparse, keeps a 5 cm grid, is coloured
 * by height and is what the floor fit and the quality verdict read. The two never mix: a scan made with the
 * LiDAR layer off has no LidarCloud content and exports exactly the nodes it always has.
 *
 * What it keeps, and how it stays bounded:
 *
 *  - One point per voxel. The grid starts at {@link LIDAR_VOXEL_M} (2 cm); the first point to reach a voxel
 *    keeps it, and later ones are dropped as duplicates. The cell is a plain number (17 bits an axis, so
 *    about 1.3 km each way at 2 cm), not a string: this runs on a phone, up to a million points deep.
 *  - Points of different frame epochs (`src/ar/frame-epoch.ts`) never share a voxel, and are kept in
 *    separate layers. After a tracking discontinuity the AR world is not the one it was, so two epochs'
 *    coordinates are not one frame, and the export writes one Points node for each.
 *  - A hard cap, {@link LIDAR_MAX_POINTS}. When a new point would pass it, the voxel doubles, the points
 *    already held are re-gridded at the coarser size (the first of each cell stays) and the walk goes on
 *    thinner, rather than the phone running out of memory or the scan stopping. Each doubling is counted
 *    (`enlargements`) and the final size is `voxelM`, and the export says both.
 *
 * Memory at the cap is about 33 MB: per point 12 bytes of position, 3 of colour, 1 of confidence and 8 of
 * voxel key, and the lookup table. Growth doubles the typed arrays, so one growth briefly holds the old
 * and the new together.
 *
 * Pure: no DOM, no three.js, so Node tests every branch (`tests/unit/node/lidar_cloud.test.ts`).
 */

/** The edge of the voxel the cloud starts at, in metres. */
export const LIDAR_VOXEL_M = 0.02

/** The most points the cloud holds. Past it the voxel grows instead of the cloud. */
export const LIDAR_MAX_POINTS = 1_000_000

/**
 * ARKit's confidence levels, as the plugin sends them: 0 low, 1 medium, 2 high. The plugin keeps medium and
 * above by default, so a 0 is only seen if that floor is ever lowered.
 */
export const LIDAR_CONFIDENCE_HIGH = 2

/**
 * How a confidence level is written into the GLB: a normalized unsigned byte, 0 for low, 0.5 for medium, 1
 * for high. glTF reads a normalized byte as byte / 255, so this is the one place the three are tied to it.
 */
export const LIDAR_CONFIDENCE_BYTES: readonly [number, number, number] = [0, 128, 255]

/** What the plugin said it unprojected with. All fields come from the plugin's own constants, not from here. */
export interface LidarSource {
  /** Every Nth depth pixel was read, in both directions. */
  stride: number
  /** The lowest ARKit confidence level kept: 0 low, 1 medium, 2 high. */
  minConfidence: number
  /** The nearest and farthest depth kept, in metres. */
  minDepthM: number
  maxDepthM: number
  /** The size of the depth map the plugin read, which the code only ever stated in a comment. */
  depthWidth: number
  depthHeight: number
}

/** One batch of points as the plugin sends them, decoded: parallel arrays, one entry per point. */
export interface LidarBatch {
  /** x, y, z of each point, in metres, in the AR session's world frame: three numbers a point. */
  xyz: Float32Array
  /** r, g, b of each point, 0 to 255: three bytes a point. */
  rgb: Uint8Array
  /** ARKit's confidence in each point: 0 low, 1 medium, 2 high. */
  confidence: Uint8Array
  /** The plugin's settings for this batch. The cloud keeps the latest it was given. */
  source?: LidarSource
}

/** One epoch's points, copied out for the export. */
export interface LidarEpochData {
  epoch: number
  count: number
  /** x, y, z a point, metres, in the world frame of this epoch. */
  positions: Float32Array
  /** r, g, b a point. */
  colors: Uint8Array
  /** 0 low, 1 medium, 2 high; one a point. */
  confidence: Uint8Array
}

// ── The voxel key ───────────────────────────────────────────────────────────

/** 17 bits an axis: three of them are 51 bits, which a double holds exactly. */
const CELL_RANGE = 131072
const CELL_OFFSET = CELL_RANGE / 2
const TWO_POW_32 = 4294967296

/** The voxel can double this many times: 2 cm up to 1.28 m. Past that the cloud refuses new points instead. */
const MAX_ENLARGEMENTS = 6

/** After the cap is reached, the voxel grows until the cloud is this share of it, so the next tick does not do it again. */
const THIN_TO_SHARE = 0.75

/**
 * The voxel a point is in, as one number, or -1 when it is outside the 17-bit range of any axis. The same
 * point always gives the same number, and two points in one voxel give the same one. NaN gives -1.
 */
function cellKey(x: number, y: number, z: number, voxelM: number): number {
  const ix = Math.floor(x / voxelM) + CELL_OFFSET
  const iy = Math.floor(y / voxelM) + CELL_OFFSET
  const iz = Math.floor(z / voxelM) + CELL_OFFSET
  if (!(ix >= 0 && ix < CELL_RANGE && iy >= 0 && iy < CELL_RANGE && iz >= 0 && iz < CELL_RANGE)) return -1
  return (ix * CELL_RANGE + iy) * CELL_RANGE + iz
}

/** A 32-bit mix of a key, for the open-addressing table. Both halves of the 51 bits matter. */
function hashKey(key: number): number {
  const hi = Math.floor(key / TWO_POW_32)
  const lo = key - hi * TWO_POW_32
  let h = Math.imul(lo | 0, 0x9e3779b1) ^ Math.imul(hi | 0, 0x85ebca6b)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  return h
}

/** The epoch a point is filed under: a whole number, 0 or more. Anything else is epoch 0. */
function normalizedEpoch(epoch: number): number {
  return Number.isFinite(epoch) && epoch > 0 ? Math.floor(epoch) : 0
}

// ── One epoch's points ──────────────────────────────────────────────────────

const INITIAL_CAPACITY = 1024

/**
 * The points of one epoch, in the order they arrived, with an open-addressing table from voxel key to point.
 * The table holds point index + 1 (0 is an empty slot), has twice as many slots as the arrays have room
 * for points, and never deletes: a re-grid rebuilds it.
 */
class EpochLayer {
  count = 0
  private capacity = 0
  private xyz = new Float32Array(0)
  private rgb = new Uint8Array(0)
  private conf = new Uint8Array(0)
  private keys = new Float64Array(0)
  private table = new Int32Array(0)
  private mask = 0

  constructor() {
    this.resize(INITIAL_CAPACITY)
  }

  previewPositions(): Float32Array {
    return samplePositions(this.xyz, this.count)
  }

  hasSpan(metres: number): boolean {
    return spansWithinEpoch(this.xyz, this.count, metres)
  }

  /** The index of the point in the voxel `key`, or -1 for none. */
  indexOf(key: number): number {
    let slot = hashKey(key) & this.mask
    for (;;) {
      const entry = this.table[slot]!
      if (entry === 0) return -1
      if (this.keys[entry - 1] === key) return entry - 1
      slot = (slot + 1) & this.mask
    }
  }

  /** Adds a point whose voxel `key` is not held. */
  push(x: number, y: number, z: number, r: number, g: number, b: number, confidence: number, key: number): void {
    if (this.count === this.capacity) this.resize(this.capacity * 2)
    const i = this.count++
    this.write(i, x, y, z, r, g, b, confidence, key)
    this.place(i)
  }

  /**
   * Puts every point in the voxels of size `voxelM`: the first point of a voxel stays, the rest go. Done in
   * place, in arrival order, so which point survives is the same whenever it runs. Returns how many went.
   */
  regrid(voxelM: number): number {
    this.table.fill(0)
    let kept = 0
    for (let i = 0; i < this.count; i++) {
      const x = this.xyz[i * 3]!
      const y = this.xyz[i * 3 + 1]!
      const z = this.xyz[i * 3 + 2]!
      const key = cellKey(x, y, z, voxelM)
      if (key < 0 || this.indexOf(key) >= 0) continue
      // `kept` never passes `i`, so this reads the point it overwrites first (above) and then writes it.
      this.write(kept, x, y, z, this.rgb[i * 3]!, this.rgb[i * 3 + 1]!, this.rgb[i * 3 + 2]!, this.conf[i]!, key)
      this.place(kept)
      kept += 1
    }
    const dropped = this.count - kept
    this.count = kept
    // A cloud that has thinned to a fraction of its room gives the rest back.
    if (this.capacity > INITIAL_CAPACITY && this.count * 4 < this.capacity) {
      this.resize(Math.max(INITIAL_CAPACITY, nextPowerOfTwo(this.count * 2)))
    }
    return dropped
  }

  /** Copies this layer's points out, exactly as many as it holds. */
  copyOut(epoch: number): LidarEpochData {
    return {
      epoch,
      count: this.count,
      positions: this.xyz.slice(0, this.count * 3),
      colors: this.rgb.slice(0, this.count * 3),
      confidence: this.conf.slice(0, this.count),
    }
  }

  private write(i: number, x: number, y: number, z: number, r: number, g: number, b: number, confidence: number, key: number): void {
    this.xyz[i * 3] = x
    this.xyz[i * 3 + 1] = y
    this.xyz[i * 3 + 2] = z
    this.rgb[i * 3] = r
    this.rgb[i * 3 + 1] = g
    this.rgb[i * 3 + 2] = b
    this.conf[i] = confidence
    this.keys[i] = key
  }

  /** Puts point `i` in the table. Its key is already in `keys`. */
  private place(i: number): void {
    let slot = hashKey(this.keys[i]!) & this.mask
    while (this.table[slot] !== 0) slot = (slot + 1) & this.mask
    this.table[slot] = i + 1
  }

  /** Re-allocates for `capacity` points (at least `count`), copying what is held and rebuilding the table. */
  private resize(capacity: number): void {
    const xyz = new Float32Array(capacity * 3)
    const rgb = new Uint8Array(capacity * 3)
    const conf = new Uint8Array(capacity)
    const keys = new Float64Array(capacity)
    xyz.set(this.xyz.subarray(0, this.count * 3))
    rgb.set(this.rgb.subarray(0, this.count * 3))
    conf.set(this.conf.subarray(0, this.count))
    keys.set(this.keys.subarray(0, this.count))
    this.xyz = xyz
    this.rgb = rgb
    this.conf = conf
    this.keys = keys
    this.capacity = capacity
    this.table = new Int32Array(nextPowerOfTwo(capacity * 2))
    this.mask = this.table.length - 1
    for (let i = 0; i < this.count; i++) this.place(i)
  }
}

function nextPowerOfTwo(n: number): number {
  let p = 1
  while (p < n) p *= 2
  return p
}

// ── The cloud ───────────────────────────────────────────────────────────────

export interface LidarCloudOptions {
  /** The voxel to start at, in metres. Default {@link LIDAR_VOXEL_M}. */
  voxelM?: number
  /** The most points to hold. Default {@link LIDAR_MAX_POINTS}. */
  maxPoints?: number
}

export class LidarCloud {
  private readonly startVoxelM: number
  private readonly maxPoints: number
  private voxel: number
  private layers = new Map<number, EpochLayer>()
  private total = 0
  private doublings = 0
  private refused = 0
  private lastSource: LidarSource | null = null

  constructor(options: LidarCloudOptions = {}) {
    const voxelM = options.voxelM
    const maxPoints = options.maxPoints
    this.startVoxelM = typeof voxelM === 'number' && voxelM > 0 && Number.isFinite(voxelM) ? voxelM : LIDAR_VOXEL_M
    this.maxPoints = typeof maxPoints === 'number' && maxPoints >= 1 && Number.isFinite(maxPoints) ? Math.floor(maxPoints) : LIDAR_MAX_POINTS
    this.voxel = this.startVoxelM
  }

  /** Preview one layer without allocating a full copy of the depth buffers. */
  previewPositions(epoch: number): Float32Array {
    return this.layers.get(epoch)?.previewPositions() ?? new Float32Array()
  }

  /** How many points the cloud holds, across every epoch. */
  get count(): number {
    return this.total
  }

  hasSpan(metres: number): boolean {
    for (const layer of this.layers.values()) if (layer.hasSpan(metres)) return true
    return false
  }

  /** The edge of the voxel the cloud is at now: where it started, doubled once for each enlargement. */
  get voxelM(): number {
    return this.voxel
  }

  /** How many times the cap made the voxel double. 0 for a scan that never reached it. */
  get enlargements(): number {
    return this.doublings
  }

  /** How many points were refused: a coordinate that is not a number, a confidence past high, a point outside the grid, or a full cloud at its coarsest. */
  get rejected(): number {
    return this.refused
  }

  /** What the plugin last said it unprojected with, or null before any batch that said. */
  get source(): LidarSource | null {
    return this.lastSource
  }

  /**
   * Adds a batch recorded in frame epoch `epoch`. Returns how many of its points were kept as new voxels;
   * the cloud may then have thinned (the voxel doubled), so `count` can still be lower than before the call.
   * A point is a duplicate only of one in the same epoch. A coordinate that is not a number, a confidence
   * above high and a point outside the grid are counted in `rejected` and left out.
   */
  add(batch: LidarBatch, epoch = 0): number {
    const n = Math.min(Math.floor(batch.xyz.length / 3), Math.floor(batch.rgb.length / 3), batch.confidence.length)
    if (batch.source) this.lastSource = batch.source
    const e = normalizedEpoch(epoch)
    let inserted = 0
    for (let i = 0; i < n; i++) {
      const x = batch.xyz[i * 3]!
      const y = batch.xyz[i * 3 + 1]!
      const z = batch.xyz[i * 3 + 2]!
      const confidence = batch.confidence[i]!
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || confidence > LIDAR_CONFIDENCE_HIGH) {
        this.refused += 1
        continue
      }
      let key = cellKey(x, y, z, this.voxel)
      if (key < 0) {
        this.refused += 1
        continue
      }
      let layer = this.layers.get(e)
      if (layer && layer.indexOf(key) >= 0) continue
      if (this.total >= this.maxPoints) {
        this.thin()
        if (this.total >= this.maxPoints) {
          this.refused += 1
          continue
        }
        // The voxel is bigger now, so this point may be a duplicate of a point that was merged.
        key = cellKey(x, y, z, this.voxel)
        layer = this.layers.get(e)
        if (key < 0 || (layer && layer.indexOf(key) >= 0)) continue
      }
      if (!layer) {
        layer = new EpochLayer()
        this.layers.set(e, layer)
      }
      layer.push(x, y, z, batch.rgb[i * 3]!, batch.rgb[i * 3 + 1]!, batch.rgb[i * 3 + 2]!, confidence, key)
      this.total += 1
      inserted += 1
    }
    return inserted
  }

  /** The epochs that hold points, lowest first. */
  epochs(): number[] {
    return this.nonEmpty().map(([epoch]) => epoch)
  }

  /** How many points each epoch holds, lowest epoch first. An epoch with none is left out. */
  epochCounts(): Array<{ epoch: number; count: number }> {
    return this.nonEmpty().map(([epoch, layer]) => ({ epoch, count: layer.count }))
  }

  /** Every epoch's points, copied out, lowest epoch first: what the export writes. */
  toEpochData(): LidarEpochData[] {
    return this.nonEmpty().map(([epoch, layer]) => layer.copyOut(epoch))
  }

  /** Forgets every point and goes back to the starting voxel: a scan was reset. */
  clear(): void {
    this.layers = new Map()
    this.total = 0
    this.doublings = 0
    this.refused = 0
    this.voxel = this.startVoxelM
    this.lastSource = null
  }

  private nonEmpty(): Array<[number, EpochLayer]> {
    return [...this.layers.entries()].filter(([, layer]) => layer.count > 0).sort((a, b) => a[0] - b[0])
  }

  /** Doubles the voxel, re-gridding every epoch, until the cloud is a share of the cap or the voxel is as coarse as it goes. */
  private thin(): void {
    const target = Math.floor(this.maxPoints * THIN_TO_SHARE)
    while (this.total > target && this.doublings < MAX_ENLARGEMENTS) {
      this.voxel *= 2
      this.doublings += 1
      this.total = 0
      for (const layer of this.layers.values()) {
        layer.regrid(this.voxel)
        this.total += layer.count
      }
    }
  }
}
