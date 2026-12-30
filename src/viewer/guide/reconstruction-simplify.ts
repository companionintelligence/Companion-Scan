/** A working limit for local processing, separate from the smaller wire limits.
 * Integers within these limits let us use exact numeric edge and triangle IDs.
 */
export const inputVertices = 65_536
export const inputFaces = 100_000
export const oversized = 'Room is too detailed. Scan a smaller area or save a simpler room model.'
type Reducer = typeof import('meshoptimizer/simplifier').MeshoptSimplifier
let reducer: Reducer | undefined
let loading: Promise<void> | undefined

/** WebAssembly is optional. A refusal still allows rooms already within budget. */
export function prepareReconstruction() {
  return (loading ??= import('meshoptimizer/simplifier')
    .then(async ({ MeshoptSimplifier }) => {
      if (!MeshoptSimplifier.supported) return
      await MeshoptSimplifier.ready
      reducer = MeshoptSimplifier
    })
    .catch(() => {}))
}

export function faceId(a: number, b: number, c: number) {
  const min = Math.min(a, b, c),
    max = Math.max(a, b, c)
  return (min * inputVertices + (a + b + c - min - max)) * inputVertices + max
}

function edge(a: number, b: number) {
  return Math.min(a, b) * inputVertices + Math.max(a, b)
}

/** Simplification may select existing mm positions only, never invent new ones.
 * Lock the floor band, open borders and at least one whole face per component.
 * Refuse any result that drops a required vertex, changes a floor triangle, or
 * loses an open edge. Do not use sloppy reduction or component pruning. */
export function reduce(xyz: number[], indices: number[], target: number) {
  if (!reducer) throw Error(oversized)
  const locks = new Uint8Array(xyz.length / 3)
  const links = Uint32Array.from(locks, (_, i) => i)
  const faces = new Set<number>(),
    edges = new Map<number, number>()
  const root = (a: number) => {
    while (links[a] !== a) {
      links[a] = links[links[a]]
      a = links[a]
    }
    return a
  }
  const record = (a: number, b: number) => {
    const id = edge(a, b)
    edges.set(id, (edges.get(id) ?? 0) + 1)
  }
  const floor = (v: number) => Math.abs(xyz[v * 3 + 1]) <= 80
  const keep = (a: number, b: number, c: number) => {
    locks[a] = locks[b] = locks[c] = 1
  }
  const lo = [indices[0], indices[0], indices[0]],
    hi = lo.slice()
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2]
    record(a, b)
    record(b, c)
    record(c, a)
    links[root(b)] = root(a)
    links[root(c)] = root(a)
    if (floor(a) || floor(b) || floor(c)) keep(a, b, c)
    if (floor(a) && floor(b) && floor(c)) faces.add(faceId(a, b, c))
  }
  const components = new Set<number>()
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i]
    if (i % 3 === 0 && !components.has(root(a))) {
      keep(a, indices[i + 1], indices[i + 2])
      components.add(root(a))
    }
    for (let k = 0; k < 3; k++) {
      if (xyz[a * 3 + k] < xyz[lo[k] * 3 + k]) lo[k] = a
      if (xyz[a * 3 + k] > xyz[hi[k] * 3 + k]) hi[k] = a
    }
  }
  for (const i of [...lo, ...hi]) locks[i] = 1
  for (const [id, count] of edges) if (count !== 1) edges.delete(id)
  const [reduced, error] = reducer.simplifyWithAttributes(
    Uint32Array.from(indices),
    Float32Array.from(xyz),
    3,
    new Float32Array(),
    0,
    [],
    locks,
    target * 3,
    2,
    ['LockBorder', 'ErrorAbsolute'],
  )
  if (!Number.isFinite(error) || error > 2 || reduced.length > target * 3) throw Error(oversized)
  for (let i = 0; i < reduced.length; i += 3) {
    const a = reduced[i],
      b = reduced[i + 1],
      c = reduced[i + 2]
    locks[a] = locks[b] = locks[c] = 0
    edges.delete(edge(a, b))
    edges.delete(edge(b, c))
    edges.delete(edge(c, a))
    if (floor(a) && floor(b) && floor(c) && !faces.delete(faceId(a, b, c))) throw Error(oversized)
  }
  if (faces.size || edges.size || locks.includes(1)) throw Error(oversized)
  return Array.from(reduced)
}
