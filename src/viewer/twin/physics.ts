import type { Inferred, Kind, Observed, Proposed, Triple, Vec } from './types.ts'

const mm = (n: number) => Math.round(n * 1000) / 1000
const axes = [0, 2] as const
const tolerance = 1e-7
type Placement = { value: Proposed } | { error: string }

// All footprints are axis-aligned. Model contact at rest, with no impulse or friction estimate.
function footprint(a: Vec, b: Vec, sa: Vec, sb: Vec) {
  const delta = (i: 0 | 2) => Math.abs(a[i] - b[i])
  if (axes.some(i => delta(i) >= (sa[i] + sb[i]) / 2 - tolerance)) return 'clear'
  if (axes.every(i => delta(i) + sa[i] / 2 <= sb[i] / 2 + tolerance)) return 'inside'
  return 'overlap'
}

export function infer(observed: Observed): Inferred {
  const { table, book, chair } = observed.objects
  const sizesM: Triple<Vec> = { book: [.24, .04, .17], chair: [.46, .90, .48], table: [1.2, .75, .8] }
  const floorY = mm(((table.positionM[1] - sizesM.table[1] / 2) + (chair.positionM[1] - sizesM.chair[1] / 2)) / 2)
  const contact = footprint(book.positionM, table.positionM, sizesM.book, sizesM.table)
  const height = book.positionM[1] - sizesM.book[1] / 2 - floorY
  const near = Math.min(.15, .03 + book.accuracyM + table.accuracyM)
  const bookSupport = contact === 'inside' && Math.abs(height - sizesM.table[1]) <= near ? 'table'
    : contact === 'clear' && Math.abs(height) <= near ? 'floor' : 'unknown'
  return { method: 'support-boxes-v1', floorY, sizesM, bookSupport }
}

function settle(source: Observed, model: Inferred, points: Triple<Vec>, movingTableOverBook = false): Placement {
  const { floorY, sizesM: size } = model
  const center = source.objects.table.positionM
  const rest = (kind: Kind, base: number): Vec => [points[kind][0], mm(base + size[kind][1] / 2), points[kind][2]]
  const table = rest('table', floorY)
  const chair = rest('chair', floorY)
  const contact = footprint(points.book, table, size.book, size.table)
  const bookSupport = contact === 'inside' ? 'table' : 'floor'
  const book = rest('book', floorY + (bookSupport === 'table' ? size.table[1] : 0))
  const positionsM = { table, chair, book }
  for (const kind of ['table','chair','book'] as const) {
    const p = positionsM[kind]
    if (p.some(n => !Number.isFinite(n) || Math.abs(n) > 1000) ||
        axes.some(i => Math.abs(p[i] - center[i]) + size[kind][i] / 2 > 2.8 + tolerance)) {
      return { error: 'Outside the model. Stay within 2.8 m of the original table.' }
    }
  }
  if (footprint(chair, table, size.chair, size.table) !== 'clear') return { error: 'The chair would intersect the table.' }
  if (footprint(book, chair, size.book, size.chair) !== 'clear') return { error: 'The book and chair would overlap.' }
  if (movingTableOverBook && contact !== 'clear') return { error: 'Move the book off the floor here first.' }
  if (contact === 'overlap') return { error: 'Place the whole book on the table or clear of its edge.' }
  return { value: { positionsM, bookSupport } }
}

export function baseline(source: Observed, model: Inferred): Placement {
  const { table, chair, book } = source.objects
  return settle(source, model, { table: table.positionM, chair: chair.positionM, book: book.positionM })
}

export function move(source: Observed, model: Inferred, prior: Proposed, kind: Kind, x: number, z: number): Placement {
  const before = prior.positionsM[kind]
  const next: Vec = [mm(x), before[1], mm(z)]
  const points = { ...prior.positionsM, [kind]: next }
  if (kind === 'table' && prior.bookSupport === 'table') {
    const [bx, by, bz] = points.book
    points.book = [mm(bx + next[0] - before[0]), by, mm(bz + next[2] - before[2])]
  }
  return settle(source, model, points, kind === 'table' && prior.bookSupport === 'floor')
}
