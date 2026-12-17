/**
 * The rules of the right panel's Fields section (./object-fields-panel.ts): a person's own fields on a tag (TAM-6,
 * src/shared/tag-fields.ts), which the Quest adds in its tag sheet, edited here with the headset's rules.
 *
 * A field has a name of the person's own, a type (Text, Number, Whole number, Date, Yes / no: the headset's words for
 * `string`, `float`, `integer`, `date` and `boolean`) and a value. A new field is named the way the headset's "Own field"
 * names one (AddOwnField in the Quest app's ScanApp.TagSheet.cs): "type", "label" and "kind" are the object's name, which
 * Rename sets; one of Memory's fields, by its name, its label or a common other word for it, is set as that field, not as a
 * field of the person's own; any other of Memory's names is kept for Memory; and a name the object has already opens that
 * field, with its type. A value keeps the rules tag-fields.ts holds for both sides (TagFields.cs on the Quest).
 *
 * A save sends `{ fields: { <key>: {type, value} } }`, or `{ <key>: null }` to take a person's value back: the scan's own
 * value of the key shows again, and a field only a person added goes. A field the scan holds can be changed and taken
 * back, not removed (cleanTagFieldsPatch). The patches go through the right panel's one save queue, with the patch revision
 * (TAM-7), as every other field of the object does.
 *
 * DOM-free: tests/unit/node/object_fields.test.ts runs it in node.
 */
import {
  cleanTagFieldKey,
  isDateText,
  isMemoryKey,
  MAX_TAG_FIELD_TEXT_CHARS,
  MAX_TAG_FIELDS,
  normalizeTagFieldValue,
  type TagField,
  type TagFields,
  type TagFieldsPatch,
  type TagFieldType,
} from '../shared/tag-fields.ts'

/** The types a field can hold, in the order the headset offers them, with its words for each. */
export const OWN_FIELD_TYPES: ReadonlyArray<{ type: TagFieldType; label: string }> = [
  { type: 'string', label: 'Text' },
  { type: 'float', label: 'Number' },
  { type: 'integer', label: 'Whole number' },
  { type: 'date', label: 'Date' },
  { type: 'boolean', label: 'Yes / no' },
]

/** The headset's word for a type. */
export function ownFieldTypeLabel(type: TagFieldType): string {
  return OWN_FIELD_TYPES.find((entry) => entry.type === type)?.label ?? type
}

/** Where this editor sets one of Memory's fields: the Details section, the Notes box, or nowhere yet. */
type MemoryFieldPlace = 'details' | 'notes' | null

/**
 * Memory's fields by every word the headset knows them by: the key, the tag sheet's label and the other words
 * MemoryFieldNamed takes (ScanApp.TagSheet.cs), in lower case. `label` is this editor's name for the field where it sets
 * it, and the headset's otherwise.
 */
const MEMORY_FIELD_WORDS: ReadonlyArray<{ words: readonly string[]; label: string; place: MemoryFieldPlace }> = [
  { words: ['name'], label: 'Name', place: 'details' },
  { words: ['colors', 'colour', 'colours', 'color'], label: 'Colours', place: 'details' },
  { words: ['size', 'dimensions'], label: 'Size', place: 'details' },
  { words: ['brand'], label: 'Brand', place: 'details' },
  { words: ['model'], label: 'Model', place: 'details' },
  { words: ['materials', 'material'], label: 'Materials', place: 'details' },
  { words: ['condition'], label: 'Condition', place: 'details' },
  { words: ['massg', 'weight', 'mass'], label: 'Mass', place: 'details' },
  { words: ['volumeml', 'capacity'], label: 'Capacity', place: 'details' },
  { words: ['estimatedvalue', 'value'], label: 'Value', place: 'details' },
  { words: ['purchaseprice', 'price paid', 'price', 'cost'], label: 'Price paid', place: null },
  { words: ['currency'], label: 'Currency', place: 'details' },
  { words: ['quantity'], label: 'Quantity', place: null },
  { words: ['acquiredat', 'acquired'], label: 'Acquired', place: null },
  { words: ['acquisitionmethod', 'how acquired'], label: 'How acquired', place: null },
  { words: ['acquiredfrom', 'acquired from'], label: 'Acquired from', place: null },
  { words: ['manufacturedat', 'made'], label: 'Made', place: null },
  { words: ['expiresat', 'expires'], label: 'Expires', place: null },
  { words: ['category'], label: 'Category', place: 'details' },
  { words: ['subcategory'], label: 'Subcategory', place: null },
  { words: ['description'], label: 'Description', place: 'details' },
  { words: ['notes', 'note'], label: 'Notes', place: 'notes' },
]

/** Names the headset takes as the object's own name (its Type page), which this editor's Rename sets. */
const NAME_WORDS = new Set(['type', 'label', 'kind'])

/** Names an object must never be given by a field (cleanTagFieldsPatch refuses them too). */
const PROTOTYPE_WORDS = new Set(['__proto__', 'constructor', 'prototype'])

/** What a name typed for a new field comes to. */
export type OwnFieldName =
  | { kind: 'new'; key: string }
  /** The object has a field of that name (case ignored): it is changed in its row, with its type. */
  | { kind: 'existing'; key: string }
  /** Not a name for a field of the person's own; `goTo` is where this editor sets what it names, when it does. */
  | { kind: 'refused'; problem: string; goTo?: 'rename' | 'details' | 'notes' }

/** The key `name` is kept under in `fields` (case ignored), or undefined. */
export function ownFieldKeyOf(fields: Readonly<TagFields> | undefined, name: string): string | undefined {
  const lower = name.toLowerCase()
  return Object.keys(fields ?? {}).find((key) => key.toLowerCase() === lower)
}

/** What `text`, typed as a new field's name, comes to on an object that shows `fields` (the headset's AddOwnField). */
export function ownFieldName(text: string, fields: Readonly<TagFields> | undefined): OwnFieldName {
  const name = cleanTagFieldKey(text)
  if (!name) return { kind: 'refused', problem: 'A field needs a name.' }
  const lower = name.toLowerCase()
  if (NAME_WORDS.has(lower)) return { kind: 'refused', problem: `"${name}" is the object's name: change it with Rename.`, goTo: 'rename' }
  const memory = MEMORY_FIELD_WORDS.find((entry) => entry.words.includes(lower))
  if (memory?.place === 'details') return { kind: 'refused', problem: `${memory.label} is one of Memory's fields: set it in Details.`, goTo: 'details' }
  if (memory?.place === 'notes') return { kind: 'refused', problem: 'Notes are one of Memory\'s fields: write them in Notes.', goTo: 'notes' }
  if (memory) return { kind: 'refused', problem: `${memory.label} is one of Memory's fields: give your field another name.` }
  if (isMemoryKey(name)) return { kind: 'refused', problem: `"${name}" is kept for Memory: give your field another name.` }
  if (PROTOTYPE_WORDS.has(name)) return { kind: 'refused', problem: `"${name}" cannot be a field's name.` }
  const existing = ownFieldKeyOf(fields, name)
  if (existing !== undefined) return { kind: 'existing', key: existing }
  if (Object.keys(fields ?? {}).length >= MAX_TAG_FIELDS) {
    return { kind: 'refused', problem: `An object holds at most ${MAX_TAG_FIELDS} fields of its own.` }
  }
  return { kind: 'new', key: name }
}

/** A value typed for a field of `type`, read as the field holds it, or what is wrong with it. */
export function ownFieldValue(key: string, type: TagFieldType, text: string): { ok: true; value: TagField['value'] } | { ok: false; problem: string } {
  const typed = text.trim()
  switch (type) {
    case 'string': {
      if (!typed) return { ok: false, problem: `${key} needs some text.` }
      if (text.replace(/\s+/g, ' ').trim().length > MAX_TAG_FIELD_TEXT_CHARS) {
        return { ok: false, problem: `${key} is at most ${MAX_TAG_FIELD_TEXT_CHARS} characters.` }
      }
      const value = normalizeTagFieldValue('string', text)
      return value === null ? { ok: false, problem: `${key} needs some text.` } : { ok: true, value }
    }
    case 'float':
    case 'integer': {
      // A number as a person writes it: digits with a point, or the comma some keyboards give for one.
      const number = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)(e[+-]?\d+)?$/i.test(typed) ? Number(typed.replace(',', '.')) : Number.NaN
      const value = normalizeTagFieldValue(type, number)
      if (value !== null) return { ok: true, value }
      return { ok: false, problem: type === 'float' ? `${key} needs a number, such as 2.5.` : `${key} needs a whole number, such as 3.` }
    }
    case 'date':
      return isDateText(typed) ? { ok: true, value: typed } : { ok: false, problem: `${key} needs a day, such as 2024-05-01.` }
    case 'boolean':
      if (typed === 'true' || typed.toLowerCase() === 'yes') return { ok: true, value: true }
      if (typed === 'false' || typed.toLowerCase() === 'no') return { ok: true, value: false }
      return { ok: false, problem: `${key} is yes or no.` }
  }
}

/** A field's value as its input shows it: the number, the day, `true` or `false`, or the text. */
export function ownFieldText(field: TagField): string {
  return String(field.value)
}

/** One row of the Fields section. */
export interface OwnFieldRow {
  key: string
  field: TagField
  /** `headset`: the scan's own value, as the Quest exported it. `you`: a person's value, set in an editor. */
  source: 'headset' | 'you'
  /** A field only a person added: it can be removed. */
  removable: boolean
  /** A field the scan holds that a person changed: their value can be taken back, and the scan's shows again. */
  revertable: boolean
}

const sameField = (a: TagField, b: TagField): boolean => a.type === b.type && a.value === b.value

/** The rows of an object that shows `fields`, its scan's own being `base`, in the order the object holds them. */
export function ownFieldRows(fields: Readonly<TagFields> | undefined, base: Readonly<TagFields> | undefined): OwnFieldRow[] {
  return Object.entries(fields ?? {}).map(([key, field]) => {
    const baseKey = ownFieldKeyOf(base, key)
    const scans = baseKey !== undefined ? base![baseKey]! : undefined
    const own = !scans || baseKey !== key || !sameField(scans, field)
    return { key, field, source: own ? 'you' : 'headset', removable: !scans, revertable: !!scans && own }
  })
}

/** The patch that sets the field `key` of `type` to `value`. */
export function ownFieldPatch(key: string, type: TagFieldType, value: TagField['value']): { fields: TagFieldsPatch } {
  return { fields: { [key]: { type, value } } }
}

/** The patch that takes a person's value of `key` back: the scan's own value shows again, or the field goes. */
export function ownFieldTakeBack(key: string): { fields: TagFieldsPatch } {
  return { fields: { [key]: null } }
}
