/** A small task-oriented read shared by MCP and the in-app assistant.
 * Always scope inputs to the caller's readable scans, redact the result and
 * recheck observationsCurrent before releasing it. No inference or I/O here.
 */
import { z } from 'zod'
import { briefKind, SCENE_TASKS, type SceneTask } from '../../src/shared/scene-tasks.ts'
import type { WorldProject } from '../../src/world/types.ts'
import { figureSchema, sizeFigureSchema, type Figure } from './answer_contract.ts'
import {
  countFigure, estimateFloorArea, estimateSeating, kindOf, placeObjects,
  type PlaceObject, type ScanInput,
} from './place_facts.ts'
import { practiceInput, practiceOutput } from './scene_practice.ts'
import { readiness } from './sightings.ts'
import { describePlaceOutput } from './tool_schemas.ts'
import { captureSchema, savedCapture } from './capture_diagnostics.ts'
import { spatialMap } from './spatial_map.ts'

export { briefKind, SCENE_TASKS, type SceneTask }

const tourSeconds = z.number().int().min(8).max(60)
const tourKinds = z.array(z.string().min(1).max(64)).min(1).max(6)
const tourInput = z.strictObject({
  kinds: tourKinds.optional().describe('Distinct categories from this walk’s brief or mapped wall, door and window boundaries, in playback order. Omit to use task order.'),
  seconds: tourSeconds.optional().describe('Total tour duration in seconds. Defaults to 24.'),
}).describe('Pass {} with one scan and a spatial key to draft an editor tour. No video is saved or published.')

export const sceneBriefInput = z.strictObject({
  place: z.string().trim().min(1).max(256).optional().describe('Exact Place key from list_places. Omit if only one Place is shared.'),
  scan: z.string().trim().min(1).max(256).optional().describe('Limit evidence to one saved walk by id from describe_place.'),
  practice: practiceInput.optional(),
  tour: tourInput.optional(),
  task: z.enum(SCENE_TASKS).optional().describe('Choose evidence for a garden poem, pillow fort, workshop review, office inventory, remodel, party layout or recipes. The default is overview.'),
})

export const sceneBriefOutput = {
  capture: captureSchema.optional().describe('Available for one walk only. Historical diagnostics, never a live feed.'),
  practice: practiceOutput.optional(),
  tour: z.strictObject({
    version: z.literal(1), scan: z.string(), place: z.string(), kinds: tourKinds, seconds: tourSeconds,
  }).optional().describe('Copy just this JSON object to Tour in the editor for this walk. The editor checks the 3D anchors.'),
  notice: z.string(), place: z.string(), scan: z.string().optional(), task: z.enum(SCENE_TASKS),
  readiness: describePlaceOutput.readiness,
  objectCount: figureSchema,
  kinds: z.array(z.object({ label: z.string(), count: figureSchema })).max(8),
  objects: z.array(z.object({
    id: z.string(), kind: z.string(), scanId: z.string(), needsReview: z.boolean(),
    colors: z.array(z.string()), materials: z.array(z.string()), size: sizeFigureSchema.optional(),
  })).max(8).describe('One example per listed kind. Use scanId to check the source and list_objects for more detail.'),
  omittedKinds: z.number().int().nonnegative(),
  photoLabels: z.array(z.object({ label: z.string(), scanId: z.string() })).max(6)
    .describe('Unverified 2D labels only. No link to inventory or a specific 3D object.'),
  floorArea: figureSchema.nullable(), floorCombined: z.enum(['one-scan', 'sum', 'largest', 'none']),
  seats: figureSchema, guidance: z.array(z.string()), notes: z.array(z.string()), nextTools: z.array(z.string()),
}

/** Only one walk's inventory and valid plan boundaries qualify. No free text or photo-only clues. */
export function tourForBrief(world: WorldProject, input: ScanInput, brief: ReturnType<typeof sceneBrief>, request: z.infer<typeof tourInput>) {
  const scan = input.scan.scanId
  const observed = brief.objects.filter(item => item.scanId === scan && item.kind !== 'object' && briefKind(item.kind) === item.kind)
  const available = new Set(observed.map(item => item.kind))
  for (const frame of spatialMap(world, [input], []).frames) {
    for (const boundary of frame.boundaries) {
      if (boundary.scan !== scan) continue
      // A plan segment without vertical extent cannot position an opening in the editor.
      if (boundary.kind !== 'wall' && boundary.height === null) continue
      available.add(boundary.kind)
    }
  }
  const kinds = request.kinds ?? [...available].slice(0, 6)
  if (!kinds.length || new Set(kinds).size !== kinds.length || !kinds.every(kind => available.has(kind))) return null
  return { version: 1, scan, place: world.shareSlug, kinds, seconds: request.seconds ?? 24 }
}

// These guide the order of examples. A label match never adds an observation.
const tasks: Record<SceneTask, { match: RegExp; secondary?: RegExp; guidance: string; follow: string[]; spatial?: string[] }> = {
  overview: {
    match: /./,
    guidance: 'Describe recorded details first. Ask what the person wants to explore next.',
    follow: ['describe_place', 'find_object'],
  },
  garden: {
    match: /\b(plant|flower|tree|garden|leaf|lawn|shrub|hedge|vine|herb|bush|bird|bee|butterfly|pond|fountain|bench)\b/,
    guidance: 'Use observed textures and colors for the poem. Keep imagined details separate and leave species unconfirmed.',
    follow: ['room_colors', 'list_objects'],
  },
  fort: {
    match: /\b(pillow|sheet|cushion|blanket)\b/,
    secondary: /\b(sofa|couch|bed|rug|table|chair)\b/,
    guidance: 'Ask which soft furnishings are available. A scan cannot establish that anything will support weight.',
    follow: ['find_object'], spatial: ['free_space'],
  },
  workshop: {
    match: /\b(oven|stove|heater|cord|cable|battery|charger|outlet|power strip|alarm|fireplace|extinguisher|paint|saw|workbench|door|exit)\b/,
    guidance: 'List possible issues for an on-site check. Do not infer ignition, wiring condition or fire safety from a scan.',
    follow: ['list_objects', 'find_object'], spatial: ['objects_near'],
  },
  inventory: {
    match: /\b(computer|desk|printer|laptop|monitor|keyboard|mouse|phone|projector|whiteboard)\b/,
    secondary: /\b(chair|cabinet|shelf)\b/,
    guidance: 'Group office equipment by kind. Review uncertain matches and check the full inventory before quoting totals.',
    follow: ['inventory', 'count_objects', 'what_changed'],
  },
  remodel: {
    match: /\b(cabinet|counter|window|door|sink|stairs|wall|floor|ceiling|shelf|island)\b/,
    guidance: 'Check wall openings and dimensions on site. The scan cannot identify load-bearing walls or hidden utilities.',
    follow: ['estimate_floor_area'], spatial: ['measure', 'will_it_fit'],
  },
  party: {
    match: /\b(sofa|chair|armchair|stool|bench|table|ottoman|door|couch)\b/,
    guidance: 'Ask for a guest count. Seats are a rough estimate and cannot establish occupancy limits or a clear route.',
    follow: ['estimate_seating'], spatial: ['free_space', 'route'],
  },
  recipes: {
    match: /\b(apple|banana|broccoli|carrot|tomato|orange|onion|garlic|pepper|lemon|lime|potato|cheese|bread|rice|pasta|milk|egg|avocado|fruit|vegetable|food|herb|salad)\b/,
    guidance: 'Confirm ingredients, allergies, quantities and freshness before proposing recipes. Never infer edibility from a scan.',
    follow: ['list_objects', 'find_object'],
  },
}

const palette = new Set('black white gray grey brown red orange yellow green blue purple pink beige cream silver gold tan teal navy'.split(' '))
const materials = new Set('wood metal steel glass paper cardboard fabric cotton leather textile plastic stone concrete brick ceramic rubber tile foam'.split(' '))

/** Keep source ids intact while limiting repetition of sightings in a short brief. */
function compact<T>(value: Figure<T>): Figure<T> {
  if (value.evidence.length <= 2) return value
  return { ...value, evidence: value.evidence.slice(-2), evidenceOmitted: (value.evidenceOmitted ?? 0) + value.evidence.length - 2 }
}

export function sceneBrief(world: WorldProject, inputs: readonly ScanInput[], task: SceneTask = 'overview', geometry = false) {
  return sceneForTask(world, inputs, task, geometry).brief
}

/** The index is for bounded follow-up reads. Only the short brief is returned over MCP. */
export function sceneForTask(world: WorldProject, inputs: readonly ScanInput[], task: SceneTask = 'overview', geometry = false) {
  const inventory = placeObjects(world, inputs)
  const { objects } = inventory
  const { match, secondary, guidance, follow, spatial } = tasks[task]
  const groups = new Map<string, PlaceObject[]>()
  for (const object of objects) {
    const label = briefKind(kindOf(object))
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(object)
  }
  const rank = (label: string) => label === 'object' ? -1 : match.test(label) ? 2 : secondary?.test(label) ? 1 : 0
  const prioritize = (a: string, b: string) => rank(b) - rank(a)
  const listed = [...groups].sort(([a, x], [b, y]) =>
    prioritize(a, b) || y.length - x.length || a.localeCompare(b)).slice(0, 8)
  const kinds = listed.map(([label, items]) => ({ label, count: compact(countFigure(items)) }))
  const examples = listed.map(([kind, items]) => {
    const item = items.find(o => !o.needsReview && o.size) ?? items.find(o => !o.needsReview) ?? items[0]!
    return {
      id: item.id, kind, scanId: item.scanIds.at(-1)!, needsReview: item.needsReview,
      colors: item.colors.filter(v => palette.has(v)).slice(0, 2),
      materials: item.materials.filter(v => materials.has(v)).slice(0, 2),
      ...(item.size ? { size: compact(item.size) } : {}),
    }
  })

  const photos = new Map<string, string>()
  for (const { scan, photoTags } of [...inputs].sort((a, b) => (b.scan.capturedAt ?? '').localeCompare(a.scan.capturedAt ?? ''))) {
    for (const frame of photoTags ?? []) {
      for (const tag of frame.detections) {
        const label = briefKind(tag.label)
        if (label !== 'object' && !photos.has(label)) photos.set(label, scan.scanId)
      }
    }
  }
  const photoLabels = [...photos].sort(([a], [b]) => prioritize(a, b)).slice(0, 6).map(([label, scanId]) => ({ label, scanId }))
  const area = estimateFloorArea(inputs)
  const ready = readiness(inputs, objects.length, objects.filter(o => o.needsReview).length)
  const notes = ['Counts cover positioned items only. The scan can miss or mislabel objects. Colors and materials may be estimates.']
  if (groups.has('object')) notes.push('Unlisted names are grouped as object. Check individual items in the editor.')
  if (inventory.scansOutsidePlaceFrame.length && inputs.length > 1) notes.push('Separate walks may count the same object twice.')
  if (inventory.scansNotMatched.length) notes.push('Some walks still need matching. Their objects are missing from the totals.')
  if (area.combined === 'largest') notes.push('The floor figure is the largest usable scan. Multiple walks may overlap.')
  if (area.area?.unit === 'session') notes.push('The floor figure uses uncalibrated session units. Do not quote square metres.')
  if (photoLabels.length) notes.push('Photo labels are unconfirmed. Do not assign them to objects, infer positions or use them as counts.')
  const advice = [guidance]
  if (!kinds.some(k => rank(k.label) > 0)) {
    advice.unshift(photoLabels.some(p => rank(p.label) > 0)
      ? 'Only photo clues match this task. Ask the person to verify them.'
      : 'No listed kind clearly matches this task. Ask what is present or request another view.')
  }
  if (task === 'remodel' && (!area.area || area.area.confidence === 'low')) advice.push('Capture floor edges and wall corners with a scale reference.')
  const brief = {
    ...(inputs.length === 1 ? { capture: savedCapture(inputs[0]!, ready.unverifiedEdges) } : {}),
    task, objectCount: compact(countFigure(objects)), kinds, objects: examples, omittedKinds: groups.size - listed.length,
    photoLabels, readiness: ready, floorArea: area.area ? compact(area.area) : null, floorCombined: area.combined,
    seats: compact(estimateSeating(objects).seats), guidance: advice, notes,
    nextTools: [...follow, ...(photoLabels.length ? ['search_sightings'] : []), ...(geometry && spatial ? ['get_spatial_map', ...spatial] : [])],
  }
  const index = [...groups].map(([kind, items]) => ({
    kind, count: items.length, uncertain: items.filter(o => o.needsReview).length,
  }))
  return { brief, index }
}
