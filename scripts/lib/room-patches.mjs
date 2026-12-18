// Supply only the uncovered interior of measured stage planes. Native triangles
// remain the primary geometry. The grid is a conservative clipping mask, not
// an extrapolated wall, a depth map, or an additional photo observation.
import { Quaternion, Vector3 } from 'three'
import { depthBuffer, minIncidence } from './simulator-surface.mjs'
import { asFaces, distributed } from './room-geometry.mjs'

const cell = 0.04
const slab = 0.06
const maxQuads = 2400

function planeGrid(anchor) {
  const normal = new Vector3(0, 1, 0).applyQuaternion(new Quaternion(...anchor.rotation)).normalize()
  const corners = anchor.corners.map((p) => new Vector3(...p))
  const origin = corners[0]
  const edges = corners.map((a, i) => corners[(i + 1) % corners.length].clone().sub(a))
  const u = edges
    .sort((a, b) => b.lengthSq() - a.lengthSq())[0]
    .projectOnPlane(normal)
    .normalize()
  const v = normal.clone().cross(u)
  if (!v.lengthSq() || corners.some((p) => Math.abs(normal.dot(p.clone().sub(origin))) > 0.012)) return null
  const local = (p) => {
    const q = p.clone().sub(origin)
    return [q.dot(u) / cell, q.dot(v) / cell, q.dot(normal)]
  }
  const xy = corners.map(local)
  const left = Math.min(...xy.map((p) => p[0])),
    top = Math.min(...xy.map((p) => p[1]))
  const w = Math.floor(Math.max(...xy.map((p) => p[0])) - left)
  const h = Math.floor(Math.max(...xy.map((p) => p[1])) - top)
  if (w < 2 || h < 2 || w * h > 240000) return null
  const toGrid = (p) => {
    const [x, y, z] = local(p)
    return [x - left, y - top, z]
  }
  const world = (x, y) =>
    origin
      .clone()
      .addScaledVector(u, (x + left) * cell)
      .addScaledVector(v, (y + top) * cell)
  return {
    w,
    h,
    toGrid,
    world,
    outline: corners.map(toGrid),
    normal,
    halfY: ((Math.abs(u.y) + Math.abs(v.y)) * cell) / 2,
  }
}

// Mask even partial cells. Both projected vertices and intersections with
// integer row boundaries contribute to each row's conservative span.
function block(grid, polygon, cells) {
  const { w, h } = grid
  const minY = Math.max(0, Math.floor(Math.min(...polygon.map((p) => p[1]))))
  const maxY = Math.min(h - 1, Math.floor(Math.max(...polygon.map((p) => p[1]))))
  for (let y = minY; y <= maxY; y++) {
    let lo = Infinity,
      hi = -Infinity
    for (const [i, [x0, y0]] of polygon.entries()) {
      const [x1, y1] = polygon[(i + 1) % polygon.length]
      if (Math.min(y0, y1) > y + 1 || Math.max(y0, y1) < y) continue
      if (y0 === y1) {
        lo = Math.min(lo, x0, x1)
        hi = Math.max(hi, x0, x1)
        continue
      }
      const at = (z) => x0 + (x1 - x0) * Math.min(1, Math.max(0, (z - y0) / (y1 - y0)))
      const a = at(y),
        b = at(y + 1)
      lo = Math.min(lo, a, b)
      hi = Math.max(hi, a, b)
    }
    if (lo < w && hi >= 0)
      cells.fill(0, y * w + Math.max(0, Math.floor(lo)), y * w + Math.min(w, Math.floor(hi) + 1))
  }
}

function interior(grid) {
  const { w, h, outline } = grid
  const cells = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const crossings = []
    for (const [i, [x0, y0]] of outline.entries()) {
      const [x1, y1] = outline[(i + 1) % outline.length]
      if (y0 > y + 0.5 !== y1 > y + 0.5) crossings.push(x0 + ((y + 0.5 - y0) * (x1 - x0)) / (y1 - y0))
    }
    crossings.sort((a, b) => a - b)
    for (let i = 1; i < crossings.length; i += 2) {
      cells.fill(1, y * w + Math.ceil(crossings[i - 1]), y * w + Math.floor(crossings[i]))
    }
  }
  // Never bridge a concavity, even one narrower than a single cell.
  for (const [i, p] of outline.entries()) block(grid, [p, outline[(i + 1) % outline.length]], cells)
  return cells
}

// Merge runs so even an absent ceiling requires only a few triangles.
function rectangles({ w, h }, cells, emit) {
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      if (!cells[y * w + x]) continue
      let end = x + 1
      while (end < w && cells[y * w + end]) end++
      if (end - x < 2) continue
      let bottom = y + 1
      while (bottom < h && !cells.subarray(bottom * w + x, bottom * w + end).includes(0)) bottom++
      if (bottom - y < 2) continue
      for (let row = y; row < bottom; row++) cells.fill(0, row * w + x, row * w + end)
      emit(x, y, end, bottom)
      x = end - 1
    }
  }
}

// A missing part of a wall may be hidden behind furniture or offset from a
// noisy mesh. Require a view through an actual hole. Test a 2x2 footprint in
// a downsampled z-buffer and reject grazing angles. Full-resolution texture
// projection still verifies the image, depth, incidence and motion mask.
function gaps(native, cameras) {
  const views = distributed(cameras, 48).map((c) => {
    const ratio = Math.min(1, 240 / Math.max(c.w, c.h))
    const small = {
      ...c,
      w: Math.floor(c.w * ratio),
      h: Math.floor(c.h * ratio),
      fx: c.fx * ratio,
      fy: c.fy * ratio,
      cx: c.cx * ratio,
      cy: c.cy * ratio,
    }
    return { ...small, z: depthBuffer(native, small) }
  })
  return (point, normal) => {
    for (const c of views) {
      const [ox, oy, oz] = c.position,
        t = c.transform
      const x = point.x - ox,
        y = point.y - oy,
        z = point.z - oz
      const depth = -x * t[0][2] - y * t[1][2] - z * t[2][2]
      if (depth < 0.1) continue
      const u = Math.floor(c.cx + (c.fx * (x * t[0][0] + y * t[1][0] + z * t[2][0])) / depth - 0.5)
      const v = Math.floor(c.cy - (c.fy * (x * t[0][1] + y * t[1][1] + z * t[2][1])) / depth - 0.5)
      if (u < 1 || v < 1 || u >= c.w - 2 || v >= c.h - 2) continue
      if (Math.abs(normal.x * x + normal.y * y + normal.z * z) < minIncidence * Math.hypot(x, y, z)) continue
      const i = v * c.w + u
      if (
        c.z[i] === Infinity &&
        c.z[i + 1] === Infinity &&
        c.z[i + c.w] === Infinity &&
        c.z[i + c.w + 1] === Infinity
      )
        return true
    }
    return false
  }
}

/** A validated, same-epoch Quest mesh and the structural anchors in its stage.
 * Rectangles are clipped to the interior of one measured polygon. Occlusion,
 * incidence, masks and camera calibration are applied afterwards to ALL faces. */
export function planePatches(native, anchors, cameras) {
  if (!native.length || !cameras.length || !anchors.length) return []
  const gap = gaps(native, cameras)
  const openings = anchors.filter(
    (a) => a.role === 'surface' && ['WINDOW', 'DOOR', 'OPENING'].includes(a.tag),
  )
  // OpenXR wall extents can run beyond both the ceiling and floor. Require
  // all four corners of each new wall cell inside the common height interval.
  // In a split-level room the conservative overlap may be empty.
  let floor = -Infinity,
    ceiling = Infinity
  for (const a of anchors) {
    if (a.role !== 'surface') continue
    if (a.tag === 'FLOOR') floor = Math.max(floor, ...a.corners.map((p) => p[1]))
    if (a.tag === 'CEILING') ceiling = Math.min(ceiling, ...a.corners.map((p) => p[1]))
  }
  const added = []
  let offset = native.reduce((n, f) => Math.max(n, ...f.ids), -1) + 1
  let aligned = 0
  let budget = 1_000_000
  for (const anchor of anchors) {
    if (anchor.role !== 'surface' || !['FLOOR', 'CEILING', 'WALL'].includes(anchor.tag)) continue
    const grid = planeGrid(anchor)
    if (!grid) continue
    budget -= grid.w * grid.h
    if (budget < 0) break
    const cells = interior(grid)
    for (const opening of openings) {
      const polygon = opening.corners.map((p) => grid.toGrid(new Vector3(...p)))
      if (polygon.every((p) => Math.abs(p[2]) <= 0.25)) block(grid, polygon, cells)
    }
    for (const f of native.concat(added)) {
      const triangle = [grid.toGrid(f.a), grid.toGrid(f.b), grid.toGrid(f.c)]
      if (triangle.every((p) => p[2] > slab) || triangle.every((p) => p[2] < -slab)) continue
      if (
        !f.repair &&
        triangle.every(
          ([x, y, z]) => Math.abs(z) <= slab && x >= 0 && y >= 0 && x <= grid.w && y <= grid.h,
        ) &&
        Math.abs(f.normal.dot(grid.normal)) > 0.95
      )
        aligned += f.area
      block(grid, triangle, cells)
    }
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue
      const center = grid.world((i % grid.w) + 0.5, Math.floor(i / grid.w) + 0.5)
      if (anchor.tag === 'WALL' && (center.y - grid.halfY < floor || center.y + grid.halfY > ceiling)) {
        cells[i] = 0
        continue
      }
      if (!gap(center, grid.normal)) cells[i] = 0
    }
    const positions = [],
      indices = []
    rectangles(grid, cells, (x, y, right, bottom) => {
      if (indices.length / 6 + added.length / 2 >= maxQuads) return
      const start = positions.length / 3
      for (const p of [
        grid.world(x, y),
        grid.world(right, y),
        grid.world(right, bottom),
        grid.world(x, bottom),
      ])
        positions.push(...p.toArray())
      indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
    })
    for (const f of asFaces({ positions, indices })) {
      f.ids = f.ids.map((id) => id + offset)
      f.repair = anchor.id
      added.push(f)
    }
    offset += positions.length / 3
    if (added.length >= maxQuads * 2) break
  }
  // An unrelated mesh can carry the same epoch. Require actual geometric
  // overlap with the measured shell before borrowing ANY plane.
  return aligned >= 0.1 ? added : []
}
