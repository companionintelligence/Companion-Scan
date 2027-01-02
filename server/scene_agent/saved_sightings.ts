/** Editor-only verifiable sources. The Hub sees neither this index nor its keys.
 * Rebuild on every read from saved observations, never from user or assistant history. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { briefKind } from '../../src/shared/scene-tasks.ts'
import type { PlaceArea, WorldProject } from '../../src/world/types.ts'
import { deviceFamily } from '../agent_mcp/compare_visits.ts'
import { kindOf, placeObjects, walkEnds, type ScanInput } from '../agent_mcp/place_facts.ts'
import { comparable, measuredMemory } from '../agent_mcp/nearby_memory.ts'

export const sightingQuery = z.strictObject({
  reference: z.string().regex(/^[a-f0-9]{32}$/),
  fromReference: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  scanIds: z.array(z.string().min(1).max(160)).min(1).max(64)
    .refine(ids => new Set(ids).size === ids.length).optional(),
})

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 32)

export function savedSightings(world: WorldProject, inputs: readonly ScanInput[], areas: PlaceArea[]) {
  const inventory = placeObjects(world, inputs)
  const ends = walkEnds(inputs)
  const scans = new Map(inputs.map(input => [input.scan.scanId, input]))
  const rooms = new Map(areas.map(area => [area.areaId, area.name]))
  const unlinked = new Set(inventory.scansNotMatched)
  const aligned = new Set(inputs.filter(input => comparable(input, world)).map(input => input.scan.scanId))
  const points = measuredMemory(world.worldId, inventory, inputs, ends, aligned)
  const measured = new Map(points.map(point => [point.id, point]))
  // Bind the reference to the selection and every visible endpoint used for
  // comparisons. A changed neighbour or hidden observation invalidates it too.
  const revision = digest([world.worldId, world.projectId, world.georefVersion, world.georeference?.anchorRef,
    world.editPatches, world.sceneGraph?.revision, inputs.map(input => {
      const { scan, registrationStale, frameCount, photoTags } = input
      return [scan.scanId, scan.sessionId, scan.areaId, rooms.get(scan.areaId ?? ''), scan.capturedAt,
        scan.calibrationFrameId, scan.localToWorld, registrationStale, aligned.has(scan.scanId),
        frameCount, deviceFamily(input), photoTags && digest(photoTags)]
    }),
    inventory.things.map(({ object, sightings }) => [object.id, object.label, object.needsReview, sightings]), points])
  const rows = inventory.things.flatMap(({ object, sightings, hidden }) => {
    const kind = briefKind(kindOf(object))
    if (kind === 'object') return []
    const concealed = new Set(hidden?.map(s => s.observationId))
    return sightings.flatMap(s => {
      const input = scans.get(s.scanId)
      if (!input || !s.targetId || unlinked.has(s.scanId) || ends.has(s.scanId) || concealed.has(s.observationId)) return []
      const time = Date.parse(input.scan.capturedAt ?? '')
      if (!Number.isFinite(time)) return []
      const point = measured.get(s.observationId)
      const reference = digest([revision, s.scanId, s.targetId, object.id, s.observationId])
      const citation = {
        reference, kind, capturedAt: new Date(time).toISOString(),
        area: rooms.get(input.scan.areaId ?? '') ?? null, device: deviceFamily(input),
        measured: !!point, confidence: point?.confidence ?? 'low', needsReview: !!object.needsReview,
      }
      // Imported files can inherit a file date. Require the capture record itself
      // to corroborate visit order before comparing positions across walks.
      const actual = input.meta?.['capturedAt']
      const dated = typeof actual === 'string' && Date.parse(actual) === time
      return [{ citation, point, time, dated, objectId: object.id, observation: s }]
    })
  }).sort((a, b) => b.time - a.time)
  const undated = new Set(inputs.filter(({ scan }) => !ends.has(scan.scanId) && !Number.isFinite(Date.parse(scan.capturedAt ?? '')))
    .map(({ scan }) => scan.scanId))
  return { inventory, points, rows, undated }
}

export type SavedSightings = ReturnType<typeof savedSightings>
export type SavedCitation = SavedSightings['rows'][number]['citation']

/** Show one source per category before filling remaining slots with older dates. */
export function supportingExamples(memory: SavedSightings, kinds: string[]) {
  const byKind = kinds.map(kind => memory.rows.filter(r => r.citation.kind === kind))
  return [...byKind.flatMap(group => group.slice(0, 1)), ...byKind.flatMap(group => group.slice(1, 3))]
    .slice(0, 6).map(r => r.citation)
}
