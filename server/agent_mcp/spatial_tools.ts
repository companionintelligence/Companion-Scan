/** Registration for spatial MCP queries. Call only when a grant permits geometry. */
import { checkDoorProposal } from './door_proposal.ts'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { figureSchema, pageOf, positionFigureSchema, sizeFigureSchema } from './answer_contract.ts'
import type { PlaceSource, SpatialToolHelpers } from './mcp_server.ts'
import { boundaryFacts, objectFacts, roomFacts, photoProposals, spatialMap, type SpatialFrame } from './spatial_map.ts'
import { planSpace, roomRoute, unknown } from './spatial_planning.ts'
import { measured, near, relations, relationsOf, roomBoundaries, selectRoom } from './spatial_queries.ts'

const id = z.string()
const count = z.number().int().nonnegative()
const waypoint = z.object({ x: z.number(), z: z.number() })
const area = z.object({ area: id, name: id, kind: id }).nullable()
const lastSeen = z.object({ scan: id, name: id, capturedAt: id.nullable() })
const ref = { id, label: id, lastSeen }
const objectOutput = z.object({
  ...ref,
  labelSource: id.optional(),
  room: id.nullable(),
  filedArea: area,
  position: positionFigureSchema,
  size: sizeFigureSchema.nullable(),
  boxBasis: id.nullable(),
  needsReview: z.boolean(),
  observations: z.array(id),
})
const candidateOutput = z.object({
  id,
  scan: id,
  label: id,
  position: positionFigureSchema,
  status: z.literal('needs-review'),
  uncertainty: figureSchema,
  reprojectionErrorPx: z.number().nonnegative(),
  observations: z.array(z.object({ frameIndex: count, detectionIndex: count, path: id })),
  observationsOmitted: count,
})
const roomOutput = z.object({
  id,
  scan: id,
  filedArea: area,
  source: id,
  outline: z.array(waypoint),
  area: figureSchema,
  perimeter: figureSchema,
  ceilingHeight: figureSchema.nullable(),
})
const boundaryOutput = z.object({
  id,
  scan: id,
  kind: id,
  start: waypoint,
  end: waypoint,
  length: figureSchema,
  height: figureSchema.nullable(),
})
const segmentOutput = boundaryOutput.extend({
  outlineEdge: count,
  outlineDeviation: figureSchema,
  measurementUncertainty: z.null().describe('No calibrated sensor uncertainty was recorded.'),
})
const separation = z.object({ other: z.object(ref), centreDistance: figureSchema, gap: figureSchema.nullable() })
const frameUnits = z.enum(['m', 'm-estimated', 'session'])
const envelope = { notice: id, place: id, status: z.enum(['available', 'estimated', 'unknown']), notes: z.array(id) }
const result = { ...envelope, frameId: id.optional(), units: frameUnits.optional() }
const spaceOutput = z.object({
  room: id,
  cell: figureSchema,
  freeFloor: figureSchema,
  largestRectangle: z.object({ center: waypoint, xSpan: figureSchema, zSpan: figureSchema }).nullable(),
})
const selector = z.string().trim().min(1).max(256)
const common = {
  place: selector.optional().describe('Place key returned by list_places. Required when multiple Places are shared.'),
  frameId: selector.optional().describe('ID from get_spatial_map. Required when there is more than one coordinate frame.'),
}
const object = selector.describe('Thing ID from get_spatial_map or a unique object label.')
const room = selector.optional().describe('Room ID from get_spatial_map or an unambiguous filed Area name.')
const dimension = z.number().positive().max(100)
const page = { limit: z.number().int().min(1).max(50).optional(), offset: z.number().int().min(0).optional() }

function frameSummary(f: SpatialFrame) {
  return {
    id: f.id,
    units: f.units,
    scans: f.scans.length,
    roomRecords: f.rooms.length,
    objectRecords: f.objects.length,
    boundaryRecords: f.boundaries.length,
    issues: [...f.issues],
  }
}

/** A single page across entity types prevents a long frame from hiding later frames. */
async function mapPage(place: string, frames: SpatialFrame[], offset = 0, limit = 25, includeCandidates = false) {
  const proposals = []
  if (includeCandidates) for (const frame of frames) proposals.push(...(await photoProposals(place, frame)))
  const frameInfo = frames.map(frameSummary)
  const items = [
    ...frames.flatMap((f) => [
      ...f.rooms.map((r) => ({ frameId: f.id, room: roomFacts(f, r) })),
      ...f.objects.map((o) => ({ frameId: f.id, object: objectFacts(f, o) })),
      ...f.boundaries.map((b) => ({ frameId: f.id, boundary: boundaryFacts(f, b) })),
    ]),
    ...proposals,
  ]
  const listed = pageOf(items, offset, limit, 24_000)
  const shown = new Set(listed.map((i) => i.frameId))
  const summaries = frameInfo.filter((f, i) => i < 40 || shown.has(f.id))
  return {
    status: items.length ? 'available' : 'unknown',
    frames: summaries,
    framesOmitted: frameInfo.length - summaries.length,
    items: listed,
    nextOffset: offset + listed.length < items.length ? offset + listed.length : null,
    notes: [
      'Room outlines are per scan. Overlapping visits may describe the same room. Filed Areas and geometric membership are separate.',
      'Only compare positions inside one frame. Last seen is historical. Use what_changed for changes between aligned visits.',
      ...(proposals.length
        ? [
            'Review each photo candidate against its source frames. Uncertainty estimates depth sensitivity. Candidates may repeat existing Things. Never count or plan with them.',
          ]
        : []),
      ...(items.length ? [] : ['No positioned observations or room boundaries. Try search_sightings for retained photo labels.']),
    ],
  }
}

export function registerSpatialTools(server: McpServer, source: PlaceSource, helpers: SpatialToolHelpers) {
  const { answer, refusal, resolvePlace, READ_ONLY } = helpers
  async function query(
    args: { place?: string; frameId?: string },
    run: (f: SpatialFrame) => { notes: string[] },
    map?: { offset?: number; limit?: number; includeCandidates?: boolean },
  ) {
    const world = await resolvePlace(source, args.place)
    if (typeof world === 'string') return refusal(world)
    const [scans, areas] = await Promise.all([source.scans(world), source.areas(world)])
    const graph = spatialMap(world, scans, areas)
    const frames = graph.frames.filter((f) => !args.frameId || f.id === args.frameId)
    const send = async (value: { notes: string[] }) => {
      const response = await answer(source, [world], {
        place: world.shareSlug,
        ...value,
        notes: [...value.notes, ...pageOf(graph.notes, 0, 10, 3000)],
      })
      if (source.observationsCurrent && !(await source.observationsCurrent(world, scans))) {
        return refusal('The available scan evidence or access changed. Start a new query.')
      }
      return response
    }
    if (map) return send(await mapPage(world.shareSlug, frames, map.offset, map.limit, map.includeCandidates))
    if (frames.length !== 1) return send(unknown('Choose a single frame ID from get_spatial_map. Unplaced scans cannot be compared.'))
    const f = frames[0]!
    const response = run(f)
    const scaleNotes =
      f.units === 'm' ? [] : [f.units === 'session' ? 'Session units are not metres.' : 'The capture scale is approximate.']
    return send({ frameId: f.id, units: f.units, ...response, notes: [...response.notes, ...scaleNotes] } as typeof response)
  }
  const annotations = (title: string) => ({ ...READ_ONLY, title })
  server.registerTool(
    'get_spatial_map',
    {
      title: 'Explore a spatial graph',
      annotations: annotations('Explore a spatial graph'),
      description:
        'List coordinate frames, positioned Things, rooms, walls and openings. IDs in items link objects to their last scan, room and observations. Set includeCandidates to review tentative centres from registered photos separately. Never count candidates or compare frames. Page with nextOffset.',
      inputSchema: { ...common, ...page, includeCandidates: z.boolean().optional() },
      outputSchema: {
        ...envelope,
        frames: z.array(
          z.object({
            id,
            units: frameUnits,
            scans: count,
            roomRecords: count,
            objectRecords: count,
            boundaryRecords: count,
            issues: z.array(id),
          }),
        ),
        framesOmitted: count,
        items: z.array(
          z.object({
            frameId: id,
            room: roomOutput.optional(),
            object: objectOutput.optional(),
            boundary: boundaryOutput.optional(),
            candidate: candidateOutput.optional(),
          }),
        ),
        nextOffset: count.nullable(),
      },
    },
    async (args) => query(args, () => unknown('No map.'), args),
  )

  server.registerTool(
    'measure',
    {
      title: 'Measure space',
      annotations: annotations('Measure space'),
      description:
        'Measure between two objects or an object and a wall, door or window, get an object size, or get room area, perimeter and height. Use kind boundaries for one room’s wall, door and window endpoints and lengths. Page segments with nextOffset. Session units have unknown scale.',
      inputSchema: {
        ...common,
        ...page,
        kind: z.enum(['between', 'size', 'room', 'boundaries']),
        object: object.optional(),
        other: selector.optional(),
        room,
      },
      outputSchema: {
        ...result,
        object: objectOutput.optional(),
        between: separation.optional(),
        room: roomOutput.optional(),
        boundary: boundaryOutput.optional(),
        horizontalDistance: figureSchema.optional(),
        segments: z.array(segmentOutput).optional(),
        nextOffset: count.nullable().optional(),
      },
    },
    async (args) =>
      query(args, (f) =>
        args.kind === 'boundaries'
          ? roomBoundaries(f, args.room, args.offset, args.limit)
          : measured(f, args.kind, args.object, args.other, args.room),
      ),
  )

  server.registerTool(
    'objects_near',
    {
      title: 'Find nearby objects',
      annotations: annotations('Find nearby objects'),
      description:
        'Find positioned Things by box gap or centre distance. Default radius is one metre. Omit radiusM for nearest items in unscaled scans.',
      inputSchema: { ...common, object, radiusM: z.number().positive().max(10).optional(), limit: page.limit },
      outputSchema: {
        ...result,
        object: objectOutput.optional(),
        neighbors: z.array(separation).optional(),
        omitted: count.optional(),
      },
    },
    async (args) => query(args, (f) => near(f, args.object, args.radiusM, args.limit)),
  )

  server.registerTool(
    'object_relations',
    {
      title: 'Inspect spatial relationships',
      annotations: annotations('Inspect spatial relationships'),
      description:
        'Check which room contains the object and estimated proximity or contact with other Things from the same scan. Optional other restricts the second Thing.',
      inputSchema: { ...common, object, other: selector.optional() },
      outputSchema: {
        ...result,
        object: objectOutput.optional(),
        omitted: count.optional(),
        relations: z
          .array(z.object({ id, label: id, relation: z.enum(relations), gap: figureSchema.optional(), evidence: z.array(id) }))
          .optional(),
      },
    },
    async (args) => query(args, (f) => relationsOf(f, args.object, args.other)),
  )

  server.registerTool(
    'free_space',
    {
      title: 'Estimate open floor',
      annotations: annotations('Estimate open floor'),
      description: 'Estimate unoccupied floor and the largest axis-aligned rectangle from a measured room and its recorded obstacles.',
      inputSchema: { ...common, room },
      outputSchema: { ...result, space: spaceOutput.optional() },
    },
    async (args) =>
      query(args, (f) => {
        const r = selectRoom(f, args.room)
        return r ? planSpace(f, r) : unknown('Select one room ID with a measured floor.')
      }),
  )

  server.registerTool(
    'will_it_fit',
    {
      title: 'Check an upright item',
      annotations: annotations('Check an upright item'),
      description:
        'Estimate upright floor placement and room-side straight entry separately. Check each door verdict before using its margins. Dimensions are metres. Default clearance is 0.1 m per side. Use footprintWithClearance for the full reserved space, never add clearance a second time. Unknown means more evidence is needed. Optional swing checks a hypothetical extra item at a centre in this frame, length along X and width along Z. Supply confirmed hinge and side relative to the mapped start-to-end direction, +Z down. Never infer missing door hardware.',
      inputSchema: {
        ...common,
        room,
        lengthM: dimension,
        widthM: dimension,
        heightM: dimension,
        clearanceM: z.number().min(0).max(1).optional(),
        swing: z.object({
          doorId: selector, hinge:z.enum(['start','end']),side:z.enum(['left','right','slide']),
          travel:z.number().min(1).max(180),at:waypoint,toleranceM:z.number().min(0).max(.5)
        }).strict().optional(),
      },
      outputSchema: {
        ...result,
        space: spaceOutput.optional(),
        swing:z.object({
          doorId:id,scan:id.optional(),note:id,outcome:z.enum(['unknown','no-swing','remeasure','possible-contact','no-modeled-contact']),
          angleDegrees:z.number().optional(),blocker:z.enum(['proposed-item','observed-box','wall']).optional(),objectId:id.optional()
        }).optional(),
        fit: z
          .object({
            fits: z.boolean().nullable(),
            clearance: figureSchema,
            footprintWithClearance: z.object({ length: figureSchema, width: figureSchema }),
            headroom: figureSchema.nullable(),
            center: waypoint.nullable(),
            doors: z.array(
              z.object({ id, passes: z.boolean().nullable(), widthMargin: figureSchema, heightMargin: figureSchema.nullable() }),
            ),
          })
          .optional(),
      },
    },
    async (args) =>
      query(args, (f) => {
        const r = selectRoom(f, args.room)
        if(!r)return unknown('Select one measured room and supply all three dimensions in metres.')
        const answer=planSpace(f,r,args)
        if(!args.swing || answer.status==='unknown')return answer
        return {...answer,swing:checkDoorProposal(f,r,args,args.swing)}
      }),
  )

  server.registerTool(
    'route',
    {
      title: 'Estimate a route in a room',
      annotations: annotations('Estimate a route in a room'),
      description:
        'Estimate a path between object or door approaches in one measured room. Doors require room-side threshold clearance. Verify swing and headroom separately. Never infer accessibility or give emergency guidance.',
      inputSchema: { ...common, room, from: selector, to: selector },
      outputSchema: {
        ...result,
        route: z.object({ room: id, length: figureSchema, clearance: figureSchema, waypoints: z.array(waypoint) }).optional(),
      },
    },
    async (args) =>
      query(args, (f) => {
        const r = selectRoom(f, args.room)
        return r
          ? roomRoute(f, r, args.from, args.to)
          : unknown('Choose one mapped room. Cross-room routes require verified connections.')
      }),
  )
}
