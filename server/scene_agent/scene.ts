/** Scoped, text-only views for the same conversation in capture and review. */
import { z } from 'zod'
import { briefKind, lookupKind, SCENE_TASKS, type SceneTask } from '../../src/shared/scene-tasks.ts'
import type { sceneBrief } from '../agent_mcp/scene_brief.ts'
import type { SceneHubTurn } from './hub.ts'
import { liveCaptureSchema, liveDiagnostic, savedDiagnostic } from './capture.ts'

const text = z.string().trim().min(1).max(1000)
const question = z.object({
  question: text,
  modelId: z.string().min(1).max(200).optional().describe('Exact id from askModels. Omit for the server default.'),
  task: z.enum(SCENE_TASKS).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: text }).strict()).max(4).default([]),
}).strict()
const count = z.number().int().min(0).max(100_000)
const observations = z.array(z.object({
  kind: z.string().min(1).max(60).refine(label => briefKind(label) === label),
  count: count.min(1), uncertain: count,
}).strict().refine(row => row.uncertain <= row.count)).max(32)
  .refine(rows => new Set(rows.map(row => row.kind)).size === rows.length)

const observedKind = z.string().min(1).max(60).optional()
export const liveQuestion = question.extend({
  // Only an immediately preceding client summary. Never attach it to model context.
  previousLive: z.strictObject({ observations, truncated: z.boolean() }).optional(),
  live: z.object({
    observations, tracking: z.boolean(), photos: count, truncated: z.boolean(),
    capture: liveCaptureSchema.optional(),
    // A correlation nonce for this selection only. Never a saved ID or a locator.
    focus: z.strictObject({ kind: z.string().max(60), token: z.string().regex(/^[a-f0-9]{16,64}$/), ordinal: count.min(1) }).optional(),
    spatial: z.strictObject({ lookingAt: observedKind, selected: observedKind, held: observedKind }).optional(),
    planes: z.object({ floors: count, walls: count, ceilings: count }).strict().nullable(),
  }).strict().refine(v => v.tracking || !v.planes)
    .refine(v => v.tracking || !['angles', 'support'].includes(v.capture?.state ?? ''))
    .refine(v => !v.focus || (v.tracking && v.capture?.state !== 'changed' &&
      v.focus.kind === v.spatial?.selected &&
      v.focus.ordinal <= (v.observations.find(row => row.kind === v.focus?.kind)?.count ?? 0)))
    .refine(v => !v.spatial || (v.tracking && Object.values(v.spatial).every(kind =>
      kind !== 'object' && v.observations.some(o => o.kind === kind)))),
})
const scanId = z.string().min(1).max(160)
export const savedQuestion = question.extend({
  scanId: scanId.optional(),
  scanIds: z.array(scanId).min(1).max(64).refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(q => !(q.scanId && q.scanIds))
export type Live = z.infer<typeof liveQuestion>['live']

export const refersToPriorKind = (text: string) =>
  /\b(it|them|those|these|that one|they|ones|how many now)\b/i.test(text)

/** Optional explicit task takes priority. A short follow-up keeps its last topic. */
export function taskFor(turn: z.infer<typeof question>): SceneTask {
  if (workshopQuestion(turn.question)) return 'workshop'
  if (turn.task) return turn.task
  for (const q of [turn.question, ...turn.history.filter(t => t.role === 'user').map(t => t.content).reverse()]) {
    if (workshopQuestion(q)) return 'workshop'
    if (/\b(recipes?|ingredients?|cook\w*|dinner|lunch|breakfast|meal)\b/i.test(q)) return 'recipes'
    if (/\b(fort|pillow|blanket|cushion)s?\b/i.test(q)) return 'fort'
    if (/\b(gardens?|yard|plants?|flowers?|poem|forest)\b/i.test(q)) return 'garden'
    if (/\b(remodel\w*|renovat\w*|contractor|load[- ]bearing|floor area)\b/i.test(q)) return 'remodel'
    if (/\b(party|guests?|rearrange|furniture)\b/i.test(q)) return 'party'
    if (/\b(inventory|office|equipment|assets?)\b/i.test(q)) return 'inventory'
  }
  // A bare device noun also selects inventory. Preserve that implicit topic
  // for a follow-up without overriding any explicit task or safety check.
  const device = /\b(monitors?|keyboards?|laptops?|printers?)\b/i
  let current = turn.question
  for (const message of turn.history.slice().reverse()) {
    if (message.role !== 'user') continue
    if (device.test(current) || !refersToPriorKind(current)) break
    current = message.content
  }
  return device.test(current) ? 'inventory' : 'overview'
}

function workshopQuestion(q: string) {
  // Workshop can also name a location or event. Restrict the safety override
  // to relevant checks. An explicit workshop task is still honoured by taskFor.
  // Operating equipment can carry the same intent without the word “safe”.
  // Keep counts, location requests and event planning on their usual route.
  const equipment = /\b(heaters?|power strips?|extension (cords?|leads?)|generators?|outlets?|chargers?|power tools?|saws?|torches?|welders?)\b/i
  const operation = /\b(plug|connect|daisy[- ]?chain|run|operate|use|leave|turn on|power up|charge|unattended|overnight)\b/i
  const permission = /\b(can|could|may|should|would|okay|ok|allowed|advisable|recommend)\b/i
  if (operation.test(q) && permission.test(q) &&
      (equipment.test(q) || (/\bworkshop\b/i.test(q) && /\b(plug|unattended|overnight|running)\b/i.test(q)))) return true
  return /\b(fire|hazards?|flammable|combustible|overload(?:ed|ing)?|electrical safety)\b/i.test(q) ||
    (/\bworkshop\b/i.test(q) && /\b(safe|unsafe|safety|risks?|danger\w*|inspect\w*|precautions?)\b/i.test(q))
}

type Brief = ReturnType<typeof sceneBrief>
type View = 'things' | 'plan' | 'photos' | 'more' | 'guide'
const views: Record<View, string> = { things: 'Show things', plan: 'Show floor plan', photos: 'Review photos', more: 'Scan options', guide: 'Guide rescan' }
const tools = {
  scene_inventory: 'Read observed kinds and counts. Photo-only clues are separate and can repeat an item.',
  scene_examples: 'Read available object details, including uncertainty. These are examples, not an exhaustive list.',
  scene_dimensions: 'Read available size, floor and seat estimates. Keep the units and uncertainty. Missing measurements stay unknown.',
  capture_gaps: 'Read coverage and review needs before proposing another view.',
}

/** Keep IDs, descriptions, filenames, addresses, scenes and coordinates off the model wire. */
export function savedFacts(brief: Brief, scans: number, index: Live['observations'] = []) {
  const examples = brief.objects.map(({ kind, needsReview, colors, materials, size }) => ({
    kind, needsReview, colors, materials,
    ...(size ? { size: { value: size.value, unit: size.unit, basis: size.basis, confidence: size.confidence } } : {}),
  }))
  const { task, objectCount, omittedKinds, floorArea, floorCombined, seats, guidance, notes, readiness } = brief
  const figure = (value: typeof objectCount) =>
    ({ value: value.value, unit: value.unit, confidence: value.confidence, basis: value.basis })
  const kinds = brief.kinds.map(k => ({ kind: k.label, count: k.count.value, confidence: k.count.confidence }))
  const inventory = { positioned: figure(objectCount), kinds, omittedKinds, photoCluesOnly: brief.photoLabels.map(p => p.label) }
  const dimensions = { floor: floorArea ? figure(floorArea) : null, floorCombined, seats: figure(seats),
    examples: examples.filter(e => e.size).map(({ kind, size }) => ({ kind, size })) }
  const evidence = [
    scans + (scans === 1 ? ' saved scan' : ' saved scans'),
    objectCount.value + ' positioned · ' + readiness.needsReview + ' to review',
    ...kinds.slice(0, 4).map(row => row.kind + ' × ' + row.count),
  ]
  return {
    source: 'Saved scene', evidence, available: ['things', 'plan', 'photos'] as View[], index,
    diagnostic: savedDiagnostic(brief.capture),
    context: { source: 'saved', scans, task, inventory, dimensions, readiness, guidance, notes, views: ['things', 'plan', 'photos'] },
    reads: { scene_inventory: inventory, scene_examples: examples, scene_dimensions: dimensions,
      capture_gaps: { ...readiness, ...(brief.capture ? { next: brief.capture.next } : {}) } },
  }
}

const liveGuidance: Record<SceneTask, string> = {
  overview: 'Ask for an additional angle when coverage is uncertain.',
  garden: 'Use only the strongest sightings for a poem. Omit uncertain details from verse. Ask for a close-up before discussing species.',
  fort: 'Suggest a simple first step using soft materials. Treat doors and openings only as paths to leave clear. Verify stable supports in person.',
  workshop: 'Offer only visible prompts for a personal check. No safety clearance or code assessment.',
  inventory: 'Group observations by type. Flag possible duplicates and unreadable identifiers.',
  remodel: 'Suggest measurements to take. Never assume a wall count or room shape. Do not infer dimensions, services or load-bearing structures.',
  party: 'Separate movable furnishings from fixed features. Doorways are paths to keep clear. Ask for missing guest count, paths and distances. Do not infer clearance or capacity.',
  recipes: 'Check ingredients and allergies with the person. After confirmation, suggest a short recipe using only the ingredients they confirmed. Do not infer edibility or freshness from a label.',
}
function selectionLabel(live: Live) {
  if (!live.tracking || !live.focus) return
  const { kind, ordinal } = live.focus
  const row = live.observations.find(o => o.kind === kind)
  if (row) return kind + ' tag ' + ordinal + ' of ' + row.count
}

/** This index identifies a listed sighting during this question, never a physical identity. */
export function focusAnswer(live: Live, question: string) {
  const q = question.trim().toLowerCase().replace(/[?.!]+$/, '').trim()
  if (!/^(?:(?:which one|what) did i (?:select|pick|choose)|what (?:is selected|have i selected)|which (?:one|tag) is selected)$/.test(q)) return null
  const label = selectionLabel(live)
  if (!label) return null
  const repeated = live.observations.some(o => o.kind === live.focus?.kind && o.count > 1)
  return { mode: 'evidence' as const, toolsUsed: [],
    answer: 'You selected ' + label + '. ' + (repeated
      ? 'Tags can repeat the same item. Check a distinctive detail before counting them separately.'
      : 'Check the label against the item in view.') }
}

export function liveFacts(live: Live, task: SceneTask, question = '') {
  // Whitelist coverage fields. In particular, do not forward selection tokens
  // via either the Hub context or the capture_gaps tool.
  const { observations: all, truncated, spatial: focus, capture, tracking, photos, planes } = live
  const coverage = { tracking, photos, planes }
  const diagnostic = liveDiagnostic(live.tracking, capture)
  // A small model can repeat tentative names even when explicitly told to omit
  // them. For verse, remove them from every read path, including find_kind.
  const verse = task === 'garden' && /\b(poem|poetry|haiku|verse|sonnet|limerick)\b/i.test(question)
  const observations = verse ? all.filter(row => !row.uncertain && row.kind !== 'object') : all
  const spatial = verse ? undefined : focus
  const selection = !verse && selectionLabel(live)
  const inventory = { observations, truncated }
  const review = observations.filter(row => row.uncertain)
    .map(row => row.kind + ' (' + row.uncertain + ' of ' + row.count + ')')
  const gaps = { ...coverage, next: capture && (capture.state !== 'unknown' || diagnostic.needsPose) ? diagnostic.next
    : !live.tracking ? 'Recover tracking first.' : !live.planes ? 'Surface coverage unknown.'
    : !live.planes.floors ? 'Include the floor.' : !live.planes.ceilings ? 'Include the ceiling.'
    : !live.planes.walls ? 'Include the walls.' : 'Check corners and unobserved areas.' }
  const evidence = [
    live.tracking ? 'Tracking active' : 'Tracking unavailable',
    ...(spatial?.lookingAt ? ['Center of view · ' + spatial.lookingAt] : []),
    ...(spatial?.selected ? ['Selected · ' + (selection || spatial.selected)] : []),
    ...(spatial?.held ? ['Marked held by the user · ' + spatial.held] : []),
    ...(live.planes ? [live.planes.floors + ' floor · ' + live.planes.walls + ' wall · ' + live.planes.ceilings + ' ceiling planes'] : []),
    ...all.slice(0, 4).map(row => row.kind + ' × ' + row.count + (row.uncertain ? ' · check' : '')),
    ...(verse && observations.length < all.length ? ['Tentative or unknown tags withheld from verse'] : []),
    ...(truncated ? ['Partial list'] : []),
  ]
  return {
    source: 'Live walk', evidence, diagnostic, available: ['things', 'more', 'guide'] as View[], index: observations,
    context: { source: 'live', task, inventory, coverage: gaps, guidance: liveGuidance[task],
      ...(selection ? { selectedTag: selection, selectionBasis: 'Current list only. Its index is not a location, unique physical identity or evidence of action.' } : {}),
      ...(spatial ? { spatial, spatialBasis: 'Current turn only. lookingAt is a centered tag, not eye tracking. selected is a selection. held is a user declaration. Never infer a grip from a label.' } : {}),
      ...(review.length ? { needsVerification: 'Uncertain subset of the totals above. Check the labels before use: ' + review.join(', '),
        totalSightings: observations.filter(row => row.uncertain).map(row => row.kind + ' = ' + row.count +
          ' sightings including ' + row.uncertain + ' to review').join('. ') } : {}),
      views: ['things', 'more', 'guide'],
      notes: ['Provisional detection counts, possibly repeated. No images, positions or measurements. Plane counts do not establish room closure.'] },
    reads: { scene_inventory: inventory, scene_examples: observations, scene_dimensions: { available: false }, capture_gaps: gaps },
  }
}

export type SceneFacts = ReturnType<typeof savedFacts | typeof liveFacts>

/** Only suggest navigation. No tool dispatches a click, queues a job, moves a thing or edits the scan. */
export function sceneTurn(facts: ReturnType<typeof savedFacts | typeof liveFacts>, current: () => Promise<boolean>) {
  const offered = new Set<View>()
  const found = new Set<string>()
  const reads = facts.reads
  const schemas: SceneHubTurn['tools'] = [
    ...Object.entries(tools).map(([name, description]) => ({
      name, description, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    })),
    { name: 'find_kind', description: 'Look up one object kind even if omitted from the shortlist. A match offers a search button. No position is returned.',
      inputSchema: { type: 'object', properties: { kind: { type: 'string', description: 'A singular object noun, for example chair.' } },
        required: ['kind'], additionalProperties: false } },
    { name: 'offer_view', description: 'Offer a button to inspect a relevant view. The person chooses whether to open it.',
      inputSchema: { type: 'object', properties: { view: { type: 'string', enum: facts.available } },
        required: ['view'], additionalProperties: false } },
  ]
  const call: SceneHubTurn['call'] = async (name, args, signal) => {
    signal.throwIfAborted()
    if (!await current()) throw new Error('Scene changed')
    if (name === 'find_kind' && Object.keys(args).length === 1 && typeof args.kind === 'string') {
      const kind = briefKind(args.kind)
      const match = kind !== 'object' && lookupKind(kind, label => facts.index.find(row => row.kind === label))
      if (!match) return { observed: false, caution: 'Unknown or missing from this list. This does not establish absence.' }
      found.add(match.kind)
      return { observed: true, ...match }
    }
    if (name === 'offer_view' && Object.keys(args).length === 1 && facts.available.includes(args.view as View)) {
      offered.add(args.view as View)
      return { suggestion: args.view, executed: false }
    }
    if (Object.hasOwn(reads, name) && !Object.keys(args).length) return reads[name as keyof typeof reads]
    return { error: 'Unsupported view or parameters. Only read the current scene.' }
  }
  function actions() {
    const task = facts.context.task
    if (facts.available.includes('plan') && (task === 'remodel' || task === 'party' ||
      ('readiness' in facts.context && facts.context.readiness.unverifiedEdges))) offered.add('plan')
    if (facts.available.includes('guide')) offered.add('guide')
    offered.add('things')
    if (facts.available.includes('photos')) offered.add('photos')
    const buttons = [...offered].map(id => ({ id: String(id), label: views[id] }))
    for (const kind of found) buttons.unshift({ id: 'find:' + kind, label: 'Find ' + kind })
    return buttons.slice(0, 3)
  }
  return { tools: schemas, call, actions }
}
