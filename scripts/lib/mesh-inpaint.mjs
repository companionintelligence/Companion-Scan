// A metre-long path via the triangle centre can reject texels a few
// centimetres from a photograph at a distant corner of the same wall. Keep
// a coarse colour grid in the triangle's own metric frame for those cases.
// Only original photo texels can donate. Cells never span two triangles.
function faceColour(f, { pos, rgb, source }, limit) {
  const step = 0.12
  // Account for the full cell diagonal so every contributing sample is
  // within the distance budget. A large blank region should stay blank.
  const radius = Math.min(0.45, limit - Math.SQRT2 * step)
  if (!source || radius <= 0 || !f.du || !f.dv || f.width < limit * 0.75) return null
  const cells = new Map()
  const key = (x, y) => x + 65536 * y
  const coord = (i, axis) =>
    (pos[i] - f.a.x) * axis.x + (pos[i + 1] - f.a.y) * axis.y + (pos[i + 2] - f.a.z) * axis.z
  for (const [lo, hi] of f.rows)
    for (let k = lo; k <= hi; k++) {
      if (!source[k]) continue
      const i = 3 * k
      const u = coord(i, f.du),
        v = coord(i, f.dv)
      const id = key(Math.floor(u / step), Math.floor(v / step))
      let cell = cells.get(id)
      if (!cell) {
        cell = { u: 0, v: 0, r: 0, g: 0, b: 0, n: 0 }
        cells.set(id, cell)
      }
      cell.u += u
      cell.v += v
      cell.r += rgb[i]
      cell.g += rgb[i + 1]
      cell.b += rgb[i + 2]
      cell.n++
    }
  if (!cells.size) return null
  return (i) => {
    const u = coord(i, f.du),
      v = coord(i, f.dv)
    let r = 0, g = 0, b = 0, total = 0, support = 0
    for (let y = Math.floor((v - radius) / step); y <= (v + radius) / step; y++)
      for (let x = Math.floor((u - radius) / step); x <= (u + radius) / step; x++) {
        const cell = cells.get(key(x, y))
        if (!cell) continue
        const d2 = (u - cell.u / cell.n) ** 2 + (v - cell.v / cell.n) ** 2
        if (d2 >= radius * radius) continue
        const weight = ((1 - d2 / (radius * radius)) / (d2 + step * step)) ** 2
        r += weight * cell.r
        g += weight * cell.g
        b += weight * cell.b
        total += weight * cell.n
        support += cell.n
      }
    if (support < 3) return false
    rgb[i] = Math.round(r / total)
    rgb[i + 1] = Math.round(g / total)
    rgb[i + 2] = Math.round(b / total)
    return true
  }
}

// Extend only low-frequency colour along connected faces. This pass never
// creates image observations and cannot propagate between disconnected sheets.
export function coverOcclusions(faces, s, missing, limit = 1.0) {
  const { rgb, pos } = s
  const edges = new Map()
  const nodes = faces.map((f) => ({
    f,
    neighbors: [],
    coplanar: [],
    distance: Infinity,
    base: Infinity,
    mean: [0, 0, 0],
    n: 0,
    missing: [],
  }))
  function edgeKey(i, j) {
    return Math.min(i, j) * 1000000 + Math.max(i, j)
  }
  for (const a of nodes) {
    const { f } = a
    for (const [start, end] of f.rows)
      for (let k = start; k <= end; k++) {
        a.n++
        if (missing[k]) {
          a.missing.push(k)
          continue
        }
        const offset = 3 * k
        const distance = Math.hypot(
          pos[offset] - f.center.x,
          pos[offset + 1] - f.center.y,
          pos[offset + 2] - f.center.z,
        )
        a.base = Math.min(a.base, distance)
        for (let c = 0; c < 3; c++) a.mean[c] += rgb[offset + c]
      }
    const hits = a.n - a.missing.length
    if (hits > 0) {
      a.mean = a.mean.map((v) => v / hits)
      a.distance = a.base
    }
    for (let j = 0; j < 3; j++) {
      const key = edgeKey(f.ids[j], f.ids[(j + 1) % 3])
      if (!edges.has(key)) edges.set(key, [])
      edges.get(key).push(a)
    }
  }
  for (const pair of edges.values()) {
    if (pair.length !== 2) continue // nonmanifold edges cannot identify an adjacent sheet
    const [a, b] = pair
    const dot = a.f.normal.dot(b.f.normal) * (a.f.reverse === b.f.reverse ? 1 : -1)
    if (dot < -0.2) continue
    // Two large triangles on the same measured plane can have centres
    // metres apart even where a photographed pixel is just over the seam.
    if (dot >= 0.999) {
      a.coplanar.push(b.f)
      b.coplanar.push(a.f)
    }
    const cost = Math.max(0.001, a.f.center.distanceTo(b.f.center)) * (1 + 1.2 * (1 - dot))
    a.neighbors.push([b, cost])
    b.neighbors.push([a, cost])
  }
  // Each update comes from a shorter path to an original colour, with the
  // crease penalty charged at every step. Never use the newly painted pixels.
  let frontier = nodes.filter((a) => a.distance < limit)
  for (let pass = 0; pass < 40 && frontier.length; pass++) {
    const next = new Set()
    for (const a of frontier)
      for (const [b, cost] of a.neighbors) {
        if (b.base !== Infinity) continue
        const d = a.distance + cost
        if (d < limit && d < b.distance) {
          b.distance = d
          next.add(b)
        }
      }
    frontier = Array.from(next)
  }
  const holes = nodes.filter((a) => a.missing.length).sort((a, b) => a.distance - b.distance)
  let total = 0,
    area = 0
  for (const a of holes) {
    const connected = Number.isFinite(a.distance)
    if (!connected && !a.coplanar.length) continue
    if (connected && a.base === Infinity) {
      let sum = 0
      for (const [b, d] of a.neighbors) {
        if (b.distance >= a.distance || b.distance + d > limit) continue
        const weight = 1 / (d + b.distance + 0.01) ** 2
        for (let c = 0; c < 3; c++) a.mean[c] += b.mean[c] * weight
        sum += weight
      }
      if (!sum) a.distance = Infinity
      else a.mean = a.mean.map((v) => v / sum)
    }
    let count = 0
    const local = a.base !== Infinity && faceColour(a.f, s, limit)
    // Read only original observations across one manifold edge. Never
    // chain estimates between faces or fill across a parallel sheet.
    const adjacent = a.coplanar.flatMap((f) => {
      const colour = faceColour(f, s, limit)
      if (!colour) return []
      const { normal, a: origin } = f
      return [(i) => {
        const offset = (pos[i] - origin.x) * normal.x +
          (pos[i + 1] - origin.y) * normal.y + (pos[i + 2] - origin.z) * normal.z
        return Math.abs(offset) <= 0.01 && colour(i)
      }]
    })
    for (const k of a.missing) {
      const offset = k * 3,
        { center } = a.f
      if (local && local(offset)) {
        count++
        continue
      }
      const d = Math.hypot(pos[offset] - center.x, pos[offset + 1] - center.y, pos[offset + 2] - center.z)
      if (a.distance + d > limit) {
        if (adjacent.some((colour) => colour(offset))) count++
        continue
      }
      for (let c = 0; c < 3; c++) rgb[offset + c] = Math.round(a.mean[c])
      count++
    }
    a.f.completed = count / a.n
    a.f.estimated += a.f.completed
    area += a.f.area * a.f.completed
    total += count
  }
  return { total, area }
}
