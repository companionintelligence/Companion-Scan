/**
 * Test the largest axis-aligned span without copying the cloud. A tracking reset
 * gives points a new origin, so only compare positions within the same epoch.
 */
export function spansWithinEpoch(xyz: Float32Array, count: number, metres: number, epochs?: Uint16Array): boolean {
  const bounds = new Map<number, { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }>()
  for (let i = 0; i < count; i++) {
    const x = xyz[3 * i]!, y = xyz[3 * i + 1]!, z = xyz[3 * i + 2]!
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    const epoch = epochs?.[i] ?? 0
    const box = bounds.get(epoch)
    if (!box) {
      bounds.set(epoch, { minX: x, maxX: x, minY: y, maxY: y, minZ: z, maxZ: z })
      continue
    }
    box.minX = Math.min(box.minX, x)
    box.maxX = Math.max(box.maxX, x)
    box.minY = Math.min(box.minY, y)
    box.maxY = Math.max(box.maxY, y)
    box.minZ = Math.min(box.minZ, z)
    box.maxZ = Math.max(box.maxZ, z)
    if (Math.max(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ) >= metres) return true
  }
  return false
}

/**
 * A detached sample for Finish. Evenly select among the requested epoch's
 * points, including its first and last. LiDAR layers already have one epoch,
 * so they can jump straight to the selected offsets without reading 1M points.
 */
export function samplePositions(
  xyz: Float32Array, count: number, filter?: { epochs: Uint16Array, epoch: number, matches: number },
): Float32Array {
  const available = filter?.matches ?? count
  const size = Math.min(3072, available)
  const result = new Float32Array(size * 3)
  let written = 0, next = 0, seen = 0
  for (let i = 0; i < count && written < size; i++) {
    if (filter && (filter.epochs[i] !== filter.epoch || seen++ !== next)) continue
    const offset = (filter ? i : next) * 3
    result[written * 3] = xyz[offset]
    result[written * 3 + 1] = xyz[offset + 1]
    result[written * 3 + 2] = xyz[offset + 2]
    written++
    next = Math.round(written * (available - 1) / Math.max(1, size - 1))
  }
  return result.subarray(0, written * 3)
}
