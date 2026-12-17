import { BufferAttribute, DynamicDrawUsage, type BufferGeometry, type Vector3 } from 'three'

/** Room builds often combine the floor and walls in one textured mesh.
 * Cull just the triangles on camera-facing boundary walls. A camera clipping
 * plane through the middle would also remove the near part of the floor. */
export function roomCutaway(geometry: BufferGeometry, floor: number[][]) {
  const pos = geometry.getAttribute('position')
  const count = geometry.index?.count ?? pos.count
  if (floor.length < 3 || floor.length > 512 || count > 120000 || count % 3) return
  const winding = Math.sign(
    floor.reduce((sum, [x, z], i) => {
      const [u, v] = floor[(i + 1) % floor.length]
      return sum + x * v - z * u
    }, 0),
  )
  if (!winding) return
  const walls = floor
    .map(([x, z], i) => {
      const [u, v] = floor[(i + 1) % floor.length]
      const dx = u - x,
        dz = v - z,
        length = Math.hypot(dx, dz)
      return {
        x,
        z,
        length,
        tx: dx / length,
        tz: dz / length,
        nx: (winding * dz) / length,
        nz: (-winding * dx) / length,
      }
    })
    .filter((w) => w.length > 0.01)
  const indices = Uint32Array.from({ length: count }, (_, i) => geometry.index?.getX(i) ?? i)
  const triangles: { offset: number; nx: number; nz: number }[] = []
  for (let i = 0; i < count; i += 3) {
    const vertices = indices.subarray(i, i + 3)
    const y = pos.getY(vertices[0])
    if (vertices.every((j) => Math.abs(pos.getY(j) - y) < 0.03)) continue
    // Require all corners to be on one edge, keeping objects near a wall.
    const wall = walls.find((w) =>
      vertices.every((j) => {
        const x = pos.getX(j) - w.x,
          z = pos.getZ(j) - w.z
        const along = w.tx * x + w.tz * z
        return along >= -0.12 && along <= w.length + 0.12 && Math.abs(w.nx * x + w.nz * z) <= 0.12
      }),
    )
    if (wall) triangles.push({ offset: i, nx: wall.nx, nz: wall.nz })
  }
  if (!triangles.length) return
  const filtered = new BufferAttribute(indices.slice(), 1).setUsage(DynamicDrawUsage)
  geometry.setIndex(filtered)
  return (enabled: boolean, eye: Pick<Vector3, 'x' | 'z'>) => {
    let changed = false
    for (const { offset, nx, nz } of triangles) {
      const hide = enabled && eye.x * nx + eye.z * nz > 0.04
      const end = indices[hide ? offset : offset + 2]
      if (filtered.getX(offset + 2) === end) continue
      filtered.setX(offset + 2, end)
      changed = true
    }
    if (changed) filtered.needsUpdate = true
  }
}
