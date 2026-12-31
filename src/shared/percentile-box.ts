/** The box round the middle of a point cloud, for the page that frames a room and the server that stands rooms clear of each other. */

/** The 2nd to 98th percentile frames the room (A19's build note). */
export const FRAME_LOW = 0.02
export const FRAME_HIGH = 0.98

export interface Box {
  min: [number, number, number]
  max: [number, number, number]
}

/**
 * The box round the middle of a cloud: on each axis, from the `low` to the `high` quantile of the points, so a few
 * stray dots far outside the room don't shrink it to a speck. `points` is x, y, z triples. Large clouds are sampled
 * (at most `cap` points). Null when there are none.
 */
export function percentileBox(points: ArrayLike<number>, low = FRAME_LOW, high = FRAME_HIGH, cap = 60_000): Box | null {
  const count = Math.floor(points.length / 3)
  if (count === 0) return null
  const step = Math.max(1, Math.ceil(count / cap))
  const axes: number[][] = [[], [], []]
  for (let i = 0; i < count; i += step) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    axes[0].push(x)
    axes[1].push(y)
    axes[2].push(z)
  }
  if (axes[0].length === 0) return null
  const at = (values: number[], q: number): number => values[Math.min(values.length - 1, Math.max(0, Math.round(q * (values.length - 1))))]
  const min: [number, number, number] = [0, 0, 0]
  const max: [number, number, number] = [0, 0, 0]
  axes.forEach((values, axis) => {
    values.sort((a, b) => a - b)
    min[axis] = at(values, low)
    max[axis] = at(values, high)
  })
  return { min, max }
}
