/**
 * Object facts: normalising, merging and editing the physical facts every scanned object can carry.
 *
 * The names and canonical units are Companion Memory's physical Thing (ci.objects; GraphQL ItemType and
 * POST /v1/things): name, category, brand, model, condition, colours, materials, composition, and
 * length/width/height in mm, mass in g, volume (capacity) in mL. ObjectFacts and its companions live in
 * src/world/types.ts (ADR 0002); this module is the one place that turns words into those values.
 *
 * - normalizeFacts(): the vision model's RawObjectFacts ("45 x 40 x 90 cm", "about 12 kg", "grey and black")
 *   into ObjectFacts. Measurements from the model must carry a unit, as Memory's ThingVisionListener requires.
 * - factsFromBox(): a measured box (a Space Setup volume, a scene mesh) into lengthMm/widthMm/heightMm.
 * - mergeFacts(): one value per field, by source precedence: 'user' over 'measured' over 'vision'.
 * - applyFactsPatch() / cleanFactsPatch(): a person's edit (EditPatch.facts), validated the same way on the
 *   client and on the server.
 * - factsToMemoryProperties(): the snake_case record a Memory push carries.
 * - formatFactsSummary() and friends: short text for panels and the schematic map.
 *
 * Browser-safe and server-safe: no DOM, no Node APIs, erasable TypeScript only.
 */
import type { RawObjectFacts } from '../inference/prompt.ts'
import type {
  FactSource, ObjectCondition, ObjectFactKey, ObjectFacts, ObjectFactSources, ObjectFactsPatch, Vec3,
} from '../world/types.ts'

export const OBJECT_FACT_KEYS: readonly ObjectFactKey[] = [
  'name', 'category', 'subcategory', 'brand', 'model', 'condition', 'colors', 'colorHex', 'materials',
  'composition', 'lengthMm', 'widthMm', 'heightMm', 'massG', 'volumeMl', 'estimatedValue', 'currency',
]

/** How each fact is named in a sentence: the editor's details form rows (src/viewer/object-details.ts), in lower case. */
export const FACT_NAMES: Readonly<Record<ObjectFactKey, string>> = {
  name: 'name', category: 'category', subcategory: 'subcategory', brand: 'brand', model: 'model', condition: 'condition',
  colors: 'colours', colorHex: 'swatch', materials: 'materials', composition: 'composition', lengthMm: 'length',
  widthMm: 'width', heightMm: 'height', massG: 'mass', volumeMl: 'capacity', estimatedValue: 'value', currency: 'currency',
}

/** Memory's `condition` CHECK values, in the order a form lists them. */
export const OBJECT_CONDITIONS: readonly ObjectCondition[] = ['new', 'like_new', 'good', 'fair', 'poor', 'broken', 'n/a']

export const FACT_SOURCES: readonly FactSource[] = ['vision', 'measured', 'user']

/** Memory's column bounds (exclusive of 0): a value at or below 0, or above these, is refused. */
export const MAX_LENGTH_MM = 10_000_000
export const MAX_MASS_G = 1_000_000_000
export const MAX_VOLUME_ML = 100_000_000
/** Memory keeps at most 12 colours and 12 materials. */
export const MAX_FACT_WORDS = 12
const MAX_WORD_CHARS = 40
const MAX_NAME_CHARS = 120
const MAX_SHORT_CHARS = 80
const MAX_VALUE = 1_000_000_000

const SOURCE_RANK: Record<FactSource, number> = { vision: 0, measured: 1, user: 2 }

/** Words a model writes when it does not know: never stored as a value. */
const UNKNOWN_WORDS = new Set([
  '', 'null', 'none', 'unknown', 'n/a', 'na', 'not applicable', 'not visible', 'unclear', 'unspecified', 'unbranded',
  'generic', 'no brand', 'not sure', '-', '?',
])

export interface FactsWithSources {
  facts: ObjectFacts
  sources: ObjectFactSources
}

export interface NormalizedFacts {
  facts: ObjectFacts
  /** What was dropped and why, for logs and tests. Never shown as an error to a person. */
  problems: string[]
}

// ─── Text and word lists ───────────────────────────────────────────────────

/** Trims, collapses whitespace and caps the length; empty or an "unknown" word gives undefined. For model output. */
export function normalizeText(value: unknown, maxChars = MAX_SHORT_CHARS): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (UNKNOWN_WORDS.has(text.toLowerCase())) return undefined
  return text.length > maxChars ? text.slice(0, maxChars).trim() : text
}

/**
 * The same for what a person typed: trimmed, whitespace collapsed, capped, empty gives undefined. Words such as
 * "Unbranded", "Generic" or "N/A" are kept: from a person they are an answer, not a model that did not know.
 */
export function normalizePersonText(value: unknown, maxChars = MAX_SHORT_CHARS): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > maxChars ? text.slice(0, maxChars).trim() : text
}

/** Keys that would reach Object.prototype through a plain object: never used as a material or a lookup key. */
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * A list of short lowercase words (colours, materials), from an array or from text split on `,` `;` `/` and
 * "and", deduplicated, dominant first, at most 12. Empty gives undefined.
 */
export function normalizeWordList(value: unknown, max = MAX_FACT_WORDS): string[] | undefined {
  let parts: unknown[]
  if (Array.isArray(value)) parts = value
  else if (typeof value === 'string') parts = value.split(/\s*(?:[,;/]|\band\b|&)\s*/i)
  else return undefined
  const out: string[] = []
  for (const part of parts) {
    if (typeof part !== 'string') continue
    const word = part.toLowerCase().replace(/\s+/g, ' ').replace(/^[\s"'.,;:!?()[\]{}-]+|[\s"'.,;:!?()[\]{}-]+$/g, '').trim()
    if (!word || UNKNOWN_WORDS.has(word) || word.length > MAX_WORD_CHARS) continue
    if (!out.includes(word)) out.push(word)
    if (out.length >= max) break
  }
  return out.length > 0 ? out : undefined
}

/** `#rgb`, `#rrggbb` or the same without `#`, as lowercase `#rrggbb`. Anything else gives undefined. */
export function normalizeColorHex(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const m = value.trim().toLowerCase().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (!m) return undefined
  const hex = m[1]!
  return '#' + (hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex)
}

const CONDITION_ALIASES: Record<string, ObjectCondition> = {
  'new': 'new', 'brand new': 'new', 'unused': 'new', 'sealed': 'new',
  'like new': 'like_new', 'like_new': 'like_new', 'mint': 'like_new', 'excellent': 'like_new', 'as new': 'like_new',
  'good': 'good', 'very good': 'good', 'used': 'good', 'used good': 'good',
  'fair': 'fair', 'ok': 'fair', 'okay': 'fair', 'worn': 'fair', 'average': 'fair', 'used fair': 'fair',
  'poor': 'poor', 'bad': 'poor', 'damaged': 'poor', 'heavily worn': 'poor',
  'broken': 'broken', 'not working': 'broken', 'defective': 'broken',
  'n/a': 'n/a', 'not applicable': 'n/a',
}

/** One of Memory's condition values, from the enum itself or a common word for it. Unknown words give undefined. */
export function normalizeCondition(value: unknown): ObjectCondition | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ')
  if (key === 'n/a' || key === 'na') return 'n/a'
  if (Object.prototype.hasOwnProperty.call(CONDITION_ALIASES, key)) return CONDITION_ALIASES[key]
  const underscored = key.replace(/ /g, '_')
  return Object.prototype.hasOwnProperty.call(CONDITION_ALIASES, underscored) ? CONDITION_ALIASES[underscored] : undefined
}

// ─── Measurements ──────────────────────────────────────────────────────────

const LENGTH_TO_MM: Record<string, number> = {
  mm: 1, millimeter: 1, millimeters: 1, millimetre: 1, millimetres: 1,
  cm: 10, centimeter: 10, centimeters: 10, centimetre: 10, centimetres: 10,
  dm: 100, m: 1000, meter: 1000, meters: 1000, metre: 1000, metres: 1000,
  in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4, '″': 25.4,
  ft: 304.8, foot: 304.8, feet: 304.8, "'": 304.8, '′': 304.8,
  yd: 914.4, yard: 914.4, yards: 914.4,
}

const MASS_TO_G: Record<string, number> = {
  mg: 0.001, g: 1, gram: 1, grams: 1, gramme: 1, grammes: 1,
  kg: 1000, kgs: 1000, kilo: 1000, kilos: 1000, kilogram: 1000, kilograms: 1000, kilogramme: 1000, kilogrammes: 1000,
  t: 1_000_000, tonne: 1_000_000, tonnes: 1_000_000,
  oz: 28.349523125, ounce: 28.349523125, ounces: 28.349523125,
  lb: 453.59237, lbs: 453.59237, pound: 453.59237, pounds: 453.59237,
  st: 6350.29318, stone: 6350.29318,
}

const VOLUME_TO_ML: Record<string, number> = {
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1, millilitres: 1, cc: 1,
  cl: 10, dl: 100, l: 1000, liter: 1000, liters: 1000, litre: 1000, litres: 1000,
  'fl oz': 29.5735295625, floz: 29.5735295625, 'fluid ounce': 29.5735295625, 'fluid ounces': 29.5735295625,
  cup: 236.5882365, cups: 236.5882365, pt: 473.176473, pint: 473.176473, pints: 473.176473,
  qt: 946.352946, quart: 946.352946, quarts: 946.352946, gal: 3785.411784, gallon: 3785.411784, gallons: 3785.411784,
}

const HEDGES = /\b(?:about|approx(?:\.|imately)?|around|roughly|circa|ca\.|est(?:\.|imated)?|nearly|almost|maybe|perhaps)\b|[~≈]/gi

function toNumber(text: string): number {
  // A comma followed by exactly three digits (and no other separator) is a thousands separator; otherwise a decimal comma.
  const t = /^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.')
  return Number(t)
}

/**
 * Sums "<number> <unit>" terms ("5 ft 11 in", "1 kg 250 g") with a unit table, ignoring hedge words. A bare
 * number is taken as already canonical only when `requireUnit` is false. Leftover text, a missing unit or a
 * non-positive total gives undefined.
 */
function parseQuantity(value: unknown, table: Record<string, number>, requireUnit: boolean): number | undefined {
  if (typeof value === 'number') return !requireUnit && Number.isFinite(value) && value > 0 ? value : undefined
  if (typeof value !== 'string') return undefined
  let text = value.toLowerCase().replace(HEDGES, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  if (/^[\d.,]+$/.test(text)) {
    if (requireUnit) return undefined
    const n = toNumber(text)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  // Longest unit names first so "fl oz" wins over "oz" and "mm" over "m".
  const units = Object.keys(table).sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\"']/g, '\\$&'))
  const term = new RegExp(`^(\\d+(?:[.,]\\d+)*)\\s*(${units.join('|')})(?![a-z])\\s*`)
  let total = 0
  let terms = 0
  while (text.length > 0) {
    const m = text.match(term)
    if (!m) return undefined
    const n = toNumber(m[1]!)
    const factor = table[m[2]!]
    if (!Number.isFinite(n) || factor === undefined) return undefined
    total += n * factor
    terms++
    text = text.slice(m[0].length).replace(/^(?:and|\+|,)\s*/, '')
  }
  return terms > 0 && total > 0 ? total : undefined
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** A length with a unit ("90 cm", "3 ft 2 in") in millimetres; a bare number only when `requireUnit` is false. */
export function parseLengthMm(value: unknown, requireUnit = true): number | undefined {
  const mm = parseQuantity(value, LENGTH_TO_MM, requireUnit)
  return mm !== undefined && mm <= MAX_LENGTH_MM ? round3(mm) : undefined
}

/** A mass with a unit ("12 kg", "1 lb 4 oz") in grams; a bare number only when `requireUnit` is false. */
export function parseMassG(value: unknown, requireUnit = true): number | undefined {
  const g = parseQuantity(value, MASS_TO_G, requireUnit)
  return g !== undefined && g <= MAX_MASS_G ? round3(g) : undefined
}

/** A capacity with a unit ("1.5 l", "16 fl oz") in millilitres; a bare number only when `requireUnit` is false. */
export function parseVolumeMl(value: unknown, requireUnit = true): number | undefined {
  const ml = parseQuantity(value, VOLUME_TO_ML, requireUnit)
  return ml !== undefined && ml <= MAX_VOLUME_ML ? round3(ml) : undefined
}

/**
 * "L x W x H unit" (also `×`, `*` or "by"), mapped by position as Memory's normaliser maps it: term 1 is length,
 * term 2 width, term 3 height. A trailing unit governs terms that have none; at least one unit is required.
 * One or two terms fill only the first axes. Anything unreadable gives an empty object.
 */
export function parseDimensions(value: unknown): Pick<ObjectFacts, 'lengthMm' | 'widthMm' | 'heightMm'> {
  if (typeof value !== 'string') return {}
  const text = value.toLowerCase().replace(HEDGES, ' ').replace(/\s+/g, ' ').trim()
  const terms = text.split(/\s*(?:x|×|\*|\bby\b)\s*/).map((t) => t.trim()).filter((t) => t.length > 0)
  if (terms.length === 0 || terms.length > 3) return {}
  const lastUnit = terms[terms.length - 1]!.match(/[a-z"'″′]+$/)?.[0]
  if (!lastUnit && !terms.some((t) => /[a-z"'″′]$/.test(t))) return {}
  const keys: Array<'lengthMm' | 'widthMm' | 'heightMm'> = ['lengthMm', 'widthMm', 'heightMm']
  const out: Pick<ObjectFacts, 'lengthMm' | 'widthMm' | 'heightMm'> = {}
  for (let i = 0; i < terms.length; i++) {
    const withUnit = /[a-z"'″′]$/.test(terms[i]!) ? terms[i]! : `${terms[i]} ${lastUnit ?? ''}`
    const mm = parseLengthMm(withUnit, true)
    if (mm === undefined) return {}
    out[keys[i]!] = mm
  }
  return out
}

const CURRENCY_SYMBOLS: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' }

/** "$40", "40 USD", "about 40" → { value, currency? }. Negative or unreadable gives undefined. */
export function parseMoney(value: unknown): { value: number; currency?: string } | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= MAX_VALUE ? { value } : undefined
  if (typeof value !== 'string') return undefined
  const text = value.replace(HEDGES, ' ').trim()
  const m = text.match(/^([$€£¥])?\s*(\d+(?:[.,]\d+)*)\s*([a-z]{3})?$/i)
  if (!m) return undefined
  const n = toNumber(m[2]!)
  if (!Number.isFinite(n) || n < 0 || n > MAX_VALUE) return undefined
  const currency = m[3] ? m[3].toUpperCase() : m[1] ? CURRENCY_SYMBOLS[m[1]] : undefined
  return currency ? { value: round3(n), currency } : { value: round3(n) }
}

/**
 * {material: fraction} with lowercase keys and values in (0, 1] summing to at most 1.001, from an object
 * ({wood: 0.8, metal: "20%"}) or text ("80% wood, 20% metal", "wood 80%, metal 20%"). Percentages are converted
 * (a "%" sign, or numbers that sum to more than 1.001 and at most 100.5). Anything else gives undefined.
 * With `allowPercent` false (a person's edit, already canonical) only fractions are accepted.
 */
export function normalizeComposition(value: unknown, allowPercent = true): Record<string, number> | undefined {
  const entries: Array<[string, string | number]> = []
  if (typeof value === 'string') {
    for (const part of value.split(/\s*[,;]\s*|\s+and\s+/i)) {
      const p = part.trim()
      if (!p) continue
      const a = p.match(/^(\d+(?:[.,]\d+)?\s*%?)\s+(?:of\s+)?(.+)$/i)
      const b = p.match(/^(.+?)\s*[:=]?\s+(\d+(?:[.,]\d+)?\s*%?)$/i)
      if (a) entries.push([a[2]!, a[1]!])
      else if (b) entries.push([b[1]!, b[2]!])
      else return undefined
    }
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'number' || typeof v === 'string') entries.push([k, v])
      else return undefined
    }
  } else {
    return undefined
  }
  if (entries.length === 0) return undefined
  const parsed: Array<[string, number, boolean]> = []
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.toLowerCase().replace(/\s+/g, ' ').trim()
    if (!key || key.length > MAX_WORD_CHARS || PROTOTYPE_KEYS.has(key)) return undefined
    const pct = typeof rawValue === 'string' && rawValue.trim().endsWith('%')
    const n = typeof rawValue === 'number' ? rawValue : toNumber(rawValue.replace('%', '').trim())
    if (!Number.isFinite(n) || n <= 0) return undefined
    parsed.push([key, n, pct])
  }
  const anyPct = parsed.some(([, , pct]) => pct)
  const sum = parsed.reduce((s, [, n]) => s + n, 0)
  if (!allowPercent && anyPct) return undefined
  const asPercent = allowPercent && (anyPct || (sum > 1.001 && sum <= 100.5 && (sum >= 50 || parsed.every(([, n]) => n >= 1))))
  const out: Record<string, number> = {}
  let total = 0
  for (const [key, n, pct] of parsed) {
    const fraction = Math.round(((asPercent || pct) ? n / 100 : n) * 10_000) / 10_000
    if (!(fraction > 0 && fraction <= 1)) return undefined
    out[key] = (Object.prototype.hasOwnProperty.call(out, key) ? out[key]! : 0) + fraction
    total += fraction
  }
  return total <= 1.001 ? out : undefined
}

// ─── Whole records ─────────────────────────────────────────────────────────

/**
 * The vision model's facts as ObjectFacts. Measurements need a unit. Composition keys are added to materials,
 * as Memory does. Unreadable fields are dropped and named in `problems`.
 */
export function normalizeFacts(raw: RawObjectFacts | null | undefined): NormalizedFacts {
  const facts: ObjectFacts = {}
  const problems: string[] = []
  if (!raw || typeof raw !== 'object') return { facts, problems }
  const text = (key: 'name' | 'category' | 'subcategory' | 'brand' | 'model', max: number, lower = false) => {
    const v = normalizeText(raw[key], max)
    if (v !== undefined) facts[key] = lower ? v.toLowerCase() : v
  }
  text('name', MAX_NAME_CHARS)
  text('category', MAX_SHORT_CHARS, true)
  text('subcategory', MAX_SHORT_CHARS, true)
  text('brand', MAX_SHORT_CHARS)
  text('model', MAX_SHORT_CHARS)
  if (raw.condition !== undefined) {
    const c = normalizeCondition(raw.condition)
    if (c) facts.condition = c
    else if (normalizeText(raw.condition) !== undefined) problems.push(`condition: "${String(raw.condition)}" is not a known condition`)
  }
  const colors = normalizeWordList(raw.colors)
  if (colors) facts.colors = colors
  const hex = normalizeColorHex(raw.colorHex)
  if (hex) facts.colorHex = hex
  else if (raw.colorHex !== undefined && normalizeText(raw.colorHex) !== undefined) problems.push('colorHex: not #rgb or #rrggbb')
  const materials = normalizeWordList(raw.materials)
  if (materials) facts.materials = materials
  if (raw.composition !== undefined) {
    const composition = normalizeComposition(raw.composition)
    if (composition) {
      facts.composition = composition
      const merged = [...(facts.materials ?? [])]
      for (const key of Object.keys(composition)) if (!merged.includes(key) && merged.length < MAX_FACT_WORDS) merged.push(key)
      facts.materials = merged
    } else if (normalizeText(typeof raw.composition === 'string' ? raw.composition : 'x') !== undefined) {
      problems.push('composition: unreadable')
    }
  }
  if (raw.dimensions !== undefined && normalizeText(raw.dimensions) !== undefined) {
    const dims = parseDimensions(raw.dimensions)
    if (Object.keys(dims).length > 0) Object.assign(facts, dims)
    else problems.push(`dimensions: "${String(raw.dimensions)}" has no readable lengths with units`)
  }
  if (raw.mass !== undefined && normalizeText(raw.mass) !== undefined) {
    const g = parseMassG(raw.mass, true)
    if (g !== undefined) facts.massG = g
    else problems.push(`mass: "${String(raw.mass)}" is not a mass with a unit`)
  }
  if (raw.volume !== undefined && normalizeText(raw.volume) !== undefined) {
    const ml = parseVolumeMl(raw.volume, true)
    if (ml !== undefined) facts.volumeMl = ml
    else problems.push(`volume: "${String(raw.volume)}" is not a capacity with a unit`)
  }
  if (raw.estimatedValue !== undefined && normalizeText(raw.estimatedValue) !== undefined) {
    const money = parseMoney(raw.estimatedValue)
    if (money) {
      facts.estimatedValue = money.value
      if (money.currency) facts.currency = money.currency
    } else {
      problems.push('estimatedValue: unreadable')
    }
  }
  return { facts, problems }
}

/** Every fact present in `facts`, attributed to one source. */
export function sourcesFor(facts: ObjectFacts, source: FactSource): ObjectFactSources {
  const sources: ObjectFactSources = {}
  for (const key of OBJECT_FACT_KEYS) if (facts[key] !== undefined) sources[key] = source
  return sources
}

/**
 * Measured dimensions from a box's full side lengths in metres (y up): length is the longer horizontal side,
 * width the shorter, height the vertical. Rounded to whole millimetres. Sides at or below 0 are left out.
 */
export function factsFromBox(size: Vec3): Pick<ObjectFacts, 'lengthMm' | 'widthMm' | 'heightMm'> {
  const mm = (m: number) => (Number.isFinite(m) && m > 0 ? Math.min(MAX_LENGTH_MM, Math.round(m * 1000)) : undefined)
  const a = mm(Math.max(size.x, size.z))
  const b = mm(Math.min(size.x, size.z))
  const h = mm(size.y)
  const out: Pick<ObjectFacts, 'lengthMm' | 'widthMm' | 'heightMm'> = {}
  if (a !== undefined && a > 0) out.lengthMm = a
  if (b !== undefined && b > 0) out.widthMm = b
  if (h !== undefined && h > 0) out.heightMm = h
  return out
}

/**
 * Merges `incoming` into `base`, one value per field. A field takes the incoming value when the base has none,
 * or when the incoming source ranks higher ('user' > 'measured' > 'vision'). At equal rank the base keeps its
 * value unless `replaceSameRank` is set (a newer, more confident capture). A person's value is never replaced by
 * anything but another person's.
 */
export function mergeFacts(base: FactsWithSources, incoming: FactsWithSources, replaceSameRank = false): FactsWithSources {
  const facts: ObjectFacts = { ...base.facts }
  const sources: ObjectFactSources = { ...base.sources }
  for (const key of OBJECT_FACT_KEYS) {
    const value = incoming.facts[key]
    if (value === undefined) continue
    const inSource: FactSource = incoming.sources[key] ?? 'vision'
    const haveValue = facts[key] !== undefined
    const baseSource: FactSource = sources[key] ?? 'vision'
    const take = !haveValue
      || SOURCE_RANK[inSource] > SOURCE_RANK[baseSource]
      || (SOURCE_RANK[inSource] === SOURCE_RANK[baseSource] && replaceSameRank)
    if (take) {
      ;(facts as Record<string, unknown>)[key] = cloneValue(value)
      sources[key] = inSource
    }
  }
  return { facts, sources }
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as T
  if (value && typeof value === 'object') return { ...(value as object) } as T
  return value
}

/**
 * Validates one fact value a person typed, in canonical form (numbers in mm, g, mL; arrays of words; a condition
 * from OBJECT_CONDITIONS). Returns the cleaned value, or a problem.
 */
export function cleanFactValue(key: ObjectFactKey, value: unknown): { value?: unknown; problem?: string } {
  const positive = (max: number) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) {
      return { problem: `${key} must be a number above 0 and at most ${max}` }
    }
    return { value: round3(value) }
  }
  switch (key) {
    case 'name': {
      const v = normalizePersonText(value, MAX_NAME_CHARS)
      return v === undefined ? { problem: 'name must be text' } : { value: v }
    }
    case 'category':
    case 'subcategory': {
      const v = normalizePersonText(value, MAX_SHORT_CHARS)
      return v === undefined ? { problem: `${key} must be text` } : { value: v.toLowerCase() }
    }
    case 'brand':
    case 'model': {
      const v = normalizePersonText(value, MAX_SHORT_CHARS)
      return v === undefined ? { problem: `${key} must be text` } : { value: v }
    }
    case 'condition':
      return typeof value === 'string' && (OBJECT_CONDITIONS as readonly string[]).includes(value)
        ? { value }
        : { problem: `condition must be one of ${OBJECT_CONDITIONS.join(', ')}` }
    case 'colors':
    case 'materials': {
      if (!Array.isArray(value)) return { problem: `${key} must be a list of words` }
      const v = normalizeWordList(value)
      return v === undefined ? { problem: `${key} has no usable words` } : { value: v }
    }
    case 'colorHex': {
      const v = normalizeColorHex(value)
      return v === undefined ? { problem: 'colorHex must be #rgb or #rrggbb' } : { value: v }
    }
    case 'composition': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { problem: 'composition must be {material: fraction}' }
      const v = normalizeComposition(value, false)
      return v === undefined ? { problem: 'composition fractions must be in (0, 1] and sum to at most 1' } : { value: v }
    }
    case 'lengthMm':
    case 'widthMm':
    case 'heightMm':
      return positive(MAX_LENGTH_MM)
    case 'massG':
      return positive(MAX_MASS_G)
    case 'volumeMl':
      return positive(MAX_VOLUME_ML)
    case 'estimatedValue':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_VALUE) {
        return { problem: 'estimatedValue must be a number of at least 0' }
      }
      return { value: round3(value) }
    case 'currency':
      return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim())
        ? { value: value.trim().toUpperCase() }
        : { problem: 'currency must be a three-letter code' }
    default:
      return { problem: `unknown fact ${String(key)}` }
  }
}

/**
 * Validates an EditPatch `facts` body (the server route and the editor both call it). Unknown keys are dropped;
 * a value that fails is a problem (the route answers 400 with it); `null` is kept as a clear. An empty result is
 * `undefined`.
 */
export function cleanFactsPatch(input: unknown): { patch?: ObjectFactsPatch; problem?: string } {
  if (input === undefined || input === null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) return { problem: 'facts must be an object' }
  const patch: ObjectFactsPatch = {}
  for (const key of OBJECT_FACT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    const raw = (input as Record<string, unknown>)[key]
    if (raw === null) {
      ;(patch as Record<string, unknown>)[key] = null
      continue
    }
    if (raw === undefined) continue
    const { value, problem } = cleanFactValue(key, raw)
    if (problem) return { problem: `facts.${problem}` }
    ;(patch as Record<string, unknown>)[key] = value
  }
  return Object.keys(patch).length > 0 ? { patch } : {}
}

/**
 * Applies a person's edit: each value is set with source 'user', each `null` removes the field and its source. A key
 * `from` names is set with that source instead: 'vision' for a value of the vision model's a person kept
 * (EditPatch.factSources).
 */
export function applyFactsPatch(base: FactsWithSources, patch: ObjectFactsPatch, from: ObjectFactSources = {}): FactsWithSources {
  const facts: ObjectFacts = { ...base.facts }
  const sources: ObjectFactSources = { ...base.sources }
  for (const key of OBJECT_FACT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const value = patch[key]
    if (value === undefined) continue
    if (value === null) {
      delete facts[key]
      delete sources[key]
    } else {
      ;(facts as Record<string, unknown>)[key] = cloneValue(value)
      sources[key] = from[key] ?? 'user'
    }
  }
  return { facts, sources }
}

export function isFactsEmpty(facts: ObjectFacts | null | undefined): boolean {
  return !facts || OBJECT_FACT_KEYS.every((key) => facts[key] === undefined)
}

/**
 * The snake_case record a Companion Memory push carries for one object (Memory's ci.objects column names), with
 * canonical values. Absent facts are left out. `estimatedValue` is Memory's `current_value`.
 */
export function factsToMemoryProperties(facts: ObjectFacts): Record<string, unknown> {
  const map: Array<[ObjectFactKey, string]> = [
    ['name', 'name'], ['category', 'category'], ['subcategory', 'subcategory'], ['brand', 'brand'], ['model', 'model'],
    ['condition', 'condition'], ['colors', 'colors'], ['colorHex', 'color_hex'], ['materials', 'materials'],
    ['composition', 'composition'], ['lengthMm', 'length_mm'], ['widthMm', 'width_mm'], ['heightMm', 'height_mm'],
    ['massG', 'mass_g'], ['volumeMl', 'volume_ml'], ['estimatedValue', 'current_value'], ['currency', 'currency'],
  ]
  const out: Record<string, unknown> = {}
  for (const [key, wire] of map) {
    const value = facts[key]
    if (value !== undefined) out[wire] = cloneValue(value)
  }
  return out
}

/** Memory's names for the fact sources, as a push records them (`facts_source`). */
export function factSourcesToMemory(sources: ObjectFactSources): Record<string, FactSource> {
  const out: Record<string, FactSource> = {}
  const wire: Partial<Record<ObjectFactKey, string>> = {
    colorHex: 'color_hex', lengthMm: 'length_mm', widthMm: 'width_mm', heightMm: 'height_mm', massG: 'mass_g',
    volumeMl: 'volume_ml', estimatedValue: 'current_value',
  }
  for (const key of OBJECT_FACT_KEYS) {
    const s = sources[key]
    if (s) out[wire[key] ?? key] = s
  }
  return out
}

// ─── Display ───────────────────────────────────────────────────────────────

export type UnitSystem = 'metric' | 'imperial'

const trim0 = (n: number, digits: number) => {
  const s = n.toFixed(digits)
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}

/** "45 cm", "1.2 m", "17.7 in", "6.6 ft". */
export function formatLength(mm: number, units: UnitSystem = 'metric'): string {
  if (units === 'imperial') {
    const inches = mm / 25.4
    return inches >= 36 ? `${trim0(inches / 12, 1)} ft` : `${trim0(inches, 1)} in`
  }
  if (mm >= 1000) return `${trim0(mm / 1000, 2)} m`
  if (mm >= 10) return `${trim0(mm / 10, 1)} cm`
  return `${trim0(mm, 1)} mm`
}

/** "12 kg", "450 g", "26.5 lb", "8 oz". */
export function formatMass(g: number, units: UnitSystem = 'metric'): string {
  if (units === 'imperial') {
    const lb = g / 453.59237
    return lb >= 1 ? `${trim0(lb, 1)} lb` : `${trim0(g / 28.349523125, 1)} oz`
  }
  return g >= 1000 ? `${trim0(g / 1000, 2)} kg` : `${trim0(g, 0)} g`
}

/** "45 × 40 × 90 cm" (L × W × H, in one unit), or the axes that are known. Empty when none is. */
export function formatDimensions(facts: ObjectFacts, units: UnitSystem = 'metric'): string {
  const axes = [facts.lengthMm, facts.widthMm, facts.heightMm].filter((v): v is number => v !== undefined)
  if (axes.length === 0) return ''
  if (units === 'imperial') return `${axes.map((mm) => trim0(mm / 25.4, 1)).join(' × ')} in`
  const largest = Math.max(...axes)
  if (largest >= 1000) return `${axes.map((mm) => trim0(mm / 1000, 2)).join(' × ')} m`
  return `${axes.map((mm) => trim0(mm / 10, 1)).join(' × ')} cm`
}

/** One line for a card, a pin or the map: size · mass · colours · materials, as far as they are known. */
export function formatFactsSummary(facts: ObjectFacts | null | undefined, units: UnitSystem = 'metric'): string {
  if (!facts) return ''
  const parts: string[] = []
  const dims = formatDimensions(facts, units)
  if (dims) parts.push(dims)
  if (facts.massG !== undefined) parts.push(formatMass(facts.massG, units))
  if (facts.colors?.length) parts.push(facts.colors.slice(0, 3).join(', '))
  if (facts.materials?.length) parts.push(facts.materials.slice(0, 3).join(', '))
  return parts.join(' · ')
}

/** The short badge text for a fact's source. */
export function factSourceLabel(source: FactSource | undefined): string {
  switch (source) {
    case 'user': return 'you'
    case 'measured': return 'measured'
    case 'vision': return 'AI'
    default: return ''
  }
}
