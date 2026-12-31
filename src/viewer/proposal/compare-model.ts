import { MAX_ROOM_BYTES, readProposal, type Proposal } from './model.ts'

export type Label = { id: string; label: string; editable: boolean; views: number; triangles: number }
export type Visit = { proposal: Proposal; labels: Map<number, Label>; digest: string }
export type Pair = {
  moving: Visit
  reference: Visit
  transform: number[]
  regions: number
  checks: number
  held: number
  matches: number
  inliers: number
  residual: number
}

const fixed = new Set([
  'Upper cabinets',
  'Lower cabinets',
  'Countertop',
  'Island',
  'Sink',
  'Dishwasher',
  'Range',
  'Oven',
  'Microwave',
  'Refrigerator',
])
const categories = new Set([
  ...fixed,
  'Toaster oven',
  'Pan',
  'Chair',
  'Stool',
  'Table',
  'Sofa',
  'Lamp',
  'Other furniture',
  'Blender',
  'Coffee maker',
  'Plate',
  'Bowl',
  'Basket',
  'Bin',
  'Kettle',
])
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Choose matching, unedited Scan proposals and their accepted alignment reports.')
}
const finite = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 100000
const count = (x: unknown): x is number => finite(x) && Number.isInteger(x) && x >= 0
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0)

export function registration(doc: Record<string, unknown>) {
  const {
    scale,
    regions,
    heldOutMatches: checks,
    heldOutInliers: held,
    matches,
    inliers,
    medianErrorFraction: residual,
    p90ErrorFraction: p90,
    movingToReference: m,
  } = doc
  check(
    doc.reason === 'review-required' &&
      doc.schema === 'companion.visit-alignment.v1' &&
      doc.measured === false &&
      doc.accepted === true,
  )
  check(
    count(matches) &&
      count(inliers) &&
      matches <= 700 &&
      matches >= inliers &&
      inliers >= Math.max(18, 0.15 * matches) &&
      count(regions) &&
      regions >= 3 &&
      regions <= Math.min(36, inliers / 2),
  )
  check(
    count(checks) &&
      count(held) &&
      held >= Math.max(4, 0.1 * checks) &&
      inliers - held >= 12 &&
      checks === Math.ceil(matches / 4) &&
      checks >= held &&
      checks <= matches &&
      matches - checks >= inliers - held,
  )
  check(
    finite(residual) && finite(p90) && residual >= 0 && residual <= p90 && residual <= 0.009 && p90 <= 0.014,
  )
  check(finite(doc.regionDriftFraction) && doc.regionDriftFraction >= 0 && doc.regionDriftFraction <= 0.04)
  check(finite(scale) && scale >= 0.01 && scale <= 100 && Array.isArray(m) && m.length === 4)
  check(m.every((row) => Array.isArray(row) && row.length === 4 && row.every(finite)))
  check(m[3].every((x: number, i: number) => x === (i === 3 ? 1 : 0)))
  const axes = m.slice(0, 3).map((row) => row.slice(0, 3).map((x: number) => x / scale))
  axes.forEach((axis, i) =>
    axes.forEach((other, j) => check(Math.abs(dot(axis, other) - Number(i === j)) < 1e-5)),
  )
  const [a, b, c] = axes
  check(dot(c, [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]) > 0.9999)
  return { transform: m.flat() as number[], regions, checks, held, matches, inliers, residual }
}

// A report can bind labels to an existing part, never change its geometry or unlock it.
export function attachLabels(visit: Visit, rows: unknown) {
  check(Array.isArray(rows) && rows.length <= Math.min(32, visit.proposal.parts.length))
  const labels = new Map<number, Label>()
  for (const entry of rows) {
    check(
      entry &&
        categories.has(entry.label) &&
        count(entry.views) &&
        entry.views >= 2 &&
        entry.views <= 16 &&
        (!entry.editable || !fixed.has(entry.label)),
    )
    const index = visit.proposal.parts.findIndex((p) => p.name.toLowerCase().replace(' ', '-') === entry.id)
    check(index >= 0 && !labels.has(index))
    const part = visit.proposal.parts[index]
    check(
      entry.triangles >= 3 &&
        part.editable === entry.editable &&
        entry.triangles === part.vertices.length / 9,
    )
    labels.set(index, entry)
  }
  visit.labels = labels
}

// Reject an inconsistent report even if it names two genuine files. This is a
// necessary overlap check only. It cannot authenticate the reported fit.
function bounds(model: Proposal, matrix?: number[]) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity]
  for (const { vertices: v, position: p } of model.parts) {
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i] + p[0],
        y = v[i + 1] + p[1],
        z = v[i + 2] + p[2]
      for (let axis = 0; axis < 3; axis++) {
        const k = axis * 4
        const value = matrix
          ? x * matrix[k] + y * matrix[k + 1] + z * matrix[k + 2] + matrix[k + 3]
          : v[i + axis] + p[axis]
        lo[axis] = Math.min(lo[axis], value)
        hi[axis] = Math.max(hi[axis], value)
      }
    }
  }
  return { lo, hi }
}

export async function readBundle(files: Blob[]): Promise<Pair[]> {
  check(files.length >= 3 && files.length <= 8)
  const models = new Map<string, Visit>()
  const reports: Record<string, unknown>[] = []
  for (const file of files) {
    check(file.size > 0 && file.size <= MAX_ROOM_BYTES)
    const magic = await file.slice(0, 4).text()
    if (magic === 'glTF') {
      check(models.size < 3)
      const buffer = await file.arrayBuffer()
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('')
      check(!models.has(digest))
      models.set(digest, { proposal: readProposal(buffer), labels: new Map(), digest })
    } else {
      check(file.size <= 256 * 1024)
      const row = JSON.parse(await file.text())
      check(row && typeof row === 'object')
      reports.push(row)
    }
  }
  const labeled = new Set<Visit>(),
    pairs: Pair[] = []
  for (const report of reports) {
    if (report.schema === 'companion.room-segments.v1') {
      const model = models.get(report.modelSha256 as string)
      check(model && report.measured === false && !labeled.has(model))
      attachLabels(model, report.segments)
      labeled.add(model)
    } else {
      const a = models.get(report.movingSHA256 as string)
      const b = models.get(report.referenceSHA256 as string)
      check(a && b && a !== b && !pairs.some((p) => p.reference !== b || p.moving === a))
      const fit = registration(report)
      const source = bounds(a.proposal, fit.transform)
      const target = bounds(b.proposal)
      check(source.lo.every((v, i) => v <= target.hi[i] && source.hi[i] >= target.lo[i]))
      pairs.push({ moving: a, reference: b, ...fit })
    }
  }
  check(pairs.length > 0 && models.size === pairs.length + 1)
  return pairs
}
