/** Local, metric corrections to a tracked walk. Rotation about +Y, followed by
 * translation in the floor plane. No scale fitting or floor-height adjustment. */
export interface XZ {
  x: number
  z: number
}
export interface Fit extends XZ {
  yawRad: number
}
export type Pair = { a: XZ; b: XZ }
export interface Link {
  from: number
  to: number
  pairs: Pair[]
}

export const distance = (a: XZ, b: XZ) => Math.hypot(a.x - b.x, a.z - b.z)
export const identity = (): Fit => ({ x: 0, z: 0, yawRad: 0 })
export function transform(p: XZ, t: Fit): XZ {
  const s = Math.sin(t.yawRad),
    c = Math.cos(t.yawRad)
  return { x: t.x + c * p.x + s * p.z, z: t.z - s * p.x + c * p.z }
}

/** Least-squares fit from a to b with optional weights. */
export function fit(pairs: (Pair & { weight?: number })[]): Fit {
  let x = 0,
    z = 0,
    u = 0,
    v = 0,
    w = 0
  for (const { a, b, weight = 1 } of pairs) {
    x += a.x * weight
    z += a.z * weight
    u += b.x * weight
    v += b.z * weight
    w += weight
  }
  x /= w
  z /= w
  u /= w
  v /= w
  let dot = 0,
    cross = 0
  for (const { a, b, weight = 1 } of pairs) {
    dot += weight * ((a.x - x) * (b.x - u) + (a.z - z) * (b.z - v))
    cross += weight * ((a.z - z) * (b.x - u) - (a.x - x) * (b.z - v))
  }
  const yawRad = Math.atan2(cross, dot)
  const center = transform({ x, z }, { x: 0, z: 0, yawRad })
  return { x: u - center.x, z: v - center.z, yawRad }
}

/** Block coordinate descent. The first visit in each component is fixed.
 * Each edge gets the same weight regardless of the number of image features.
 * Reject the entire proposed correction on a bad seam or large displacement. */
export function refine(visits: Map<number, XZ>, links: Link[]): Map<number, Fit> | null {
  const result = new Map<number, Fit>()
  const neighbours = new Map<number, Link[]>()
  for (const visit of visits.keys()) {
    result.set(visit, identity())
    neighbours.set(visit, [])
  }
  for (const link of links) {
    neighbours.get(link.from)!.push(link)
    neighbours
      .get(link.to)!
      .push({ from: link.to, to: link.from, pairs: link.pairs.map(({ a, b }) => ({ a: b, b: a })) })
  }
  for (let round = 0; round < 24; round++) {
    let change = 0
    for (const [id, center] of visits) {
      const edges = neighbours.get(id)!
      if (!edges.some((e) => e.to < id)) continue
      const pairs = edges.flatMap((e) =>
        e.pairs.map(({ a, b }) => ({ a, b: transform(b, result.get(e.to)!), weight: 1 / e.pairs.length })),
      )
      // Weak tracking priors keep a single narrow doorway from swinging a long room.
      for (const dx of [-1, 1]) {
        const point = { x: center.x + dx, z: center.z }
        pairs.push({ a: point, b: point, weight: 0.04 })
      }
      const before = result.get(id)!,
        next = fit(pairs)
      change = Math.max(
        change,
        distance(transform(center, before), transform(center, next)),
        Math.abs(before.yawRad - next.yawRad),
      )
      result.set(id, next)
    }
    if (change < 0.0001) break
  }
  for (const [id, p] of visits) {
    const t = result.get(id)!
    if (!(Math.abs(t.yawRad) <= Math.PI / 36 && distance(transform(p, t), p) <= 0.35)) return null
  }
  for (const l of links)
    for (const { a, b } of l.pairs) {
      const A = transform(a, result.get(l.from)!),
        B = transform(b, result.get(l.to)!)
      if (!(
        distance(A, B) <= (l.pairs.length === 2 ? 0.05 : 0.095) &&
        distance(A, a) <= 0.35 &&
        distance(B, b) <= 0.35
      ))
        return null
    }
  return result
}
