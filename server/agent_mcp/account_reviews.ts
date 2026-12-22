/** Operator-provided pins only. No paths, identity grants or photo access.
 * The account source must resolve both live sidecars under the same subject. */
import { z } from 'zod'
import { floorProjection, referenceSurfaces, reviewedPoint, reviewSchema } from './evidence_geometry.ts'
import { applyReviews, projectScan } from './scan_evidence.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const pin = z.strictObject({
  scan: z.enum(['A', 'B']),
  metadataSha256: digest,
  planSha256: digest,
  ids: z.array(z.string().min(1).max(256)).min(1).max(100),
  review: reviewSchema,
})
const registry = z.strictObject({ version: z.literal(1), scans: z.tuple([pin, pin]) })
export type AccountReviews = z.infer<typeof registry>
type Pin = AccountReviews['scans'][number]

export function parseAccountReviews(data: unknown): AccountReviews {
  try {
    const config = registry.parse(data)
    const [a, b] = config.scans
    const fixed = config.scans.find((p) => p.scan === p.review.reference)
    if (
      !fixed ||
      a.scan === b.scan ||
      a.metadataSha256 === b.metadataSha256 ||
      a.planSha256 === b.planSha256 ||
      Object.keys(fixed.review.transforms).length
    )
      throw Error()
    referenceSurfaces(fixed.review)
    for (const { ids, scan, review } of config.scans) {
      const assigned = review.groups.flatMap((g) => g.objectIds)
      const same = scan === fixed.scan
      if (
        review.reference !== fixed.scan ||
        review.referenceEpoch !== fixed.review.referenceEpoch ||
        (!same && review.surfaces?.length) ||
        new Set(ids).size !== ids.length ||
        assigned.length !== ids.length ||
        new Set(assigned).size !== ids.length ||
        !assigned.every((id) => ids.includes(id))
      )
        throw Error()
      // Validate baseline, single-epoch observations and withheld projections
      // at startup too. Do not propagate schema issues that may contain private data.
      for (const group of review.groups) {
        const { u, v, up } = reviewedPoint(group, review, same)
        if (![u, v, up].every((n) => Math.abs(n) <= 10000)) throw Error()
      }
    }
    return config
  } catch {
    throw Error('Invalid account review registry')
  }
}

export interface PinnedWalk {
  alias: string
  pin: Pin
  metadata: Record<string, unknown>
  plan: Record<string, unknown>
  tags: Map<string, { id: string; label: string; confidence?: number }>
}

/** Never return registry keys, original tag IDs, the transforms or camera tracks.
 * Reuse the offline geometry checks. Raw account objects keep their own frame. */
export function projectAccountReviews(source: PinnedWalk, peer: PinnedWalk) {
  if (source.alias === peer.alias || source.pin.scan === peer.pin.scan) return
  const pair = [source, peer]
  const reference = pair.find((candidate) => candidate.pin.scan === source.pin.review.reference)
  if (!reference) return
  const [walk] = applyReviews(
    pair.map(({ pin, metadata, plan }) => ({
      walk: projectScan(pin.scan, metadata, plan, pin.ids, []),
      ids: pin.ids,
      review: pin.review,
      metadata,
      plan,
    })),
  )
  if (!walk) return
  const landmarks = walk.objects.map((point, index) => {
    const group = source.pin.review.groups[index]!
    const sourceTags = group.objectIds.map((key) => {
      const tag = source.tags.get(key)
      if (!tag || tag.label !== point.label) throw Error('Unavailable reviewed tag')
      return { id: tag.id, confidence: tag.confidence }
    })
    const patch = floorProjection(point.u, point.v, walk.outlines)
    return {
      label: point.label,
      landmark: group.landmark,
      sourceTags,
      u: point.u,
      v: point.v,
      up: point.up,
      aboveFloorM: point.aboveFloorM,
      observations: point.observations,
      insideMappedFloor: patch?.inside ?? null,
      floorPatchOffsetM: patch?.edgeOffsetM,
      nearbySurfaces: point.nearbySurfaces,
    }
  })
  return { frame: reference.alias, landmarks }
}
