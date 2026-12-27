/** Owner-reviewed, metadata-only snapshots of the two visits shown in the editor. */
import { createHash, randomUUID } from 'node:crypto'
import { objectEarthFrame } from '../../src/world/object-earth.ts'
import type { PlaceArea, WorldProject } from '../../src/world/types.ts'
import { oneLine } from '../agent_mcp/answer_contract.ts'
import { compareVisits, editorComparison } from '../agent_mcp/compare_visits.ts'
import { measuredMemory } from '../agent_mcp/nearby_memory.ts'
import { placeObjects, walkEnds, type ScanInput } from '../agent_mcp/place_facts.ts'
import { z } from 'zod'

export const transferRequest = editorComparison.pick({ earlierScan: true, laterScan: true, revision: true })
  .required().extend({ includeEarth: z.boolean() }).strict()

const id = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32)
const name = (value: string) => oneLine(value).slice(0, 160).trim() || 'Unnamed'
const captureTime = z.iso.datetime({ offset: true })

/** Coordinates belong to the actual sighting. Never substitute a representative Thing position or device GPS. */
export function visitPair(world: WorldProject, scans: ScanInput[], areas: PlaceArea[], query: z.infer<typeof transferRequest>) {
  const { earlierScan, laterScan, revision, includeEarth } = query
  const comparison = compareVisits(world, scans, { earlierScan, laterScan, revision }, true)
  if (comparison.status !== 'available' || !('earlier' in comparison)) return null
  const selected = [comparison.earlier, comparison.later]
  const inventory = placeObjects(world, scans)
  const points = measuredMemory(world.worldId, inventory, scans, walkEnds(scans))
  const labels = new Map(inventory.things.map(({ object }) => [object.id, object.label]))
  const placeId = id('place', world.worldId, world.visitSource ??= randomUUID())
  const visits = []
  for (const end of selected) {
    const input = scans.find(item => item.scan.scanId === end.scan)
    if (!input) return null
    // The Place manifest falls back to exportedAt or file mtime for sorting. Only
    // a matching, explicitly dated source can support capture chronology in v1.
    const captured = captureTime.safeParse(input.meta['capturedAt'])
    if (!captured.success || Date.parse(captured.data) !== Date.parse(end.capturedAt) ||
      !/^(?!0000)\d{4}-/.test(end.capturedAt)) return 'capture-time-required' as const
    const { scan } = input
    if (!scan.calibrationFrameId || scan.calibrationOutsidePlaceFrame) return null
    const roomId = id('room', placeId, end.area, end.area ? null : scan.calibrationFrameId)
    const frameId = id('frame', placeId, scan.calibrationFrameId)
    const visitId = id('visit', placeId, scan.scanId)
    const geo = includeEarth ? objectEarthFrame(world, scan) : null
    // Registration tolerance is an error budget, never infer precision from a zero fit residual.
    const tolerance = scan.calibrationToleranceM
    const accuracyM = typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0
      ? Math.max(tolerance, scan.calibrationFitMaxM ?? 0, scan.calibrationResidualM ?? 0) : null
    const objects = points.filter(p => p.scan === end.scan).map(p => {
      const [x, y, z] = p.xyz
      const position = geo?.atScene({ x, y, z })
      const earth = position ? {
        lat: position.lat, lng: position.lng, accuracyM: position.placementAccuracyM,
        approximate: position.approximate || !position.registered || position.placementAccuracyM === null,
      } : null
      return {
        objectId: id('thing', placeId, p.objectId), label: name(labels.get(p.objectId) ?? ''),
        confirmed: true, positionM: p.xyz, accuracyM, earth, evidenceId: id('evidence', visitId, p.id),
      }
    }).sort((a, b) => a.objectId.localeCompare(b.objectId))
    if (!objects.length || objects.length > 200 || new Set(objects.map(o => o.objectId)).size !== objects.length) return null
    visits.push({
      placeId, placeName: name(world.name), roomId,
      roomName: name(areas.find(a => a.areaId === end.area)?.name ?? world.name),
      visitId, observedAt: end.capturedAt, frameId, aligned: true, objects,
    })
  }
  return visits
}

/** Called under the existing world lock. Only digests and counters are persisted, never credentials or payloads. */
export function versionPair(world: WorldProject, visits: Exclude<ReturnType<typeof visitPair>, null | 'capture-time-required'>) {
  const versions = world.visitVersions ??= {}
  const records = visits.map(visit => {
    const hash = id(visit)
    const prior = versions[visit.visitId]
    const revision = prior?.hash === hash ? prior.revision : (prior?.revision ?? 0) + 1
    if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) throw new Error('Invalid visit revision')
    versions[visit.visitId] = { hash, revision }
    return { ...visit, revision }
  })
  return { schema: 'companion.visits.v1', visits: records }
}
