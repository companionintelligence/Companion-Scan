/** A follow-up starts with a specific dated sighting. The handle names evidence,
 * never a credential. Rebuild the entire answer from currently authorized inputs. */
import { lowestConfidence } from '../agent_mcp/answer_contract.ts'
import { createHash } from 'node:crypto'
import { combinedErrorM, displacementClaim } from '../../src/shared/displacement.ts'
import type { WorldProject } from '../../src/world/types.ts'
import type { SavedSightings } from './saved_sightings.ts'

type Row = SavedSightings['rows'][number]
type Place = Pick<WorldProject, 'worldId' | 'projectId'>

export function walkKey(place: Place, scanId: string) {
  return createHash('sha256').update(JSON.stringify(['scan-walk-v1', place.worldId, place.projectId, scanId])).digest('hex').slice(0, 32)
}

/** A new visit changes the sighting-card revision. Bind the checkpoint to the
 * original observation instead. Never look it up by kind or a nearest point. */
export function checkpoint(place: Place, row: Row) {
  const { scanId, targetId, observationId } = row.observation
  return createHash('sha256').update(JSON.stringify(['scan-check-v1', place.worldId, place.projectId,
    scanId, targetId, observationId, row.time, row.citation.kind, row.observation.worldPos])).digest('hex').slice(0, 32)
}

export function revisitIndex(place: Place, memory: SavedSightings) {
  const byCheck = new Map<string, Row | null>()
  for (const row of memory.rows) {
    const id = checkpoint(place, row)
    byCheck.set(id, byCheck.has(id) ? null : row)
  }
  return (id: string) => {
    const first = byCheck.get(id)
    if (!first) return null
    const start = first.citation
    const unresolved = (next: string) => ({ start, state: 'pending' as const, next })
    if (!first.dated) return unresolved('Verify the original capture date before comparing visits.')
    if (start.needsReview || !first.point)
      return unresolved('Check the original tag and its depth before comparing visits.')
    const later = memory.rows.filter(r => r.objectId === first.objectId && r.time > first.time)
    const end = later[0]
    if (!end)
      return unresolved('Capture another walk with the same floor marks. Include the item, a distinctive detail and a fixed landmark.')
    const a = first.point, b = end.point
    if (!end.dated || end.citation.kind !== start.kind || end.citation.needsReview || later[1]?.time === end.time ||
      !b || a.scope !== b.scope || a.scan === b.scan || (a.session && a.session === b.session))
      return unresolved('Check the object match, dates and room alignment. Use two separate walks with the same measured reference.')
    const distance = Math.hypot(...a.xyz.map((x, i) => x - b.xyz[i]!))
    if (!Number.isFinite(distance)) return unresolved('Check both measured positions.')
    const change = displacementClaim(distance, combinedErrorM(a.accuracyM, b.accuracyM), 'shared')
    const next = change.status === 'moved'
      ? 'The positions differ beyond the reported error. Check both views for lookalikes before inferring a move.'
      : change.status === 'within_error'
        ? 'The difference is within the measurement threshold. Check a distinctive detail in both views.'
        : 'Measurement accuracy is unknown. Check both views and their calibration before inferring a move.'
    return { start, state: 'compare' as const, next, change,
      later: { ...end.citation, confidence: lowestConfidence([a.confidence, b.confidence]), fromReference: start.reference, from: 'first sighting',
        distanceM: Number(distance.toFixed(3)) } }
  }
}

/** No editor reference, account state, place name, arbitrary text or raw coordinates. */
export function agentRevisit(review: NonNullable<ReturnType<ReturnType<typeof revisitIndex>>>) {
  const receipt = ({ kind, capturedAt, confidence, measured, needsReview }: Row['citation']) =>
    ({ kind, capturedAt, confidence, measured, needsReview })
  return { state: review.state, next: review.next, original: receipt(review.start),
    ...(review.state === 'compare' ? { later: receipt(review.later), displacement: review.change } : {}),
    limit: 'Historical scan evidence only. Confirm the match with the person. No current location or completed action is established.' }
}
