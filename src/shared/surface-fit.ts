/** Bidirectional, metric, scan-local inspection. Raw evidence never becomes model geometry.
 * Sample membership is independent of the camera, tolerance and layer visibility. */
import { Box3, Triangle, Vector3 } from 'three'

export type FitPoint = [number, number, number]
export type FitSurface = { id: string, label: string, triangles: [FitPoint, FitPoint, FitPoint][] }
export type FitSample = {
  point: FitPoint
  surfaceId: string
  direction: 'observation' | 'model'
  distanceM: number | null
  state: 'within' | 'deviation' | 'unsupported'
}
export type FitStats = { count: number, within: number, medianM: number | null, p95M: number | null }
export type FitTarget = {
  point: FitPoint
  surfaceId: string
  label: string
  state: 'deviation' | 'unsupported'
  guidance: string
}
export type FitReport = {
  observation: FitStats
  model: FitStats
  samples: FitSample[]
  next: FitTarget | null
  toleranceM: number
}
type Face = { triangle: Triangle, surface: FitSurface, area: number }
type Item = Vector3 | Face
type Tree = { box: Box3 } & ({ items: Item[] } | { left: Tree, right: Tree })

const vector = (p: FitPoint) => {
  if (p.length !== 3 || !p.every(n => Number.isFinite(n) && Math.abs(n) < 100000))
    throw new Error('Expected finite scan-local coordinates.')
  return new Vector3(...p)
}

// Bound work even for large rooms. A balanced tree works for both point and triangle queries.
function build(items: Item[]): Tree {
  const box = new Box3()
  for (const item of items) {
    if (item instanceof Vector3) box.expandByPoint(item)
    else box.expandByPoint(item.triangle.a).expandByPoint(item.triangle.b).expandByPoint(item.triangle.c)
  }
  if (items.length <= 12) return { box, items }
  const span = box.getSize(new Vector3())
  const axis = span.x >= Math.max(span.y, span.z) ? 'x' : span.y >= span.z ? 'y' : 'z'
  const key = (v: Item) => v instanceof Vector3 ? v[axis] :
    (v.triangle.a[axis] + v.triangle.b[axis] + v.triangle.c[axis]) / 3
  items.sort((a, b) => key(a) - key(b))
  const half = items.length >> 1
  return { box, left: build(items.slice(0, half)), right: build(items.slice(half)) }
}

function nearest(tree: Tree, point: Vector3) {
  let distance = Infinity
  let face: Face | undefined
  const scratch = new Vector3()
  function visit(node: Tree) {
    if ('items' in node) {
      for (const item of node.items) {
        const d = (item instanceof Vector3 ? item : item.triangle.closestPointToPoint(point, scratch)).distanceTo(point)
        if (d < distance) {
          distance = d
          if (!(item instanceof Vector3)) face = item
        }
      }
    } else {
      const a = node.left.box.distanceToPoint(point)
      const b = node.right.box.distanceToPoint(point)
      if (a <= b && a < distance) visit(node.left)
      if (b < distance) visit(node.right)
      if (a > b && a < distance) visit(node.left)
    }
  }
  visit(tree)
  return { distance, face }
}

function stats(samples: FitSample[]): FitStats {
  const distances = samples.flatMap(s => s.distanceM === null ? [] : [s.distanceM]).sort((a, b) => a - b)
  const percentile = (p: number) => distances[Math.ceil(distances.length * p) - 1] ?? null
  return { count: samples.length, within: samples.filter(s => s.state === 'within').length,
    medianM: percentile(.5), p95M: percentile(.95) }
}

function radical(n: number, base: number) {
  let result = 0, place = 1
  while (n > 0) {
    place /= base
    result += (n % base) * place
    n = Math.floor(n / base)
  }
  return result
}

const SAMPLE_LIMIT = 6000
export function evaluateFit({ surfaces, points, toleranceM }: {
  surfaces: FitSurface[], points: FitPoint[], toleranceM: number
}): FitReport {
  if (!(toleranceM >= .005 && toleranceM <= .25)) throw new Error('Choose a tolerance from 5 to 250 mm.')
  if (!points.length || points.length > 100000) throw new Error('Expected 1 to 100,000 observations.')
  const faces: Face[] = []
  const labels = new Map<string, string>()
  let area = 0
  for (const s of surfaces) {
    if (!s.id || labels.has(s.id) || !s.triangles.length || faces.length + s.triangles.length > 4096)
      throw new Error('Use distinct surface IDs and at most 4,096 triangles.')
    labels.set(s.id, s.label)
    for (const [a, b, c] of s.triangles) {
      const triangle = new Triangle(vector(a), vector(b), vector(c))
      const size = triangle.getArea()
      if (!(size > 1e-10)) throw new Error('Invalid surface triangle.')
      area += size
      faces.push({ surface: s, triangle, area: size })
    }
  }
  if (!faces.length) throw new Error('A measured surface is required.')
  const measured = points.map(vector)
  const surfaceTree = build(faces.slice())
  const observation: FitSample[] = [], model: FitSample[] = []
  const count = Math.min(SAMPLE_LIMIT, measured.length)
  for (let i = 0; i < count; ++i) {
    const p = measured[Math.floor((i + .5) * measured.length / count)]!
    const { distance, face } = nearest(surfaceTree, p)
    observation.push({ point: p.toArray(), surfaceId: face!.surface.id, distanceM: distance,
      direction: 'observation', state: distance <= toleranceM ? 'within' : 'deviation' })
  }
  // Sample area, including interiors, regardless of tessellation. Query the entire retained cloud.
  const pointTree = build(measured)
  const n = Math.min(SAMPLE_LIMIT, Math.max(256, Math.ceil(area / .0025)))
  let cursor = 0, end = faces[0]!.area
  for (let i = 0; i < n; ++i) {
    const mark = (i + .5) * area / n
    while (end < mark && cursor + 1 < faces.length) end += faces[++cursor]!.area
    const { triangle: { a, b, c }, surface } = faces[cursor]!
    const u = Math.sqrt(radical(i + 1, 2)), v = radical(i + 1, 3)
    const p = a.clone().multiplyScalar(1 - u).addScaledVector(b, u * (1 - v)).addScaledVector(c, u * v)
    const { distance } = nearest(pointTree, p)
    // A distant return is absence of support. Occlusion, clutter or sampling density can all explain it.
    model.push({ point: p.toArray(), surfaceId: surface.id, direction: 'model', distanceM: distance,
      state: distance <= toleranceM ? 'within' : 'unsupported' })
  }
  return summarise(observation, model, toleranceM, labels)
}

/** Reuse distances across tolerance changes. Rebuilding the baseline from
 * a shifted mesh would erase the original reference. */
export function recheckFit(report: FitReport, surfaces: FitSurface[], toleranceM: number): FitReport {
  if (report.toleranceM === toleranceM) return report
  if (!(toleranceM >= .005 && toleranceM <= .25)) throw new Error('Choose a tolerance from 5 to 250 mm.')
  const observation: FitSample[] = [], model: FitSample[] = []
  for (const sample of report.samples) {
    const measured = sample.direction === 'observation'
    const within = sample.distanceM !== null && sample.distanceM <= toleranceM
    const bucket = measured ? observation : model
    bucket.push({ ...sample, state: within ? 'within' : measured ? 'deviation' : 'unsupported' })
  }
  return summarise(observation, model, toleranceM, new Map(surfaces.map(s => [s.id, s.label])))
}

function summarise(observation: FitSample[], model: FitSample[], toleranceM: number, labels: Map<string, string>): FitReport {
  const samples = [...observation, ...model]
  const target = model.reduce<FitSample | undefined>((worst, s) => s.state === 'unsupported' &&
    (s.distanceM ?? 0) > (worst?.distanceM ?? 0) ? s : worst, undefined)
  // Prioritise an unsupported patch. An outlier in the middle of a room can be furniture.
  const mismatch = observation.find(s => s.state === 'deviation')
  const chosen = target ?? mismatch
  const next: FitTarget | null = chosen ? {
    point: chosen.point, surfaceId: chosen.surfaceId, label: labels.get(chosen.surfaceId)!,
    state: target ? 'unsupported' : 'deviation',
    guidance: target ? 'Aim at the marked patch from a clear second angle. Check for obstructions.'
      : 'Inspect the marked return from another angle. Check for furniture or a shifted surface.',
  } : null
  return { observation: stats(observation), model: stats(model), samples, next, toleranceM }
}
