/**
 * The right panel's Details form without its DOM (./object-details-panel.ts draws it): the fields Companion Memory keeps
 * on a physical Thing, how each is shown and read back in the units a person picks, which changes a Save posts, and
 * how a Fill with AI reply is laid in for review.
 *
 * Values are held in Memory's canonical units (mm, g, mL; src/shared/object-facts.ts). The form shows them as cm, kg
 * and L, or in, lb and fl oz, the two unit sets Memory's own Thing form offers.
 *
 * Only the inputs a person changed are read back (`dirty`), so an untouched value shown rounded in the other unit set is
 * never posted as an edit. A changed input that matches the current value posts nothing either. Emptying an input
 * takes a person's value back out (a `null`, which the replay reads as "the scan's value again"); a value from the scan
 * itself cannot be removed that way, only replaced, and the form says so.
 *
 * Pure: plain values in and out, and a fetcher handed in for the describe call, so node can test all of it.
 */
import type { RawObjectFacts } from '../inference/prompt.ts'
import { TAG_MENU, type ThingCategory } from '../shared/thing-categories.ts'
import {
  cleanFactsPatch,
  factSourceLabel,
  normalizeColorHex,
  normalizeComposition,
  normalizeFacts,
  normalizeText,
  normalizeWordList,
  OBJECT_CONDITIONS,
} from '../shared/object-facts.ts'
import type { FactSource, ObjectFactKey, ObjectFacts, ObjectFactSources, ObjectFactsPatch } from '../world/types.ts'

export type DetailsUnits = 'metric' | 'imperial'

/** One input of the form. */
export type DetailsInputId =
  | 'name' | 'description' | 'category' | 'brand' | 'model' | 'condition' | 'colors' | 'colorHex' | 'materials'
  | 'composition' | 'length' | 'width' | 'height' | 'mass' | 'capacity' | 'value' | 'currency'

export type DetailsValues = Record<DetailsInputId, string>

export const DETAILS_INPUTS: readonly DetailsInputId[] = [
  'name', 'description', 'category', 'brand', 'model', 'condition', 'colors', 'colorHex', 'materials', 'composition',
  'length', 'width', 'height', 'mass', 'capacity', 'value', 'currency',
]

/** One row of the form: a label, its inputs, and the facts it writes (none for the description). */
export interface DetailsFieldDef {
  id: string
  label: string
  inputs: readonly DetailsInputId[]
  facts: readonly ObjectFactKey[]
}

export const DETAILS_FIELDS: readonly DetailsFieldDef[] = [
  { id: 'name', label: 'Name', inputs: ['name'], facts: ['name'] },
  { id: 'description', label: 'Description', inputs: ['description'], facts: [] },
  { id: 'category', label: 'Category', inputs: ['category'], facts: ['category'] },
  { id: 'brand', label: 'Brand', inputs: ['brand'], facts: ['brand'] },
  { id: 'model', label: 'Model', inputs: ['model'], facts: ['model'] },
  { id: 'condition', label: 'Condition', inputs: ['condition'], facts: ['condition'] },
  { id: 'colors', label: 'Colours', inputs: ['colors'], facts: ['colors'] },
  { id: 'colorHex', label: 'Swatch', inputs: ['colorHex'], facts: ['colorHex'] },
  { id: 'materials', label: 'Materials', inputs: ['materials'], facts: ['materials'] },
  { id: 'composition', label: 'Composition', inputs: ['composition'], facts: ['composition'] },
  { id: 'dimensions', label: 'Size L × W × H', inputs: ['length', 'width', 'height'], facts: ['lengthMm', 'widthMm', 'heightMm'] },
  { id: 'mass', label: 'Mass', inputs: ['mass'], facts: ['massG'] },
  { id: 'capacity', label: 'Capacity', inputs: ['capacity'], facts: ['volumeMl'] },
  { id: 'value', label: 'Value', inputs: ['value', 'currency'], facts: ['estimatedValue', 'currency'] },
]

/**
 * Companion Memory's things categories, offered as suggestions (the field takes any word): the one tag menu's groups
 * (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004), in its order, quick ones first. The no-category group
 * is not a category, so it is not offered here.
 */
export const CATEGORY_SUGGESTIONS: readonly ThingCategory[] = TAG_MENU.flatMap((group) => (group.category ? [group.category] : []))

/** What is filled in, in words, for someone who can't change it. The panel says the name, the description, the brand and the condition itself. */
export function detailsInWords(facts: ObjectFacts, units: DetailsUnits): Array<{ label: string; value: string }> {
  const values = detailsValuesFrom(facts, undefined, units)
  const said = new Set(['name', 'description', 'brand', 'condition'])
  return DETAILS_FIELDS.filter((field) => !said.has(field.id)).flatMap((field) => {
    const parts = field.inputs.map((input) => values[input].trim()).filter(Boolean)
    if (parts.length === 0) return []
    const unit = field.id === 'dimensions' || field.id === 'mass' || field.id === 'capacity' ? inputUnitLabel(field.inputs[0]!, units) : ''
    return [{ label: field.label, value: [parts.join(field.id === 'dimensions' ? ' × ' : ' '), unit].filter(Boolean).join(' ') }]
  })
}

/** The fact an input writes (the description writes none). */
const INPUT_FACT: Partial<Record<DetailsInputId, ObjectFactKey>> = {
  name: 'name', category: 'category', brand: 'brand', model: 'model', condition: 'condition', colors: 'colors',
  colorHex: 'colorHex', materials: 'materials', composition: 'composition', length: 'lengthMm', width: 'widthMm',
  height: 'heightMm', mass: 'massG', capacity: 'volumeMl', value: 'estimatedValue', currency: 'currency',
}

export function inputFact(input: DetailsInputId): ObjectFactKey | undefined {
  return INPUT_FACT[input]
}

// ─── Units ──────────────────────────────────────────────────────────────────

interface UnitSet {
  length: { label: string; mm: number }
  mass: { label: string; g: number }
  capacity: { label: string; ml: number }
}

export const UNIT_SETS: Record<DetailsUnits, UnitSet> = {
  metric: { length: { label: 'cm', mm: 10 }, mass: { label: 'kg', g: 1000 }, capacity: { label: 'L', ml: 1000 } },
  imperial: { length: { label: 'in', mm: 25.4 }, mass: { label: 'lb', g: 453.59237 }, capacity: { label: 'fl oz', ml: 29.5735295625 } },
}

/** The unit label each measured input is shown in. */
export function inputUnitLabel(input: DetailsInputId, units: DetailsUnits): string {
  const set = UNIT_SETS[units]
  if (input === 'length' || input === 'width' || input === 'height') return set.length.label
  if (input === 'mass') return set.mass.label
  if (input === 'capacity') return set.capacity.label
  return ''
}

/** `value` with at most `digits` decimals and no trailing zeros. */
function trimNumber(value: number, digits: number): string {
  const text = value.toFixed(digits)
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/** A canonical measurement (mm, g, mL) as the number an input shows in `units`. */
function shownMeasure(input: DetailsInputId, canonical: number, units: DetailsUnits): string {
  const set = UNIT_SETS[units]
  if (input === 'length' || input === 'width' || input === 'height') return trimNumber(canonical / set.length.mm, units === 'metric' ? 1 : 2)
  if (input === 'mass') return trimNumber(canonical / set.mass.g, 3)
  if (input === 'capacity') return trimNumber(canonical / set.capacity.ml, units === 'metric' ? 3 : 1)
  return String(canonical)
}

/**
 * What a person typed into a measured input, shown in the other unit set: the same quantity, in the new unit. Text that
 * is not a number is left as typed, so a Save still names it as a problem.
 */
export function convertShown(input: DetailsInputId, text: string, from: DetailsUnits, to: DetailsUnits): string {
  const trimmed = text.trim()
  const n = Number(trimmed.replace(',', '.'))
  if (!trimmed || !Number.isFinite(n) || from === to) return text
  const factor = (units: DetailsUnits) => {
    const set = UNIT_SETS[units]
    return input === 'mass' ? set.mass.g : input === 'capacity' ? set.capacity.ml : set.length.mm
  }
  if (!['length', 'width', 'height', 'mass', 'capacity'].includes(input)) return text
  return shownMeasure(input, n * factor(from), to)
}

/** The number typed into a measured input as canonical units, or a problem. Empty gives null. */
function readMeasure(input: DetailsInputId, text: string, units: DetailsUnits): { value: number | null } | { problem: string } {
  const trimmed = text.trim()
  if (!trimmed) return { value: null }
  const n = Number(trimmed.replace(',', '.'))
  if (!Number.isFinite(n) || n <= 0) return { problem: 'must be a number above 0' }
  const set = UNIT_SETS[units]
  const factor = input === 'mass' ? set.mass.g : input === 'capacity' ? set.capacity.ml : set.length.mm
  return { value: Math.round(n * factor * 1000) / 1000 }
}

// ─── Showing an object's values ─────────────────────────────────────────────

/** Fractions as "80% wood, 20% metal". */
export function formatComposition(composition: Record<string, number> | undefined): string {
  if (!composition) return ''
  return Object.entries(composition)
    .sort((a, b) => b[1] - a[1])
    .map(([material, fraction]) => `${trimNumber(fraction * 100, 1)}% ${material}`)
    .join(', ')
}

/** What every input shows for these facts and this description. */
export function detailsValuesFrom(facts: ObjectFacts, description: string | undefined, units: DetailsUnits): DetailsValues {
  const measure = (input: DetailsInputId, value: number | undefined) => (value === undefined ? '' : shownMeasure(input, value, units))
  return {
    name: facts.name ?? '',
    description: description ?? '',
    category: facts.category ?? '',
    brand: facts.brand ?? '',
    model: facts.model ?? '',
    condition: facts.condition ?? '',
    colors: (facts.colors ?? []).join(', '),
    colorHex: facts.colorHex ?? '',
    materials: (facts.materials ?? []).join(', '),
    composition: formatComposition(facts.composition),
    length: measure('length', facts.lengthMm),
    width: measure('width', facts.widthMm),
    height: measure('height', facts.heightMm),
    mass: measure('mass', facts.massG),
    capacity: measure('capacity', facts.volumeMl),
    value: facts.estimatedValue === undefined ? '' : trimNumber(facts.estimatedValue, 2),
    currency: facts.currency ?? '',
  }
}

const RANK: Record<FactSource, number> = { vision: 0, measured: 1, user: 2 }

/** The source a row's badge shows: the strongest source among the facts it holds ('user' over 'measured' over 'vision'). */
export function fieldSource(
  field: DetailsFieldDef,
  facts: ObjectFacts,
  sources: ObjectFactSources,
  descriptionSource?: FactSource,
  hasDescription = false,
): FactSource | undefined {
  if (field.id === 'description') return hasDescription ? (descriptionSource ?? 'vision') : undefined
  let best: FactSource | undefined
  for (const key of field.facts) {
    if (facts[key] === undefined) continue
    const source = sources[key] ?? 'vision'
    if (!best || RANK[source] > RANK[best]) best = source
  }
  return best
}

/** The badge text of a row (`factSourceLabel`): "you", "measured", "AI", or empty when the row holds nothing. */
export function fieldBadge(
  field: DetailsFieldDef,
  facts: ObjectFacts,
  sources: ObjectFactSources,
  descriptionSource?: FactSource,
  hasDescription = false,
): string {
  return factSourceLabel(fieldSource(field, facts, sources, descriptionSource, hasDescription))
}

/**
 * True when the row holds a value a person set, or one of the vision model's they kept (`kept`, keptVisionValues in
 * ./object-edits.ts), so its Revert has something to take back.
 */
export function fieldRevertable(field: DetailsFieldDef, sources: ObjectFactSources, descriptionSource?: FactSource, kept: ReadonlySet<string> = new Set()): boolean {
  if (field.id === 'description') return descriptionSource === 'user' || kept.has('description')
  return field.facts.some((key) => sources[key] === 'user' || kept.has(key))
}

/** The patch a row's Revert posts: `null` for each of its facts a person set or kept (and for the description). */
export function revertPatch(field: DetailsFieldDef, sources: ObjectFactSources, descriptionSource?: FactSource, kept: ReadonlySet<string> = new Set()): { facts?: ObjectFactsPatch; description?: null } {
  if (field.id === 'description') return descriptionSource === 'user' || kept.has('description') ? { description: null } : {}
  const facts: Record<string, null> = {}
  for (const key of field.facts) if (sources[key] === 'user' || kept.has(key)) facts[key] = null
  return Object.keys(facts).length > 0 ? { facts: facts as ObjectFactsPatch } : {}
}

// ─── Reading the form back ──────────────────────────────────────────────────

/** The object as the form was opened on it. */
export interface DetailsCurrent {
  facts: ObjectFacts
  sources: ObjectFactSources
  description?: string
  descriptionSource?: FactSource
  /** The facts and 'description' that are the vision model's values a person kept (keptVisionValues, ./object-edits.ts). */
  kept?: ReadonlySet<string>
}

/** What a Save of the form posts, and what it could not take. */
export interface DetailsSave {
  facts?: ObjectFactsPatch
  description?: string | null
  /** For values the vision model proposed and a person keeps: 'vision' for each fact `facts` sets (EditPatch.factSources). */
  factSources?: ObjectFactSources
  /** 'vision' when the `description` is the vision model's, kept by a person (EditPatch.descriptionSource). */
  descriptionSource?: 'vision'
  /** Inputs that cannot be read; nothing is saved while there are any. */
  problems: string[]
  /** Inputs emptied over a value from the scan itself, which a clear does not remove. */
  kept: string[]
}

const MAX_DESCRIPTION = 500

const roundCanonical = (n: number) => Math.round(n * 1000) / 1000

function sameFact(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(roundCanonical(a) - roundCanonical(b)) < 0.0015
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as object).sort()
    const kb = Object.keys(b as object).sort()
    return ka.length === kb.length && ka.every((key, i) => key === kb[i] && sameFact((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** One input read as the canonical value of its fact: `null` when empty, or a problem. */
function readInput(input: DetailsInputId, text: string, units: DetailsUnits): { value: unknown } | { problem: string } {
  const trimmed = text.trim()
  switch (input) {
    case 'name':
    case 'category':
    case 'brand':
    case 'model': {
      if (!trimmed) return { value: null }
      const value = normalizeText(trimmed, input === 'name' ? 120 : 80)
      if (value === undefined) return { value: null }
      return { value: input === 'category' ? value.toLowerCase() : value }
    }
    case 'condition':
      if (!trimmed) return { value: null }
      return (OBJECT_CONDITIONS as readonly string[]).includes(trimmed) ? { value: trimmed } : { problem: 'is not one of the listed conditions' }
    case 'colors':
    case 'materials':
      return { value: normalizeWordList(trimmed) ?? null }
    case 'colorHex':
      if (!trimmed) return { value: null }
      return normalizeColorHex(trimmed) ? { value: normalizeColorHex(trimmed) } : { problem: 'must be a colour like #8a8a8a' }
    case 'composition': {
      if (!trimmed) return { value: null }
      const value = normalizeComposition(trimmed, true)
      return value ? { value } : { problem: 'reads like "80% wood, 20% metal", and the parts add up to 100% at most' }
    }
    case 'length':
    case 'width':
    case 'height':
    case 'mass':
    case 'capacity': {
      const read = readMeasure(input, trimmed, units)
      return 'problem' in read ? read : { value: read.value }
    }
    case 'value': {
      if (!trimmed) return { value: null }
      const n = Number(trimmed.replace(',', '.'))
      return Number.isFinite(n) && n >= 0 ? { value: Math.round(n * 1000) / 1000 } : { problem: 'must be a number of at least 0' }
    }
    case 'currency':
      if (!trimmed) return { value: null }
      return /^[A-Za-z]{3}$/.test(trimmed) ? { value: trimmed.toUpperCase() } : { problem: 'must be a three-letter code like USD' }
    default:
      return { value: null }
  }
}

const INPUT_NAMES: Record<DetailsInputId, string> = {
  name: 'Name', description: 'Description', category: 'Category', brand: 'Brand', model: 'Model', condition: 'Condition',
  colors: 'Colours', colorHex: 'Swatch', materials: 'Materials', composition: 'Composition', length: 'Length',
  width: 'Width', height: 'Height', mass: 'Mass', capacity: 'Capacity', value: 'Value', currency: 'Currency',
}

/**
 * The patch a Save posts for the inputs a person changed (`dirty`): each changed value as the person's, and a `null`
 * for each emptied input that held the person's own value. Validated with cleanFactsPatch, the check the server runs.
 * With `source` 'vision' the values are the vision model's that a person keeps (Fill with AI's Keep them). The patch
 * says so, so they keep their AI badge.
 */
export function detailsSave(
  dirty: ReadonlySet<DetailsInputId>,
  values: DetailsValues,
  units: DetailsUnits,
  current: DetailsCurrent,
  source?: 'vision',
): DetailsSave {
  const facts: Record<string, unknown> = {}
  const problems: string[] = []
  const kept: string[] = []
  let description: string | null | undefined

  for (const input of DETAILS_INPUTS) {
    if (!dirty.has(input)) continue
    if (input === 'description') {
      const text = values.description.replace(/\s+/g, ' ').trim()
      if (text.length > MAX_DESCRIPTION) {
        problems.push(`Description is longer than ${MAX_DESCRIPTION} characters.`)
      } else if (!text) {
        if (current.descriptionSource === 'user' || current.kept?.has('description')) description = null
        else if (current.description) kept.push(INPUT_NAMES.description)
      } else if (text !== (current.description ?? '').trim()) {
        description = text
      }
      continue
    }
    const key = INPUT_FACT[input]
    if (!key) continue
    const read = readInput(input, values[input], units)
    if ('problem' in read) {
      problems.push(`${INPUT_NAMES[input]} ${read.problem}.`)
      continue
    }
    if (read.value === null) {
      if (current.sources[key] === 'user' || current.kept?.has(key)) facts[key] = null
      else if (current.facts[key] !== undefined) kept.push(INPUT_NAMES[input])
      continue
    }
    // Retyping the value the object already has posts nothing.
    if (!sameFact(read.value, current.facts[key])) facts[key] = read.value
  }

  const out: DetailsSave = { problems, kept }
  if (Object.keys(facts).length > 0) {
    const cleaned = cleanFactsPatch(facts)
    if (cleaned.problem) problems.push(cleaned.problem)
    else if (cleaned.patch) out.facts = cleaned.patch
  }
  if (description !== undefined) out.description = description
  if (source) {
    const sources: ObjectFactSources = {}
    for (const [key, value] of Object.entries(out.facts ?? {})) if (value !== null) sources[key as ObjectFactKey] = source
    if (Object.keys(sources).length > 0) out.factSources = sources
    if (typeof out.description === 'string') out.descriptionSource = source
  }
  return out
}

// ─── Fill with AI ───────────────────────────────────────────────────────────

/** What a describe reply says about the object. */
export interface DescribeResult {
  facts: ObjectFacts
  description?: string
  label?: string
  confidence?: number
}

/**
 * The first item of a `POST /infer` reply with `mode=describe`: its attributes normalised into facts (the rules the
 * scanner uses, src/shared/object-facts.ts), and its description unless it is the stock "A <label>". A reply in the
 * detect shape (a list) or wrapped in `{detections}` is read the same way. Null when it holds no object.
 */
export function parseDescribeReply(json: unknown): DescribeResult | null {
  let item: unknown = json
  if (json && typeof json === 'object' && !Array.isArray(json) && Array.isArray((json as { detections?: unknown }).detections)) {
    item = (json as { detections: unknown[] }).detections[0]
  } else if (Array.isArray(json)) {
    item = json[0]
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const record = item as Record<string, unknown>
  const attributes = record['attributes']
  const facts = attributes && typeof attributes === 'object' && !Array.isArray(attributes)
    ? normalizeFacts(attributes as RawObjectFacts).facts
    : {}
  const label = typeof record['label'] === 'string' && record['label'].trim() ? record['label'].trim() : undefined
  const rawDescription = typeof record['description'] === 'string' ? record['description'].replace(/\s+/g, ' ').trim() : ''
  const stock = label ? `a ${label}`.toLowerCase() : ''
  const description = rawDescription && rawDescription.toLowerCase() !== stock ? rawDescription.slice(0, MAX_DESCRIPTION) : undefined
  const confidence = typeof record['confidence'] === 'number' && Number.isFinite(record['confidence']) ? record['confidence'] : undefined
  return { facts, ...(description ? { description } : {}), ...(label ? { label } : {}), ...(confidence !== undefined ? { confidence } : {}) }
}

/** What Fill with AI changes in the form: the inputs it filled, with their new text. */
export interface DescribeFill {
  values: Partial<DetailsValues>
  filled: DetailsInputId[]
}

/**
 * The inputs a describe reply fills: only those whose fact is empty or the vision model's ('vision'), never a person's
 * or a measured value, and the description on the same rule. `typed` are the inputs a person typed into and has not
 * saved yet: they are the person's too, and left as typed. The form shows the rest for review; nothing is saved yet.
 */
export function describeFill(
  result: DescribeResult,
  current: DetailsCurrent,
  units: DetailsUnits,
  typed: ReadonlySet<DetailsInputId> = new Set(),
): DescribeFill {
  const shown = detailsValuesFrom(result.facts, result.description, units)
  const values: Partial<DetailsValues> = {}
  const filled: DetailsInputId[] = []
  for (const input of DETAILS_INPUTS) {
    if (typed.has(input)) continue
    if (input === 'description') {
      if (!result.description) continue
      const mine = current.descriptionSource === 'user'
      if (mine || result.description === current.description) continue
      values.description = result.description
      filled.push(input)
      continue
    }
    const key = INPUT_FACT[input]
    if (!key || result.facts[key] === undefined) continue
    const source = current.sources[key]
    if (current.facts[key] !== undefined && source !== undefined && source !== 'vision') continue
    if (sameFact(result.facts[key], current.facts[key])) continue
    values[input] = shown[input]
    filled.push(input)
  }
  return { values, filled }
}

/** The answer to a describe call: what the model said, or why there is nothing. */
export type DescribeOutcome = { ok: true; result: DescribeResult } | { ok: false; message: string }

/** Long enough for a full describe reply from a small local model; the server answers 504 at 60 s. */
export const DESCRIBE_TIMEOUT_MS = 75_000

function describeError(status: number, body: string): string {
  let error = ''
  let code = ''
  try {
    const parsed = JSON.parse(body) as { error?: unknown; code?: unknown }
    if (typeof parsed.error === 'string') error = parsed.error
    if (typeof parsed.code === 'string') code = parsed.code
  } catch {
    error = body.trim().slice(0, 200)
  }
  if (status === 503 && code === 'model-loading') return 'The vision model is still loading on the server. Try again in a minute.'
  if (status === 503) return `The vision model is not available on the server${error ? `: ${error}` : '.'}`
  if (status === 504) return 'The vision model took too long to answer. Try again, or fill the fields by hand.'
  if (status === 413) return 'The picture is too large for the server.'
  if (status === 400 && code === 'bad-image') return 'The server could not read the picture.'
  return `The server answered ${status}${error ? `: ${error}` : '.'}`
}

/**
 * Asks the server's vision model about one object: `POST /infer` with the picture as `image`, `mode=describe` and the
 * object's label as a hint. `url` is the route with the page's token (the viewer's withAccessToken). `failed` gives what
 * is said of a request that failed, from its status (0 for no answer) and the words here: ../ui/fp/failure-text.ts.
 */
export async function describeObject(
  image: Blob,
  label: string,
  url: string,
  failed: (status: number, words: string) => Promise<string>,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = (u, init) => fetch(u, init),
  timeoutMs = DESCRIBE_TIMEOUT_MS,
): Promise<DescribeOutcome> {
  const form = new FormData()
  form.append('image', image, 'object.jpg')
  form.append('mode', 'describe')
  if (label.trim()) form.append('label', label.trim())
  let response: Response
  try {
    response = await fetcher(url, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    const name = (error as { name?: string } | null)?.name
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, message: 'The server did not answer in time. Try again, or fill the fields by hand.' }
    return { ok: false, message: await failed(0, 'Could not reach the server to ask the vision model.') }
  }
  if (!response.ok) return { ok: false, message: await failed(response.status, describeError(response.status, await response.text().catch(() => ''))) }
  let json: unknown
  try {
    json = await response.json()
  } catch {
    return { ok: false, message: 'The server\'s answer was not readable.' }
  }
  const result = parseDescribeReply(json)
  if (!result) return { ok: false, message: 'The vision model found no object in the picture.' }
  return { ok: true, result }
}

/** True when a describe result gives nothing the form can show: no facts and no description. */
export function describeIsEmpty(result: DescribeResult): boolean {
  return Object.keys(result.facts).length === 0 && !result.description
}
