/** A position difference and a claim of movement are distinct. The enclosing
 * visit row or citation owns the two dated evidence references and subject.
 * Only call this after matching one identity in two comparable visits. */
export const MIN_DISPLACEMENT_M = .15
export const displacementStatuses = ['moved','within_error','estimated','unverified'] as const
export const displacementReasons = [
  'above-error','below-threshold','overlapping-error','automatic-fit',
  'unverified-frame','missing-distance','missing-accuracy','unsupported-fit',
] as const

export type DisplacementClaim = {
  kind: 'displacement'
  version: 1
  unit: 'm'
  status: typeof displacementStatuses[number]
  reason: typeof displacementReasons[number]
  distanceM: number | null
  uncertaintyM: number | null
}

const valid = (n: number | null): n is number => n !== null && Number.isFinite(n) && n >= 0

/** Never use a zero fit residual, GPS accuracy or label confidence in place
 * of the registration tolerance. A separation residual can be signed. */
export function registrationAccuracyM(scan: {
  calibrationToleranceM?: number | null
  calibrationFitMaxM?: number | null
  calibrationResidualM?: number | null
}): number | null {
  const tolerance = scan.calibrationToleranceM ?? null
  const residual = scan.calibrationResidualM ?? 0
  const maximum = scan.calibrationFitMaxM ?? 0
  if (!valid(tolerance) || !tolerance || !valid(maximum) || !Number.isFinite(residual)) return null
  return Math.max(tolerance, maximum, Math.abs(residual))
}

export function combinedErrorM(a: number | null, b: number | null): number | null {
  return valid(a) && valid(b) && Number.isFinite(a+b) ? a+b : null
}

export function displacementClaim(
  distanceM: number | null, uncertaintyM: number | null,
  frame: 'shared' | 'automatic' | 'unverified', independent = false,
): DisplacementClaim {
  const result = (status: DisplacementClaim['status'], reason: DisplacementClaim['reason']): DisplacementClaim => ({
    kind:'displacement', version:1, unit:'m', status, reason,
    distanceM:status === 'unverified' ? null : distanceM,
    uncertaintyM:frame !== 'unverified' && valid(uncertaintyM) ? uncertaintyM : null,
  })
  if (frame === 'unverified') return result('unverified','unverified-frame')
  if (!valid(distanceM)) return result('unverified','missing-distance')
  if (!valid(uncertaintyM)) return result('unverified','missing-accuracy')
  if (frame === 'automatic') return independent && distanceM > MIN_DISPLACEMENT_M + uncertaintyM
    ? result('estimated','automatic-fit') : result('unverified','unsupported-fit')
  if (distanceM < MIN_DISPLACEMENT_M) return result('within_error','below-threshold')
  if (distanceM <= uncertaintyM) return result('within_error','overlapping-error')
  return result('moved','above-error')
}
