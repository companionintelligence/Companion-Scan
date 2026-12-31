import { z } from 'zod'
import { triangulate } from '../agent_mcp/evidence_geometry.ts'

const pair = z.tuple([z.array(z.unknown()).min(4).max(64), z.array(z.unknown()).min(4).max(64)])
const reference = z.strictObject({
  basis: z.enum(['tape', 'calibrated-depth']),
  metres: z.number().min(0.1).max(100),
  tracks: pair,
})
const input = z.strictObject({
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
  objectId: z.string().min(1).max(256),
  dimension: z.enum(['width', 'height', 'depth']),
  calibration: reference,
  check: reference,
  target: pair,
})

/** Fixed-pose landmark refinement. Each endpoint has both fit and held-out
 * views. The check measurement is excluded from fitting the scale factor. */
export function proposeDimension(raw: unknown, revision: string, objectIds: ReadonlySet<string>) {
  const request = input.parse(raw)
  if (request.sourceRevision !== revision || !objectIds.has(request.objectId)) throw Error('Stale or unknown object')
  let epoch: number | undefined
  let maxHeldOutFraction = 0
  const used: number[][] = []
  function measure(tracks: z.infer<typeof pair>) {
    const [a, b] = tracks.map((track) => {
      const mark = triangulate(track)
      epoch ??= mark.epoch
      if (epoch !== mark.epoch) throw Error('Independent tracking epochs')
      maxHeldOutFraction = Math.max(maxHeldOutFraction, mark.heldOut)
      return mark.point
    })
    const dist = (p: number[], q: number[]) => Math.hypot(...p.map((v, i) => v - q[i]))
    if (
      used.some(
        (p, i) =>
          i % 2 === 0 &&
          ((dist(a, p) < 0.01 && dist(b, used[i + 1]) < 0.01) || (dist(b, p) < 0.01 && dist(a, used[i + 1]) < 0.01)),
      )
    )
      throw Error('Use independent dimensions')
    used.push(a, b)
    const size = dist(a, b)
    if (!(size >= 0.02 && size <= 200)) throw Error('Invalid landmark distance')
    return size
  }
  const calibrated = measure(request.calibration.tracks)
  const factor = request.calibration.metres / calibrated
  const checkPredictedM = measure(request.check.tracks) * factor
  const checkMeasuredM = request.check.metres
  const residualM = Math.abs(checkPredictedM - checkMeasuredM)
  const measuredM = measure(request.target) * factor
  const accepted = residualM <= Math.min(0.05, 0.02 * checkMeasuredM) && factor >= 0.5 && factor <= 2
  // The returned proposal contains neither the camera tracks nor private images.
  return {
    sourceRevision: revision,
    objectId: request.objectId,
    dimension: request.dimension,
    status: accepted ? 'needs-review' : 'scale-discrepancy',
    proposedM: accepted ? measuredM : null,
    epoch,
    scaleFactor: factor,
    scaleBasis: request.calibration.basis,
    checkBasis: request.check.basis,
    checkPredictedM,
    checkMeasuredM,
    residualM,
    maxHeldOutFraction,
  }
}
