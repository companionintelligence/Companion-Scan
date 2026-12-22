/**
 * Exact reference for a local, read-only spatial memory. Rebuild inputs from the current
 * grant on every query. A scope is a caller-derived partition (including frame and encoder
 * revision), never a user-supplied permission. Coordinates must already be in metres.
 */
export interface SpatialRecord {
  id: string
  scope: string
  xyz: readonly [number, number, number]
  timeMs: number
  embedding?: readonly number[]
}
export interface SpatialQuery extends Pick<SpatialRecord, 'scope' | 'xyz' | 'embedding'> {
  radiusM: number
  sinceMs: number
  untilMs: number
  limit: number
}
export interface SpatialHit {
  id: string
  distanceM: number
  cosine: number | null
}

function norm(values: readonly number[]) {
  let squared = 0
  for (const v of values) {
    if (!Number.isFinite(v)) return 0
    squared += v * v
  }
  return Number.isFinite(squared) ? Math.sqrt(squared) : 0
}

const validXYZ = (xyz: SpatialRecord['xyz']) =>
  Array.isArray(xyz) && xyz.length === 3 && Number.isFinite(xyz[0]) && Number.isFinite(xyz[1]) && Number.isFinite(xyz[2])

/** Inclusive ball and [since, until). Never take top k from the enclosing cube.
 * Without embeddings use distance, then recency. With embeddings compare only like vectors.
 * Exact search is a fallback and an oracle for benchmarking optional indexes. */
export function exactSpatialSearch(candidates: readonly SpatialRecord[], query: SpatialQuery): SpatialHit[] {
  const { scope, xyz, sinceMs, untilMs, radiusM, limit, embedding } = query
  if (!scope || !validXYZ(xyz) || !Number.isFinite(radiusM) || radiusM <= 0 ||
      !(sinceMs < untilMs) || !Number.isSafeInteger(limit) || limit < 1) return []
  const magnitude = embedding === undefined ? null : norm(embedding)
  if (magnitude === 0) return []
  const eligible: (SpatialHit & { timeMs: number })[] = []
  for (const candidate of candidates) {
    const { id, timeMs } = candidate
    if (!id || candidate.scope !== scope || !Number.isSafeInteger(timeMs) || timeMs < sinceMs || timeMs >= untilMs ||
        !validXYZ(candidate.xyz)) continue
    const distanceM = Math.hypot(...candidate.xyz.map((v, i) => v - xyz[i]!))
    if (distanceM > radiusM) continue
    let cosine = null
    if (embedding && magnitude) {
      const other = candidate.embedding
      if (!other || other.length !== embedding.length) continue
      const length = norm(other)
      if (!length) continue
      let dot = 0
      for (let i = 0; i < embedding.length; i++) dot += (other[i]! / length) * (embedding[i]! / magnitude)
      cosine = Math.max(-1, Math.min(1, dot))
    }
    eligible.push({ id, distanceM, cosine, timeMs })
  }
  eligible.sort((a, b) => (b.cosine ?? 0) - (a.cosine ?? 0) || a.distanceM - b.distanceM ||
    b.timeMs - a.timeMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return eligible.slice(0, limit).map(({ id, distanceM, cosine }) => ({ id, distanceM, cosine }))
}
