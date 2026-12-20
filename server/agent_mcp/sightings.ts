/** Photo-only evidence. A detector can see the same object in many frames.
 * No score, overlap or number of 2D boxes implies a 3D identity or a count. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { frameTagRevision, type QuestFrameTags } from '../../src/shared/quest-frame-tags.ts'
import { labelWords, nounKind, scanUnits, type ScanInput } from './place_facts.ts'
import { pageOf } from './answer_contract.ts'
import { rescanSide } from '../plan_review.ts'

const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })])
export const searchSightingsInput = z.strictObject({
  place: z.string().trim().min(1).max(256).optional().describe('Place from list_places. Omit only if there is just one.'),
  scan: z.string().trim().min(1).max(256).optional().describe('Scan id from describe_place. By default search all its scans, latest first.'),
  label: z.string().trim().min(1).max(64).optional().describe('A detector label such as "chair", "cups" or "dining table". Omit to see all labels.'),
  since: date.optional().describe('Inclusive scan time, ISO date or timestamp with time zone.'),
  until: date.optional().describe('Exclusive scan time, ISO date or timestamp with time zone.'),
  limit: z.number().int().min(1).max(25).optional().describe('Most sightings to return on a page (default 10).'),
  offset: z.number().int().nonnegative().optional().describe('Use nextOffset with the same filters and revision.'),
  revision: z.string().regex(/^[0-9a-f]{32}$/).optional().describe('The previous search_sightings answer’s revision, required when paging.'),
})
type Query = z.infer<typeof searchSightingsInput>

export function photoSummary(inputs: readonly ScanInput[]) {
  let sightings = 0, taggedPhotos = 0, frames = 0
  const categories = new Set<string>()
  for (const input of inputs) {
    frames += input.frameCount ?? 0
    for (const frame of input.photoTags ?? []) {
      taggedPhotos++
      sightings += frame.detections.length
      for (const detection of frame.detections) categories.add(detection.label)
    }
  }
  return { frames, taggedPhotos, sightings, categories: categories.size }
}

export function readiness(inputs: readonly ScanInput[], positioned: number, review: number) {
  const photos = photoSummary(inputs)
  const metricScans = inputs.filter(input => scanUnits(input) === 'm').length
  const guidance = []
  let unverifiedEdges = 0
  for (const input of inputs) {
    const rooms = input.floorPlan?.plan?.rooms
    if (Array.isArray(rooms)) for (const room of rooms) if (rescanSide(room)) unverifiedEdges++
  }
  if (unverifiedEdges) guidance.push('Check the dashed edge in each flagged floor plan. Photograph both ends and include the floor junction.')
  if (!inputs.length) guidance.push('Save a scan in this Place before asking about its contents.')
  if (photos.sightings) guidance.push('Use search_sightings for unreviewed labels on retained photos. Its matches may show the same item several times.')
  if (inputs.length && !positioned) guidance.push('No positioned objects on record. Capture another angle with depth or add a verified position in the editor.')
  if (review) guidance.push('Review possible duplicate or merged objects before relying on counts.')
  if (metricScans < inputs.length) guidance.push('Check calibration. Some scans have estimated or unknown scale.')
  return { ...photos, positionedObjects: positioned, needsReview: review, metricScans, guidance,
    ...(unverifiedEdges ? { unverifiedEdges } : {}) }
}

const epoch = (input: ScanInput) => Date.parse(input.scan.capturedAt ?? '')
const orderedTime = (input: ScanInput) => Number.isFinite(epoch(input)) ? epoch(input) : -Infinity

/** A bounded page with a revision tied to the search and ordered retained frames.
 * Evidence links use a separate frame-level digest so deleting another frame
 * cannot change the target. Links contain no bearer token or session id. */
export async function searchSightings(place: string, inputs: readonly ScanInput[], query: Query, factsOnly: boolean) {
  const { scan, since, until, label, limit = 10, offset = 0 } = query
  const start = since ? Date.parse(since) : -Infinity
  const end = until ? Date.parse(until) : Infinity
  if (!(start < end)) return 'Choose a time range with since before until.'
  if (scan && !inputs.some(input => input.scan.scanId === scan)) return 'That scan is unavailable in this Place. Use describe_place to select one.'
  if (offset && !query.revision) return 'Include the search revision with nextOffset, or restart at offset 0.'
  const chosen = inputs.filter(input => (!scan || scan === input.scan.scanId)
    && ((!since && !until) || (epoch(input) >= start && epoch(input) < end)))
    .sort((a, b) => orderedTime(b) - orderedTime(a) || a.scan.scanId.localeCompare(b.scan.scanId))
  const words = labelWords(label).map(nounKind)
  if (label && !words.length) return 'Provide a label such as chair.'
  const matchCache = new Map<string, boolean>()
  function matches(text: string) {
    if (!words.length) return true
    const previous = matchCache.get(text)
    if (previous !== undefined) return previous
    const targets = labelWords(text).map(nounKind)
    const matched = words.every(word => targets.includes(word))
    matchCache.set(text, matched)
    return matched
  }

  const hash = createHash('sha256').update(JSON.stringify([place, scan, since, until, label]))
  const selected: Array<{ input: ScanInput; frame: QuestFrameTags; detectionIndex: number }> = []
  const labels = new Map<string, number>()
  let sightings = 0, taggedPhotos = 0
  for (const input of chosen) {
    const { scanId, capturedAt, sessionId } = input.scan
    hash.update(JSON.stringify([scanId, capturedAt, sessionId, input.frameCount, input.photoTags]))
    if (!sessionId) continue
    for (const frame of input.photoTags ?? []) {
      let inPhoto = false
      for (const [detectionIndex, detection] of frame.detections.entries()) {
        if (!matches(detection.label)) continue
        if (sightings >= offset && selected.length < limit) selected.push({ input, frame, detectionIndex })
        labels.set(detection.label, (labels.get(detection.label) ?? 0) + 1)
        inPhoto = true
        sightings++
      }
      if (inPhoto) taggedPhotos++
    }
  }
  const revision = hash.digest('hex').slice(0, 32)
  if (query.revision && revision !== query.revision) return 'The search or its evidence changed. Restart without revision or offset.'
  const rows = pageOf(await Promise.all(selected.map(async ({ input, frame, detectionIndex }) => {
    const { scanId, sessionId } = input.scan
    const detection = frame.detections[detectionIndex]!
    const digest = await frameTagRevision(sessionId!, frame)
    const params = new URLSearchParams({ world: place, scan: scanId, frame: String(frame.index), detection: String(detectionIndex), revision: digest })
    return {
      scan: scanId,
      capturedAt: Number.isFinite(epoch(input)) ? new Date(epoch(input)).toISOString() : null,
      frameIndex: frame.index,
      detectionIndex,
      label: detection.label,
      detectorScore: detection.confidence,
      ...(factsOnly ? {} : { bbox: detection.bbox }),
      review: 'unreviewed' as const,
      inventoryObjectId: null,
      path: `/viewer.html?${params}`,
    }
  })))
  const nextOffset = offset + rows.length < sightings ? offset + rows.length : null
  return {
    place, revision, nextOffset, scansSearched: chosen.length,
    sightings, taggedPhotos, categories: labels.size, uniqueObjects: null,
    byLabel: Array.from(labels, ([name, count]) => ({ label: name, sightings: count })),
    rows,
    notes: [
      'These photos have no inventory identity link. Keep photo examples separate from named objects and their observation IDs. Never match by order, label or box. Copy the viewer path exactly.',
      'Unreviewed 2D photo detections only. Detector scores do not measure distance or identity. Repeated sightings can show the same object. Do not infer a location or distinct count.',
      'Only retained tagged photos are searchable. No match does not establish absence. Open the path in the Scan web app and sign in to inspect it.',
      ...(nextOffset === null ? [] : ['For more, pass nextOffset as offset, revision and the same filters.']),
    ],
  }
}
