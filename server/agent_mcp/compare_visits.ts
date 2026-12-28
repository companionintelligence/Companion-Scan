/** Compare two dated, aligned walks. Repeated 2D labels are never object identifiers. */
import { createHash } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ThingObservation, WorldProject } from '../../src/world/types.ts'
import { isFiniteVec3 } from '../../src/ar/scene-geometry.ts'
import {
  combinedErrorM, displacementClaim, displacementReasons, displacementStatuses, registrationAccuracyM,
} from '../../src/shared/displacement.ts'
import { comparable, measuredMemory, nearbySightings } from './nearby_memory.ts'
import { THING_MOVED_MIN_M } from '../thing_match.ts'
import { figureSchema, lowestConfidence, pageOf, round, weakestBasis } from './answer_contract.ts'
import type { PlaceSource, SpatialToolHelpers } from './mcp_server.ts'
import { lengthFigure, placeObjects, scanLabel, walkEnds, type ScanInput } from './place_facts.ts'

const selector = z.string().trim().min(1).max(256).optional()
const query = z.strictObject({
  place: selector.describe('Place key from list_places.'),
  earlierScan: selector.describe('Earlier scan ID from describe_place. Defaults to the prior visit in the same filed Area.'),
  laterScan: selector.describe('Later scan ID from describe_place. Defaults to the newest dated visit in that Area.'),
  area: selector.describe('Optional exact Area ID from describe_place.'),
  limit: z.number().int().min(1).max(50).optional(),
  offset: z.number().int().nonnegative().optional(),
  revision: z.string().regex(/^[a-f0-9]{32}$/).optional().describe('Previous compare_visits revision, required for another page.'),
})
type Query = z.infer<typeof query>
// The editor must name both visits explicitly. Never auto-select a visit outside its current view.
export const editorComparison = query.omit({ place: true, area: true }).required({ earlierScan: true, laterScan: true })
const visit = z.object({ scan: z.string(), name: z.string(), capturedAt: z.string(), area: z.string().nullable() })
const sighting = z.object({ scan: z.string(), observation: z.string(), observedAt: z.string().nullable() })
const result = z.object({
  notice: z.string(), place: z.string(), status: z.enum(['available', 'unknown']), notes: z.array(z.string()),
  earlier: visit.optional(), later: visit.optional(), revision: z.string().optional(),
  total: z.number().int(), nextOffset: z.number().int().nullable(),
  rows: z.array(z.object({
    id: z.string(), label: z.string(),
    comparison: z.enum(['unobserved-earlier', 'unobserved-later', 'observed-in-both', 'position-differs', 'needs-review']),
    earlier: sighting.nullable(), later: sighting.nullable(), lastObserved: sighting, distance: figureSchema.nullable(),
    displacement: z.object({
      kind:z.literal('displacement'), version:z.literal(1), unit:z.literal('m'),
      status:z.enum(displacementStatuses), reason:z.enum(displacementReasons),
      distanceM:z.number().nonnegative().nullable(), uncertaintyM:z.number().nonnegative().nullable(),
    }).nullable(),
  })),
})

const time = (input: ScanInput) => Date.parse(input.scan.capturedAt ?? '')
const areaOf = (input: ScanInput) => input.scan.areaId ?? null
const ref = (input: ScanInput) => ({
  scan: input.scan.scanId, name: scanLabel(input), area: areaOf(input), capturedAt: new Date(time(input)).toISOString(),
})
const evidence = (observation: ThingObservation) => ({
  scan: observation.scanId, observation: observation.observationId, observedAt: observation.observedAt,
})

export function compareVisits(world: WorldProject, inputs: ScanInput[], args: Query, editor = false) {
  const endpoint = (observation: ThingObservation) => ({
    ...evidence(observation), ...(editor ? { targetId: observation.targetId } : {}),
  })
  const unavailable = (reason: string) => ({ status: 'unknown', total: 0, rows: [], nextOffset: null, notes: [reason] })
  const ends = walkEnds(inputs)
  const dated = inputs.filter(input => !ends.has(input.scan.scanId) && Number.isFinite(time(input)) &&
    (!args.area || areaOf(input) === args.area)).sort((a, b) => time(b) - time(a))
  const find = (id: string) => dated.find(input => input.scan.scanId === id)
  const earlier = args.earlierScan ? find(args.earlierScan) : undefined
  const b = args.laterScan ? find(args.laterScan) : dated.find(input => !earlier || areaOf(input) === areaOf(earlier))
  const a = args.earlierScan ? earlier : b && dated.find(input => time(input) < time(b) && areaOf(input) === areaOf(b))
  if (!a || !b || time(a) >= time(b) || areaOf(a) !== areaOf(b) || (a.scan.sessionId && a.scan.sessionId === b.scan.sessionId)) {
    return unavailable('Choose two distinct, dated walks in the same filed Area, earlier first. Autosaves of the same walk do not count.')
  }
  if (!comparable(a, world) || !comparable(b, world) || a.scan.calibrationFrameId !== b.scan.calibrationFrameId) {
    return {
      ...unavailable('Both visits need verified metric placement in the same Place frame. Check alignment and calibration in the editor.'),
      ...(editor ? { needsAlignment: true } : {}),
    }
  }

  // Resolve once against the complete authorized inventory so IDs agree with find_object and get_spatial_map.
  const objects = placeObjects(world, inputs)
  const pair = new Set([a.scan.scanId, b.scan.scanId])
  if (objects.scansNotMatched.some(id => pair.has(id))) return unavailable('Run Understand in the editor to match the new visit before comparing it.')
  const rows = []
  const uncertaintyM = combinedErrorM(registrationAccuracyM(a.scan),registrationAccuracyM(b.scan))
  const frame = a.scan.calibrationFrameId && areaOf(a) ? 'shared' : 'unverified'
  for (const { object, sightings, hidden } of objects.things) {
    if (object.position.frame !== 'place' || hidden?.some(s => pair.has(s.scanId))) continue
    const left = sightings.filter(s => s.scanId === a.scan.scanId)
    const right = sightings.filter(s => s.scanId === b.scan.scanId)
    const first = left.at(-1), second = right.at(-1)
    const last = second ?? first
    if (!last) continue
    let comparison = !first ? 'unobserved-earlier' : !second ? 'unobserved-later' : 'observed-in-both'
    let distance = null
    let displacement = null
    if (object.needsReview || left.length > 1 || right.length > 1 || object.position.method === 'manual') {
      comparison = 'needs-review'
    } else if (first && second) {
      const from = objects.placementOf(first), to = objects.placementOf(second)
      const p = first.worldPos, q = second.worldPos
      if (from.basis !== 'measured' || to.basis !== 'measured' || !isFiniteVec3(p) || !isFiniteVec3(q)) {
        comparison = 'needs-review'
      } else {
        const delta = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
        // Keep the historical point-separation flag separate from a movement claim.
        displacement = displacementClaim(delta,uncertaintyM,frame)
        if (delta >= THING_MOVED_MIN_M) comparison = 'position-differs'
        distance = lengthFigure('m', round(delta), weakestBasis([from.basis, to.basis]), 'between-sightings',
          lowestConfidence([from.confidence, to.confidence]), [first.observationId, second.observationId])
      }
    }
    rows.push({ id: object.id, label: object.label, comparison, distance, displacement, lastObserved: evidence(last),
      earlier: first ? endpoint(first) : null, later: second ? endpoint(second) : null })
  }
  if (!rows.length) return unavailable(editor ? 'Neither visit has comparable 3D sightings. Review the original photos for unmatched objects.'
    : 'Neither visit has comparable positioned sightings. Check the original scans or search_sightings for unreviewed photo labels.')
  // Bring review work to the front on a small screen. Keep the existing MCP page order stable.
  const priority = (comparison: string) => comparison === 'position-differs' ? 0 : comparison === 'observed-in-both' ? 2 : 1
  rows.sort((x, y) => (editor ? priority(x.comparison) - priority(y.comparison) : 0) ||
    (x.id < y.id ? -1 : x.id === y.id ? 0 : 1))
  const revision = createHash('sha256').update(JSON.stringify([world.shareSlug, world.georefVersion,
    world.georeference?.anchorRef, a.scan.calibrationFrameId, ref(a), ref(b), rows])).digest('hex').slice(0, 32)
  const offset = args.offset ?? 0
  if ((offset > 0 || args.revision) && args.revision !== revision) return unavailable('Comparison changed or the page lacks its revision. Restart at offset 0 without revision.')
  const page = pageOf(rows, offset, args.limit ?? 25)
  return {
    status: 'available', earlier: ref(a), later: ref(b), revision, total: rows.length,
    ...(editor ? {
      differenceCount: rows.filter(r => r.comparison === 'position-differs').length,
      singleCount: rows.filter(r => !r.earlier || !r.later).length,
      reviewCount: rows.filter(r => r.comparison === 'needs-review').length,
      legacyFrame: !a.scan.calibrationFrameId || !b.scan.calibrationFrameId,
    } : {}), rows: page,
    nextOffset: offset + page.length < rows.length ? offset + page.length : null,
    notes: [
      'Last observed means within these two visits. A missed observation cannot establish removal, arrival or absence.',
      'Distance and position-differs compare recorded points. Only a moved displacement reaches 15 cm and exceeds the combined error in a shared frame. Missing accuracy leaves movement unverified.',
      ...(a.scan.calibrationFrameId && b.scan.calibrationFrameId ? [] : ['One or both scans predate a recorded frame generation. Confirm their shared reference in the editor.']),
      ...(world.things.length ? [] : ['Matches were computed from the current scans. Run Understand in the editor to save them.']),
    ],
  }
}

export function deviceFamily(input: ScanInput) {
  const model = (input.meta['device'] as { model?: unknown } | undefined)?.model
  const value = typeof model === 'string' ? model.slice(0, 64).toLowerCase() : ''
  if (input.scan.source === 'quest-passthrough' || /^(?:(?:oculus|meta) )?quest/.test(value)) return 'Quest'
  if (/^iphone/.test(value)) return 'iPhone'
  if (/^ipad/.test(value)) return 'iPad'
  if (/^pico/.test(value)) return 'PICO'
  if (/^xreal/.test(value)) return 'XREAL'
  if (/^android xr/.test(value)) return 'Android XR'
  if (/^(?:pixel |android )/.test(value)) return 'Android'
  return null
}

export function registerCompareVisits(server: McpServer, source: PlaceSource, helpers: SpatialToolHelpers) {
  server.registerTool('object_history', {
    title: 'Trace a saved object',
    description: 'Trace observations across visits and Areas in this Place by objectId from list_objects. With an ID, timeline summarizes all matching scans across pages. Newest scan first. For measured sightings around another Thing, specify near with that exact Thing ID, scan and radius in metres. Results then sort by 3D distance. Only returned sightings are filtered by device and ISO capture time (since inclusive, until exclusive). Use compare_visits for measured displacement.',
    inputSchema: z.strictObject({
      place: selector, area: selector, objectId: selector, since: z.iso.date().or(z.iso.datetime({ offset: true })).optional(),
      near: z.strictObject({
        scan: selector.unwrap().describe('Reference scan ID from object_history.'),
        objectId: selector.unwrap().describe('Reference Thing ID in that scan. This Thing is excluded from the results.'),
        radiusM: z.number().positive().max(100).describe('Inclusive 3D radius around the recorded sighting, in metres.'),
      }).optional(),
      deviceFamily:z.enum(['Quest','PICO','Android','Android XR','XREAL','iPhone','iPad']).optional(),
      until: z.iso.date().or(z.iso.datetime({ offset: true })).optional(),
      limit: query.shape.limit, offset: query.shape.offset, revision: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    }),
    outputSchema: z.object({
      notice: z.string(), place: z.string(), status: z.enum(['available','unknown']), notes:z.array(z.string()),
      timeline: z.object({
        scans:z.number().int(), areas:z.number().int(), deviceFamilies:z.array(z.string()),
        unknownDeviceScans:z.number().int(), earliest:z.string(), latest:z.string(),
      }).optional(),
      revision:z.string().optional(), total:z.number(), nextOffset:z.number().nullable(),
      rows:z.array(visit.extend({
        distance:figureSchema.optional(), id:z.string(), label:z.string(), observation:z.string(), observedAt:z.string().nullable(),
        source:z.string().nullable(), deviceFamily:z.string().nullable(), confidence:z.number().nullable(), needsReview:z.boolean(),
      })),
    }),
    annotations: { title: 'Trace a saved object', ...helpers.READ_ONLY },
  }, async args => {
    const world = await helpers.resolvePlace(source, args.place)
    if (typeof world === 'string') return helpers.refusal(world)
    const start = args.since ? Date.parse(args.since) : -Infinity
    const end = args.until ? Date.parse(args.until) : Infinity
    if (!(start < end)) return helpers.refusal('Use a since date earlier than until.')
    const inputs = await source.scans(world)
    const ends = walkEnds(inputs)
    const byId = new Map(inputs.filter(s => !ends.has(s.scan.scanId) && time(s) >= start && time(s) < end &&
      (!args.area || areaOf(s) === args.area) && (!args.deviceFamily || deviceFamily(s) === args.deviceFamily))
      .map(s => [s.scan.scanId, s]))
    const inventory = placeObjects(world, inputs)
    const near = args.near
    // Never let either endpoint cross scans on the strength of an obsolete calibration alone.
    const shared = new Set(inputs.filter(input => comparable(input, world)).map(input => input.scan.scanId))
    const points = near ? measuredMemory(world.worldId, inventory, inputs, ends, shared) : []
    const anchor = near && points.find(p => p.scan === near.scan && p.objectId === near.objectId)
    const neighbours = near && anchor ? nearbySightings(points, anchor, near.radiusM, start, end) : []
    const ranked = new Map(neighbours.map(({ point, distance }, rank) => [point.id, { rank, distance, point }]))
    // A label is never an identity. Restrict the history to visible sightings in the authorized scan set.
    const rows = inventory.things.flatMap(({ object, sightings, hidden }) => {
      if (args.objectId && object.id !== args.objectId) return []
      const concealed = new Set(hidden?.map(s => s.observationId))
      return sightings.flatMap(s => {
        const input = byId.get(s.scanId)
        if (!input || concealed.has(s.observationId)) return []
        const hit = ranked.get(s.observationId)
        if (near && (!hit || hit.point.scan !== s.scanId || hit.point.objectId !== object.id)) return []
        const source = input.scan.source
        return [{ ...ref(input), ...(hit ? { distance:hit.distance } : {}), id:object.id, label:object.label, ...evidence(s),
          source: source && ['video-ingest','photo-ingest','station-dome','session-stream','quest-passthrough'].includes(source) ? source : null,
          deviceFamily: deviceFamily(input), confidence: s.confidence ?? null, needsReview: !!object.needsReview || !shared.has(s.scanId) }]
      })
    }).sort((a,b) => b.capturedAt.localeCompare(a.capturedAt) || a.observation.localeCompare(b.observation))
    const earliest = rows.at(-1)?.capturedAt
    const latest = rows[0]?.capturedAt
    if (near) rows.sort((a,b) => ranked.get(a.observation)!.rank - ranked.get(b.observation)!.rank)
    const revision = createHash('sha256').update(JSON.stringify([world.shareSlug, world.georefVersion, world.georeference?.anchorRef,
      near, anchor, args.objectId, args.area, args.deviceFamily,
      args.since, args.until, rows])).digest('hex').slice(0, 32)
    const offset = args.offset ?? 0
    const stale = (offset > 0 || !!args.revision) && args.revision !== revision
    const page = stale ? [] : pageOf(rows, offset, args.limit ?? 25)
    // Derive the whole timeline after filtering visibility and before paging.
    // Count scans, never unique people, devices, visits, or physical moves.
    const timeline = !stale && args.objectId && rows.length ? {
      scans:new Set(rows.map(row => row.scan)).size,
      areas:new Set(rows.flatMap(row => row.area ? [row.area] : [])).size,
      deviceFamilies:[...new Set(rows.flatMap(row => row.deviceFamily ? [row.deviceFamily] : []))].sort((a,b) => a.localeCompare(b, 'en')),
      unknownDeviceScans:new Set(rows.filter(row => !row.deviceFamily).map(row => row.scan)).size,
      earliest, latest,
    } : undefined
    const response = await helpers.answer(source, [world], { place: world.shareSlug, revision,
      ...(timeline ? { timeline } : {}),
      status: stale || !rows.length ? 'unknown' : 'available', rows:page, total:stale ? 0 : rows.length,
      nextOffset: !stale && offset + page.length < rows.length ? offset + page.length : null,
      notes: stale ? ['Restart at offset zero without revision.'] : [
        'These are dated scan observations. Missing observations cannot establish absence. Source describes capture mode only. Equal labels do not indicate the same object.',
        ...(near ? [
          'Distances are between measured points. They do not establish clearance, access or simultaneous presence.',
          'Only verified metric sightings qualify. Cross-visit distances need current calibrated placements in the same filed Area and frame generation.',
          ...(anchor && !shared.has(anchor.scan) ? ['Showing this scan only. Review its Place alignment before comparing visits.'] : []),
          ...(!anchor ? ['Select one measured reference object and scan from object_history. Check alignment and review ambiguous matches.'] : []),
        ] : []),
        'Check uncertain matches in Things. Use compare_visits for measured changes between aligned scans.',
        ...(!world.things.length ? ['Temporary matches only. Run Understand to save identities.'] : []),
        ...(inventory.scansNotMatched.length ? ['Some visits have not been matched.'] : []),
      ],
    })
    if (source.observationsCurrent && !await source.observationsCurrent(world, inputs))
      return helpers.refusal('The shared scans changed while tracing this object. Start a new query.')
    return response
  })
  server.registerTool('compare_visits', {
    title: 'Compare two visits',
    description: 'Compare aligned walks in one Area by matched Thing ID. Includes last observed evidence, measured displacements and items unobserved on one walk. Use describe_place for scan IDs.',
    inputSchema: query, outputSchema: result, annotations: { title: 'Compare two visits', ...helpers.READ_ONLY },
  }, async args => {
    const world = await helpers.resolvePlace(source, args.place)
    if (typeof world === 'string') return helpers.refusal(world)
    const inputs = await source.scans(world)
    const value = compareVisits(world, inputs, args)
    const response = await helpers.answer(source, [world], { place: world.shareSlug, ...value })
    if (source.observationsCurrent && !await source.observationsCurrent(world, inputs)) {
      return helpers.refusal('The shared scans changed during comparison. Start a new query.')
    }
    return response
  })
}
