/** Build a single observation from the caller's saved scan. The browser supplies
 * a selection, never a position, identifier, time or provenance for Memory. */
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { PlaceArea, WorldProject } from '../../src/world/types.ts'
import { oneLine } from '../agent_mcp/answer_contract.ts'
import { comparable } from '../agent_mcp/nearby_memory.ts'
import type { ScanInput } from '../agent_mcp/place_facts.ts'
import type { Observed, Recorded } from '../../src/viewer/twin/types.ts'
import { savedSightings } from './saved_sightings.ts'

const scanId = z.string().min(1).max(256)
export const activityRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), scanId }),
  z.strictObject({ action: z.literal('twin'), scanId }),
  z.strictObject({
    action: z.literal('confirm'), scanId, reference: z.string().regex(/^[0-9a-f]{32}$/),
    includePosition: z.boolean(), confirmed: z.literal(true),
  }),
])
const id = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
const name = (value: string) => oneLine(value).slice(0, 160).trim()
const timestamp = z.iso.datetime({ offset: true })

export function activitySelection(world: WorldProject, subject: string, input: ScanInput,
  areas: PlaceArea[], query: z.infer<typeof activityRequest>) {
  const { scan, meta } = input
  const captured = timestamp.safeParse(meta['capturedAt'])
  if (scan.scanId !== query.scanId || !captured.success || !scan.capturedAt ||
    Date.parse(captured.data) !== Date.parse(scan.capturedAt) || captured.data.startsWith('0000')) return null
  const room = areas.find(a => a.areaId === scan.areaId && a.kind === 'room')
  if (!room || !name(room.name) || !name(world.name) || name(room.name).endsWith(' · upload times')) return null
  const simulated = meta['simulated'] === true || meta['simulation'] != null
    ? true : meta['simulated'] === false ? false : null
  const about = {
    placeName: name(world.name), roomName: name(room.name),
    observedAt: new Date(scan.capturedAt).toISOString(), simulated,
  }
  const { rows, inventory } = savedSightings(world, [input], areas)
  const labels = new Map(inventory.things.map(({ object }) => [object.id, name(object.label)]))
  const measured = !!scan.calibrationFrameId && !scan.calibrationOutsidePlaceFrame && comparable(input, world)
  const choices = rows.flatMap(row => {
    const { observation, citation, point, objectId } = row
    const label = labels.get(objectId)
    if (citation.needsReview || !label || observation.scanId !== scan.scanId) return []
    const canLocate = measured && point?.accuracyM != null && point.accuracyM >= 0 && point.accuracyM <= 1e6 &&
      point.xyz.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6)
    // Include account, room and origin. A new session with a different subject never inherits an old approval.
    const reference = id('review', subject, about, room.areaId, citation.reference, label, canLocate)
    return [{ reference, label, canLocate, targetId: observation.targetId, row }]
  })
  if (!choices.length || choices.length > 200) return null
  if (query.action === 'list') return { ...about, choices: choices.map(({ row: _, ...item }) => item) }
  if (query.action === 'twin') {
    // Keep prototypes out of the visit/revision ledger. Never choose between competing sightings.
    const pick = (pattern: RegExp) => {
      const matches = choices.filter(c => pattern.test(c.label))
      if (matches.length !== 1) return
      const { row, canLocate, reference } = matches[0]!
      const point = row.point
      if (!canLocate || !point || point.accuracyM == null || point.accuracyM > 10 ||
          point.xyz.length !== 3 || point.xyz.some(n => Math.abs(n) > 1000)) return
      const item: Recorded = {
        objectId: id('twin-object-v1', world.worldId, subject, row.objectId),
        positionM: [point.xyz[0]!, point.xyz[1]!, point.xyz[2]!], accuracyM: point.accuracyM,
      }
      return { item, reference }
    }
    const table = pick(/^(dining )?table$/i)
    const chair = pick(/^chair$/i)
    const book = pick(/^(library )?book$/i)
    if (!book || !chair || !table || about.roomName.length > 120 ||
        /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(about.roomName)) return null
    const twinSource: Observed = {
      sourceId: id('twin-source-v1', world.worldId, subject, scan.scanId, scan.calibrationFrameId, book, chair, table),
      roomName: about.roomName, observedAt: about.observedAt, simulated,
      objects: { book: book.item, chair: chair.item, table: table.item },
    }
    return { twinSource }
  }
  const choice = choices.find(item => item.reference === query.reference)
  if (!choice || (query.includePosition && !choice.canLocate)) return null
  const { observation, point } = choice.row
  const placeId = id('place', world.worldId, world.visitSource ??= randomUUID())
  // A one-object save must never overwrite a full visit or another observation.
  const visitId = id('single-sighting-v1', placeId, subject, scan.scanId, observation.targetId)
  const located = query.includePosition && point
  return { visit: {
    ...about, visitId, placeId, roomId: id('room', placeId, room.areaId, null),
    aligned: !!located, frameId: located ? id('frame', placeId, scan.calibrationFrameId) : null,
    objects: [{
      objectId: id('thing', placeId, choice.row.objectId), label: choice.label, confirmed: true,
      positionM: located ? located.xyz : null, accuracyM: located ? located.accuracyM : null,
      earth: null, evidenceId: null,
    }],
  } }
}

type Selection = NonNullable<ReturnType<typeof activitySelection>>
/** Persist just an opaque revision and digest under the world lock, as in versionPair. */
export function activityPacket(world: WorldProject, selected: Extract<Selection, { visit: unknown }>) {
  const { visit } = selected
  const versions = world.visitVersions ??= {}
  const hash = id(visit)
  const prior = versions[visit.visitId]
  const revision = prior?.hash === hash ? prior.revision : (prior?.revision ?? 0) + 1
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) throw new Error('Invalid revision')
  versions[visit.visitId] = { hash, revision }
  return { schema: 'companion.activity.v1', visit: { ...visit, revision } }
}
