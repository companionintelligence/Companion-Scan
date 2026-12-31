import type { DesignItem } from './design.ts'

// The proposal lives in the original plan's X/Z frame only. A panel occupies
// its entire horizontal envelope, including the portion below knee height.
export function footprint(item: DesignItem) {
  const { x, z, width, depth, rotation, projection, open } = item
  const across = rotation === 90 || rotation === 270
  const dx = (across ? depth : width) / 2,
    dz = (across ? width : depth) / 2
  const reach = open ? projection : 0
  return {
    left: x - dx - (rotation === 270 ? reach : 0),
    right: x + dx + (rotation === 90 ? reach : 0),
    top: z - dz - (rotation === 180 ? reach : 0),
    bottom: z + dz + (rotation === 0 ? reach : 0),
  }
}
