/** Scoped, text-only views for the same conversation in capture and review. */
import { z } from 'zod'
import { briefKind, SCENE_TASKS, type SceneTask } from '../../src/shared/scene-tasks.ts'
import type { sceneBrief } from '../agent_mcp/scene_brief.ts'
import type { SceneHubTurn } from './hub.ts'

const text = z.string().trim().min(1).max(1000)
const question = z.object({
  question: text,
  task: z.enum(SCENE_TASKS).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: text }).strict()).max(4).default([]),
}).strict()
const count = z.number().int().min(0).max(100_000)
const observations = z.array(z.object({
  kind: z.string().min(1).max(60).refine(label => briefKind(label) === label),
  count: count.min(1), uncertain: count,
}).strict().refine(row => row.uncertain <= row.count)).max(32)
  .refine(rows => new Set(rows.map(row => row.kind)).size === rows.length)

export const liveQuestion = question.extend({
  live: z.object({
    observations, tracking: z.boolean(), photos: count, truncated: z.boolean(),
    planes: z.object({ floors: count, walls: count, ceilings: count }).strict().nullable(),
  }).strict().refine(v => v.tracking || !v.planes),
})
const scanId = z.string().min(1).max(160)
export const savedQuestion = question.extend({
  scanId: scanId.optional(),
  scanIds: z.array(scanId).min(1).max(64).refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(q => !(q.scanId && q.scanIds))
export type Live = z.infer<typeof liveQuestion>['live']

/** Optional explicit task takes priority. A short follow-up keeps its last topic. */
export function taskFor(turn: z.infer<typeof question>): SceneTask {
  if (workshopQuestion(turn.question)) return 'workshop'
  if (turn.task) return turn.task
  for (const q of [turn.question, ...turn.history.filter(t => t.role === 'user').map(t => t.content).reverse()]) {
    if (workshopQuestion(q)) return 'workshop'
    if (/\b(recipes?|ingredients?|cook\w*|dinner|lunch|breakfast|meal)\b/i.test(q)) return 'recipes'
    if (/\b(fort|pillow|blanket)s?\b/i.test(q)) return 'fort'
    if (/\b(gardens?|yard|plants?|flowers?|poem|forest)\b/i.test(q)) return 'garden'
    if (/\b(remodel\w*|renovat\w*|contractor)\b/i.test(q)) return 'remodel'
    if (/\b(party|guests?|rearrange|furniture)\b/i.test(q)) return 'party'
    if (/\b(inventory|office|equipment|assets?)\b/i.test(q)) return 'inventory'
  }
  return 'overview'
}

function workshopQuestion(q: string) {
  return /\b(fire|hazards?|flammable|workshop|combustible|overload(?:ed|ing)?|electrical safety)\b/i.test(q)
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
    context: { source: 'saved', scans, task, inventory, dimensions, readiness, guidance, notes, views: ['things', 'plan', 'photos'] },
    reads: { scene_inventory: inventory, scene_examples: examples, scene_dimensions: dimensions, capture_gaps: readiness },
  }
}

const liveGuidance: Record<SceneTask, string> = {
  overview: 'Ask for an additional angle when coverage is uncertain.',
  garden: 'For a poem use observed details. Ask for a close-up before discussing species.',
  fort: 'Suggest light materials and open exits. Verify stable supports in person.',
  workshop: 'Offer only visible prompts for a personal check. No safety clearance or code assessment.',
  inventory: 'Group observations by type. Flag possible duplicates and unreadable identifiers.',
  remodel: 'Suggest measurements to take. Do not infer dimensions, services or load-bearing structures.',
  party: 'Ask about guest count, paths and distances. Do not infer clearance or capacity.',
  recipes: 'Check ingredients and allergies with the person. Do not infer edibility or freshness from a label.',
}
export function liveFacts(live: Live, task: SceneTask) {
  const { observations, truncated, ...coverage } = live
  const inventory = { observations, truncated }
  const gaps = { ...coverage, next: !live.tracking ? 'Recover tracking first.' : !live.planes ? 'Surface coverage unknown.'
    : !live.planes.floors ? 'Include the floor.' : !live.planes.ceilings ? 'Include the ceiling.'
    : !live.planes.walls ? 'Include the walls.' : 'Check corners and unobserved areas.' }
  const evidence = [
    live.tracking ? 'Tracking active' : 'Tracking unavailable',
    ...(live.planes ? [live.planes.floors + ' floor · ' + live.planes.walls + ' wall · ' + live.planes.ceilings + ' ceiling planes'] : []),
    ...observations.slice(0, 4).map(row => row.kind + ' × ' + row.count + (row.uncertain ? ' · check' : '')),
    ...(truncated ? ['Partial list'] : []),
  ]
  return {
    source: 'Live walk', evidence, available: ['things', 'more', 'guide'] as View[], index: observations,
    context: { source: 'live', task, inventory, coverage: gaps, guidance: liveGuidance[task], views: ['things', 'more', 'guide'],
      notes: ['Provisional detection counts, possibly repeated. No images, positions or measurements. Plane counts do not establish room closure.'] },
    reads: { scene_inventory: inventory, scene_examples: observations, scene_dimensions: { available: false }, capture_gaps: gaps },
  }
}

type SceneFacts = ReturnType<typeof savedFacts | typeof liveFacts>

/** In replay even a small, correct count attracted invented details, and a
 * model guessed a clearance from the word 'heater'. Keep these replies tied
 * to observed labels. See docs/operations/SCENE_COMPANION.md. */
export function evidenceAnswer(facts: SceneFacts, question: string) {
  const index = facts.index
  if (facts.context.task === 'workshop') {
    const notes: string[] = []
    const check = (kinds: string[], prompt: string) => {
      const labels = index.filter(row => kinds.includes(row.kind)).map(row => row.kind)
      if (labels.length) notes.push(labels.join(', ') + ' — ' + prompt)
    }
    check(['heater', 'oven', 'fireplace', 'stove'], 'Check what is close to the heat source against the equipment instructions.')
    check(['power strip', 'cable', 'extension cord', 'cord', 'outlet', 'battery', 'charger'],
      'Check the condition of the equipment and how it is connected.')
    check(['paint', 'paint can'], 'Read the container label and verify storage conditions in person.')
    check(['door', 'doorway', 'exit'], 'Check that the exit is accessible.')
    if (!notes.length) notes.push('I have no specific matches to check. Inspect heat sources, electrical equipment, stored materials and exits in person.')
    return { answer: ['Possible labels to check in person', ...notes,
      'A scan cannot verify distances, contents, equipment condition or fire safety. Ask a qualified professional to assess the site.'].join('\n\n'),
      mode: 'evidence' as const, toolsUsed: [] }
  }
  const query = question.toLowerCase()
  const count = /\b(?:how many|count(?: the)?|number of)\s+([a-z ]+?)(?=\s+(?:have|do|did|are|were|need|still|in this scan|so far)\b|[?.!]|$)/.exec(query)
  if (!count || /\b(fit|could|would|can|buy|enough|near|under|left|right|per|beside|inside)\b/.test(query)) return null
  const noun = count[1]!.trim()
  const match = index.find(row => row.kind !== 'object' && (row.kind === noun || row.kind + 's' === noun))
  if (!match) return null
  const description = facts.context.source === 'live' ? 'Live detections can repeat the same item.' : 'These are positioned objects. Walks can overlap.'
  const matches = match.count === 1 ? '1 match' : match.count + ' matches'
  const review = match.uncertain === 1 ? '1 needs review.' : match.uncertain + ' need review.'
  return { answer: 'I found ' + matches + ' for “' + match.kind + '”. ' + review + ' ' + description +
    ' Use Find to inspect the matches.', mode: 'evidence' as const, toolsUsed: ['find_kind'], kind: match.kind }
}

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
      const match = kind !== 'object' && facts.index.find(row => row.kind === kind)
      if (!match) return { observed: false, caution: 'Unknown or missing from this list. This does not establish absence.' }
      found.add(kind)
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
    if (facts.available.includes('plan') && (task === 'remodel' || task === 'party')) offered.add('plan')
    if (facts.available.includes('guide')) offered.add('guide')
    offered.add('things')
    if (facts.available.includes('photos')) offered.add('photos')
    const buttons = [...offered].map(id => ({ id: String(id), label: views[id] }))
    for (const kind of found) buttons.unshift({ id: 'find:' + kind, label: 'Find ' + kind })
    return buttons.slice(0, 3)
  }
  return { tools: schemas, call, actions }
}
