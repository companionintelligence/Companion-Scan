/**
 * A person's own fields on a tag (TAM-6): names of their own, beyond Memory's facts, each with a type and a value. The
 * Quest app adds them in its tag sheet and exports them as `fields` in the GLB node's extras and the sidecar's detection
 * entry; this reads them, edits them through a patch (EditPatch.fields) and sends them to Memory.
 *
 * The wire form and the rules are the Quest's (TagFields.cs in the Unity perception package):
 *
 *   {"<key>": {"type": "string" | "float" | "integer" | "date" | "boolean", "value": ...}}
 *
 *   - at most MAX_TAG_FIELDS fields; a key is squeezed and trimmed, at most MAX_TAG_FIELD_KEY_CHARS, and unique ignoring case;
 *   - a key is never one of Memory's own names (a fact's, or description, type, label): those are set as what they are;
 *   - text is squeezed, at most MAX_TAG_FIELD_TEXT_CHARS, never empty; a float is finite; an integer whole and under 1e15
 *     in size; a date a real `yyyy-MM-dd` day; a boolean true or false.
 *
 * Reading (readTagFields) leaves out what breaks a rule, as the Quest's FromJson does, so an odd entry never costs a scan
 * its others. Editing (cleanTagFieldsPatch) refuses it, so a person is told.
 *
 * In a patch, `null` takes back a person's own value for a key: the scan's own value, if it has one, shows again, as a
 * cleared fact's does (src/shared/thing_tags.ts).
 *
 * Node-API-free (ADR 0002).
 */
import { OBJECT_FACT_KEYS } from './object-facts.ts'
import type { TagField, TagFieldType, TagFields, TagFieldsPatch } from '../world/types.ts'

// Declared in the types hub with the patch that carries them (src/world/types.ts), and re-exported for every reader here.
export type { TagField, TagFieldType, TagFields, TagFieldsPatch }

export const MAX_TAG_FIELDS = 24
export const MAX_TAG_FIELD_KEY_CHARS = 40
export const MAX_TAG_FIELD_TEXT_CHARS = 200

export const TAG_FIELD_TYPES: readonly TagFieldType[] = ['string', 'float', 'integer', 'date', 'boolean']

/** Memory's names that are not facts: set on the tag itself, never as a person's own field. */
const MEMORY_ONLY_KEYS = ['description', 'type', 'label'] as const

/**
 * Memory's facts the Quest holds (ObjectFacts.Keys in the Unity perception package) that OBJECT_FACT_KEYS does not yet:
 * the Quest refuses them as a field's name too (TagFields.IsMemoryKey), so both sides keep the same names for Memory.
 */
export const QUEST_ONLY_FACT_KEYS = [
  'purchasePrice', 'quantity', 'acquiredAt', 'acquisitionMethod', 'acquiredFrom', 'manufacturedAt', 'expiresAt',
] as const

const RESERVED = new Set([...OBJECT_FACT_KEYS, ...QUEST_ONLY_FACT_KEYS, ...MEMORY_ONLY_KEYS].map((key) => key.toLowerCase()))

/** Keys an object must never be given by a field read from JSON. */
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function squeeze(text: string, max: number): string {
  const squeezed = text.replace(/\s+/g, ' ').trim()
  return squeezed.length > max ? squeezed.slice(0, max).trim() : squeezed
}

/** A field's key as kept: squeezed, trimmed, at most MAX_TAG_FIELD_KEY_CHARS. Empty when blank. */
export function cleanTagFieldKey(key: string): string {
  return squeeze(key, MAX_TAG_FIELD_KEY_CHARS)
}

/** Whether `key` (case ignored) is one of Memory's own names: a fact (the Quest's included), description, type or label. */
export function isMemoryKey(key: string): boolean {
  return RESERVED.has(key.toLowerCase())
}

/** Whether `text` is a real day written `yyyy-MM-dd`. */
export function isDateText(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** `value` as a field of `type` holds it, or null when it is not one (TagFields.Normalize). */
export function normalizeTagFieldValue(type: TagFieldType, value: unknown): string | number | boolean | null {
  switch (type) {
    case 'string': {
      if (typeof value !== 'string') return null
      const text = squeeze(value, MAX_TAG_FIELD_TEXT_CHARS)
      return text.length > 0 ? text : null
    }
    case 'float':
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) < 1e15 ? value : null
    case 'date':
      return typeof value === 'string' && isDateText(value) ? value : null
    case 'boolean':
      return typeof value === 'boolean' ? value : null
  }
}

function isTagFieldType(value: unknown): value is TagFieldType {
  return typeof value === 'string' && (TAG_FIELD_TYPES as readonly string[]).includes(value)
}

/** The field one JSON entry describes, or null when it breaks a rule. */
function fieldOf(entry: unknown): TagField | null {
  if (!isRecord(entry) || !isTagFieldType(entry['type'])) return null
  const value = normalizeTagFieldValue(entry['type'], entry['value'])
  return value === null ? null : { type: entry['type'], value }
}

/** The key `key` is kept under in `fields` when another spelling of it (case ignored) is already there, else undefined. */
function existingKey(fields: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const lower = key.toLowerCase()
  return Object.keys(fields).find((candidate) => candidate.toLowerCase() === lower)
}

/**
 * The fields of a sidecar entry or a node's extras, or undefined when there are none. An entry that breaks a rule is left
 * out; past MAX_TAG_FIELDS the rest are left out (TagFields.FromJson).
 */
export function readTagFields(value: unknown): TagFields | undefined {
  if (!isRecord(value)) return undefined
  const fields: TagFields = {}
  let count = 0
  for (const [rawKey, entry] of Object.entries(value)) {
    if (count >= MAX_TAG_FIELDS) break
    const key = cleanTagFieldKey(rawKey)
    if (!key || PROTOTYPE_KEYS.has(key) || isMemoryKey(key) || existingKey(fields, key) !== undefined) continue
    const field = fieldOf(entry)
    if (!field) continue
    fields[key] = field
    count += 1
  }
  return count > 0 ? fields : undefined
}

/**
 * An edit to a tag's own fields, checked: `{ok: true, patch}` with each key cleaned, or the problem a person is told. A
 * field must keep the rules; `null` takes back a person's value for the key, so the scan's own value of it, if any, is
 * the one shown, exported and sent again (the header). A patch cannot remove a field the scan itself holds. An empty
 * object is no edit (`patch` undefined).
 */
export function cleanTagFieldsPatch(value: unknown): { ok: true; patch?: TagFieldsPatch } | { ok: false; problem: string } {
  if (value === undefined || value === null) return { ok: true }
  if (!isRecord(value)) return { ok: false, problem: 'fields must be an object of {type, value} by name' }
  const patch: TagFieldsPatch = {}
  const entries = Object.entries(value)
  if (entries.length > MAX_TAG_FIELDS) return { ok: false, problem: `a tag holds at most ${MAX_TAG_FIELDS} fields of its own` }
  for (const [rawKey, entry] of entries) {
    const key = cleanTagFieldKey(rawKey)
    if (!key) return { ok: false, problem: 'a field needs a name' }
    if (rawKey.replace(/\s+/g, ' ').trim().length > MAX_TAG_FIELD_KEY_CHARS) {
      return { ok: false, problem: `a field's name is at most ${MAX_TAG_FIELD_KEY_CHARS} characters` }
    }
    if (PROTOTYPE_KEYS.has(key)) return { ok: false, problem: `"${key}" cannot be a field's name` }
    if (isMemoryKey(key)) return { ok: false, problem: `"${key}" is one of the tag's own fields: set it as that, not as a field of your own` }
    if (existingKey(patch, key) !== undefined) return { ok: false, problem: `the field "${key}" is named twice` }
    if (entry === null) {
      patch[key] = null
      continue
    }
    if (!isRecord(entry) || !isTagFieldType(entry['type'])) {
      return { ok: false, problem: `the field "${key}" needs a type: ${TAG_FIELD_TYPES.join(', ')}` }
    }
    if (entry['type'] === 'string' && typeof entry['value'] === 'string' && squeeze(entry['value'], Infinity).length > MAX_TAG_FIELD_TEXT_CHARS) {
      return { ok: false, problem: `the field "${key}" is at most ${MAX_TAG_FIELD_TEXT_CHARS} characters` }
    }
    const field = fieldOf(entry)
    if (!field) return { ok: false, problem: `the field "${key}" does not hold a ${entry['type']}` }
    patch[key] = field
  }
  return entries.length > 0 ? { ok: true, patch } : { ok: true }
}

/**
 * `base` with `patch` applied: a field sets its key (replacing another spelling of it), `null` removes it. Undefined when
 * nothing is left. A key past MAX_TAG_FIELDS is not added.
 */
export function applyTagFieldsPatch(base: Readonly<TagFields> | undefined, patch: Readonly<TagFieldsPatch>): TagFields | undefined {
  const next: TagFields = { ...(base ?? {}) }
  for (const [key, entry] of Object.entries(patch)) {
    // A world file edited by hand can hold anything: a key that would set the object's prototype, or a field that
    // breaks a rule, is passed over as readTagFields passes it over.
    if (PROTOTYPE_KEYS.has(key)) continue
    const existing = existingKey(next, key)
    if (entry === null) {
      if (existing !== undefined) delete next[existing]
      continue
    }
    const field = fieldOf(entry)
    if (!field) continue
    if (existing !== undefined && existing !== key) delete next[existing]
    if (existing === undefined && Object.keys(next).length >= MAX_TAG_FIELDS) continue
    next[key] = field
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/**
 * Two edits as one: `later` over `earlier`, key by key. A later entry for a key (another spelling of it included) replaces
 * the earlier one, a `null` too, so `applyTagFieldsPatch(applyTagFieldsPatch(x, earlier), later)` and
 * `applyTagFieldsPatch(x, mergeTagFieldsPatches(earlier, later))` are the same fields: the editor stages edits with this,
 * and the replay, the export and the Memory push lay the saved patch with applyTagFieldsPatch.
 */
export function mergeTagFieldsPatches(earlier: Readonly<TagFieldsPatch> | undefined, later: Readonly<TagFieldsPatch>): TagFieldsPatch {
  const merged: TagFieldsPatch = { ...(earlier ?? {}) }
  for (const [key, entry] of Object.entries(later)) {
    if (PROTOTYPE_KEYS.has(key)) continue
    const existing = existingKey(merged, key)
    if (existing !== undefined) delete merged[existing]
    merged[key] = entry === null ? null : { type: entry.type, value: entry.value }
  }
  return merged
}

/** The fields as one line for a reader, in the order they were added: `serial: 12-345 · bought: 2024-05-01`. */
export function tagFieldsLine(fields: Readonly<TagFields> | undefined): string {
  if (!fields) return ''
  return Object.entries(fields)
    .map(([key, field]) => `${key}: ${field.type === 'boolean' ? (field.value ? 'yes' : 'no') : String(field.value)}`)
    .join(' · ')
}
