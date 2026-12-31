import { Matrix4, Vector3 } from 'three'
import type { Part } from './model.ts'

// Estimate screen coverage for choosing a starting camera, never as evidence of
// correspondence. Count occupied cells instead of vertices to reduce density bias.
export function splitScore(left: Part[], right: Part[], projectionA: Matrix4, projectionB: Matrix4) {
  const width = 40,
    height = 30
  const cells = new Uint8Array(width * height)
  const point = new Vector3()
  function add(parts: Part[], projection: Matrix4, flag: number) {
    for (const { vertices, position } of parts) {
      const stride = 3 * Math.max(1, Math.ceil(vertices.length / (3 * 12000)))
      for (let i = 0; i < vertices.length; i += stride) {
        point
          .set(vertices[i] + position[0], vertices[i + 1] + position[1], vertices[i + 2] + position[2])
          .applyMatrix4(projection)
        if (Math.abs(point.z) > 1 || Math.abs(point.x) >= 1 || Math.abs(point.y) >= 1) continue
        const x = Math.floor(((1 + point.x) * width) / 2),
          y = Math.floor(((1 + point.y) * height) / 2)
        cells[y * width + x] |= flag
      }
    }
  }
  add(left, projectionA, 1)
  add(right, projectionB, 2)
  let a = 0,
    b = 0,
    overlap = 0
  for (let i = 0; i < cells.length; i++) {
    if (i % width < width / 2) a += cells[i] & 1
    else b += (cells[i] >> 1) & 1
    if (cells[i] === 3) overlap++
  }
  // An empty half makes a poor starting view even with many common points elsewhere.
  return Math.min(a, b) === 0 ? 0 : Math.min(a, b) * 2 + overlap
}
