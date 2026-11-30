/**
 * The `outputSchema` of every agent MCP tool (./mcp_server.ts). The SDK checks each answer against its tool's schema
 * before it is sent, and a client checks it again from the JSON Schema `tools/list` gives it, which allows no field the
 * schema does not name: what an answer may carry is written down here, field by field. Figures are the answer
 * contract's (./answer_contract.ts).
 *
 * Every id a tool takes is one another tool returns: `place` from list_places, `scan` and `frame` from describe_place.
 * The descriptions say so, and tests/unit/server/agent_mcp_server.test.ts holds every tool's inputs to it.
 */
import { z } from 'zod'
import { figureSchema, positionFigureSchema, sizeFigureSchema } from './answer_contract.ts'

const notes = z.array(z.string()).describe('What the figures rest on and what they leave out, to pass on with them.')
const place = z.string().describe('The Place\'s key: the `place` every other tool takes.')

export const listPlacesOutput = {
  places: z.array(z.object({
    place,
    name: z.string(),
    scans: z.number().int(),
    lastScanned: z.string().nullable(),
    keyExpiresAt: z.string().nullable().describe('When the key that opened this Place stops working. Null for a view-only link\'s key, which does not expire.'),
  })),
}

const scanSummary = z.object({
  scan: z.string().describe('The scan\'s id: the `scan` room_colors and get_scan_photo take.'),
  name: z.string(),
  capturedAt: z.string().nullable(),
  device: z.string().nullable(),
  placedInPlace: z.boolean().describe('Measured in the Place frame, so its objects compare with the other placed scans\'.'),
  frames: z.number().int().describe('Camera frames the scan keeps: get_scan_photo takes `frame` from 0 to one less.'),
})

const floorAreaShape = {
  area: figureSchema.nullable().describe('The Place\'s floor area in m2, with ft2 in `converted`; null when no scan can be measured.'),
  combined: z.enum(['one-scan', 'sum', 'largest', 'none']).describe('How the Place\'s figure was made from its scans\' figures.'),
  perScan: z.array(z.object({ scan: z.string(), name: z.string(), area: figureSchema })),
  notes,
}

const countedValue = z.object({
  value: z.string(),
  objects: figureSchema.describe('How many objects have it.'),
  examples: z.array(z.string()),
})

const seatingLine = z.object({ label: z.string(), objects: figureSchema, seats: figureSchema, rule: z.string() })

export const describePlaceOutput = {
  place,
  name: z.string(),
  scans: z.array(scanSummary),
  floorArea: z.object(floorAreaShape),
  objectCount: figureSchema,
  objects: z.array(z.object({ label: z.string(), count: figureSchema })),
  seating: z.object({ seats: figureSchema, byType: z.array(seatingLine), beds: figureSchema }),
  objectColors: z.array(countedValue),
  materials: z.array(countedValue),
  notes,
}

const placeObject = z.object({
  id: z.string().describe('The object\'s id, the same on every request.'),
  label: z.string(),
  name: z.string().optional(),
  category: z.string(),
  sightings: z.number().int(),
  observations: z.array(z.string()).describe('Its sightings\' ids (thing observations), oldest first: the evidence its figures cite.'),
  scanIds: z.array(z.string()),
  position: positionFigureSchema.describe('Where it was last seen.'),
  colors: z.array(z.string()),
  materials: z.array(z.string()),
  size: sizeFigureSchema.optional(),
})

export const listObjectsOutput = {
  place,
  matched: z.number().int(),
  objects: z.array(placeObject),
  truncated: z.number().int().optional().describe('How many more objects matched than `limit` let through.'),
  unplacedSightings: z.record(z.string(), z.number().int()).describe('Sightings left out because the scan could not measure where they stood, by label.'),
  notes,
}

export const estimateFloorAreaOutput = { place, ...floorAreaShape }

export const estimateSeatingOutput = {
  place,
  seats: figureSchema,
  byType: z.array(seatingLine),
  beds: figureSchema.describe('Beds are not counted as seats.'),
  guests: z.number().int().optional(),
  enough: z.boolean().optional(),
  shortBy: figureSchema.optional(),
  assumptions: z.array(z.string()),
  unplacedSeatingSightings: z.record(z.string(), z.number().int()),
}

const swatch = z.object({ name: z.string(), hex: z.string(), share: figureSchema.describe('Share of the sampled pixels, 0 to 1.') })

export const roomColorsOutput = {
  place,
  objectColors: z.object({ overall: z.array(countedValue), byCategory: z.record(z.string(), z.array(countedValue)) }),
  framePalette: z.object({
    scan: z.string(),
    framesSampled: z.number().int(),
    colors: z.array(swatch),
    upperFrames: z.object({ mostly: z.string(), colors: z.array(swatch) }),
    lowerFrames: z.object({ mostly: z.string(), colors: z.array(swatch) }),
  }).nullable(),
  notes,
}

export const get3dModelOutput = {
  place,
  files: z.array(z.object({ label: z.string(), path: z.string(), format: z.string(), bytes: z.number().int().optional() })),
  notes,
}

export const getScanPhotoOutput = {
  place,
  scan: z.string(),
  frame: z.number().int(),
  frames: z.number().int(),
  caption: z.string(),
}
