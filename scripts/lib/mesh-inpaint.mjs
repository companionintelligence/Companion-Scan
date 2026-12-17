// Extend only low-frequency colour along connected faces. This pass never
// creates image observations and cannot propagate between disconnected sheets.
export function coverOcclusions(faces, s, missing, limit = 1.0) {
  const { rgb, pos } = s
  const edges = new Map()
  const nodes = faces.map((f) => ({
    f,
    neighbors: [],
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
    if (!Number.isFinite(a.distance)) continue
    if (a.base === Infinity) {
      let sum = 0
      for (const [b, d] of a.neighbors) {
        if (b.distance >= a.distance || b.distance + d > limit) continue
        const weight = 1 / (d + b.distance + 0.01) ** 2
        for (let c = 0; c < 3; c++) a.mean[c] += b.mean[c] * weight
        sum += weight
      }
      if (!sum) continue
      a.mean = a.mean.map((v) => v / sum)
    }
    let count = 0
    for (const k of a.missing) {
      const offset = k * 3,
        { center } = a.f
      const d = Math.hypot(pos[offset] - center.x, pos[offset + 1] - center.y, pos[offset + 2] - center.z)
      if (a.distance + d > limit) continue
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
