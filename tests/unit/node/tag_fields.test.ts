/**
 * A person's own typed fields on a tag (TAM-6, src/shared/tag-fields.ts): read from what the Quest exports, edited
 * through a patch, folded, and shown on one line. The rules are the Quest's (TagFields.cs in the Unity perception
 * package), so a scan with fields reads here as it does there.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/tag_fields.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyTagFieldsPatch,
  cleanTagFieldsPatch,
  isDateText,
  isMemoryKey,
  MAX_TAG_FIELD_KEY_CHARS,
  MAX_TAG_FIELD_TEXT_CHARS,
  MAX_TAG_FIELDS,
  normalizeTagFieldValue,
  readTagFields,
  tagFieldsLine,
  type TagFields,
} from '../../../src/shared/tag-fields.ts'

/** Fields as the Quest's sidecar writes them for a sofa. */
const QUEST_FIELDS = {
  serial: { type: 'string', value: 'SN-12 345' },
  seats: { type: 'integer', value: 3 },
  'weight kg': { type: 'float', value: 41.5 },
  bought: { type: 'date', value: '2024-05-01' },
  insured: { type: 'boolean', value: true },
}

test('the five types a Quest field can be are read as they are written', () => {
  assert.deepEqual(readTagFields(QUEST_FIELDS), QUEST_FIELDS)
})

test('reading leaves out an entry that breaks a rule and keeps the others, as the Quest\'s FromJson does', () => {
  const fields = readTagFields({
    ...QUEST_FIELDS,
    // A fact's name or one of Memory's own is set as what it is, never as a person's own field.
    brand: { type: 'string', value: 'Acme' },
    Description: { type: 'string', value: 'grey' },
    // The same key again, in another case.
    SERIAL: { type: 'string', value: 'other' },
    empty: { type: 'string', value: '   ' },
    when: { type: 'date', value: '2024-02-30' },
    half: { type: 'integer', value: 1.5 },
    huge: { type: 'integer', value: 1e16 },
    nan: { type: 'float', value: Number.NaN },
    flag: { type: 'boolean', value: 'yes' },
    odd: { type: 'colour', value: 'red' },
    bare: 'red',
  })
  assert.deepEqual(Object.keys(fields ?? {}), Object.keys(QUEST_FIELDS))
  assert.equal(readTagFields({}), undefined)
  assert.equal(readTagFields(null), undefined)
  assert.equal(readTagFields([QUEST_FIELDS]), undefined)
})

test('a key set from JSON never reaches an object\'s prototype', () => {
  const fields = readTagFields(JSON.parse('{"__proto__": {"type": "string", "value": "x"}, "constructor": {"type": "string", "value": "y"}, "ok": {"type": "string", "value": "z"}}'))
  assert.deepEqual(fields, { ok: { type: 'string', value: 'z' } })
  assert.equal(Object.getPrototypeOf(fields), Object.prototype)
  const applied = applyTagFieldsPatch(undefined, JSON.parse('{"__proto__": {"type": "string", "value": "x"}}'))
  assert.equal(applied, undefined)
})

test('reading keeps at most MAX_TAG_FIELDS fields, and squeezes keys and text to their limits', () => {
  const many: Record<string, unknown> = {}
  for (let i = 0; i < MAX_TAG_FIELDS + 5; i++) many[`field ${i}`] = { type: 'integer', value: i }
  assert.equal(Object.keys(readTagFields(many) ?? {}).length, MAX_TAG_FIELDS)
  const long = readTagFields({ [`  ${'k'.repeat(60)}  `]: { type: 'string', value: `  ${'v'.repeat(300)} ` } })
  const [key, field] = Object.entries(long ?? {})[0]!
  assert.equal(key.length, MAX_TAG_FIELD_KEY_CHARS)
  assert.equal(String(field.value).length, MAX_TAG_FIELD_TEXT_CHARS)
})

test('a value is held as its type holds it', () => {
  assert.equal(normalizeTagFieldValue('string', '  two   words '), 'two words')
  assert.equal(normalizeTagFieldValue('float', 2.5), 2.5)
  assert.equal(normalizeTagFieldValue('float', Infinity), null)
  assert.equal(normalizeTagFieldValue('integer', -4), -4)
  assert.equal(normalizeTagFieldValue('integer', '4'), null)
  assert.equal(normalizeTagFieldValue('date', '2024-12-31'), '2024-12-31')
  assert.equal(normalizeTagFieldValue('boolean', false), false)
  assert.equal(isDateText('2023-02-29'), false)
  assert.equal(isDateText('2024-02-29'), true)
  assert.equal(isDateText('2024-2-29'), false)
  assert.equal(isMemoryKey('MassG'), true)
  assert.equal(isMemoryKey('serial'), false)
})

test('an edit is refused with the reason a person is told, where reading would have passed the entry over', () => {
  const problem = (value: unknown): string | undefined => {
    const checked = cleanTagFieldsPatch(value)
    return checked.ok ? undefined : checked.problem
  }
  assert.match(problem({ brand: { type: 'string', value: 'Acme' } }) ?? '', /one of the tag's own fields/)
  assert.match(problem({ when: { type: 'date', value: '2024-02-30' } }) ?? '', /does not hold a date/)
  assert.match(problem({ odd: { type: 'colour', value: 'red' } }) ?? '', /needs a type/)
  assert.match(problem({ '  ': { type: 'string', value: 'x' } }) ?? '', /needs a name/)
  assert.match(problem({ ['k'.repeat(41)]: { type: 'string', value: 'x' } }) ?? '', /at most 40 characters/)
  assert.match(problem({ note: { type: 'string', value: 'v'.repeat(201) } }) ?? '', /at most 200 characters/)
  assert.match(problem({ serial: null, SERIAL: null }) ?? '', /named twice/)
  assert.match(problem(JSON.parse('{"__proto__": null}')) ?? '', /cannot be a field's name/)
  assert.match(problem([]) ?? '', /must be an object/)
  const many: Record<string, unknown> = {}
  for (let i = 0; i <= MAX_TAG_FIELDS; i++) many[`f${i}`] = null
  assert.match(problem(many) ?? '', /at most 24 fields/)
})

test('a clean edit keeps each field and each removal, and an empty one is no edit', () => {
  assert.deepEqual(cleanTagFieldsPatch({ ' serial ': { type: 'string', value: ' SN-9 ' }, seats: null }), {
    ok: true,
    patch: { serial: { type: 'string', value: 'SN-9' }, seats: null },
  })
  assert.deepEqual(cleanTagFieldsPatch({}), { ok: true })
  assert.deepEqual(cleanTagFieldsPatch(undefined), { ok: true })
})

test('an edit sets a key over another spelling of it, removes one with null, and leaves the rest in their order', () => {
  const base = readTagFields(QUEST_FIELDS) as TagFields
  const next = applyTagFieldsPatch(base, { Serial: { type: 'string', value: 'SN-2' }, seats: null, colour: { type: 'string', value: 'grey' } })
  assert.deepEqual(next, {
    'weight kg': { type: 'float', value: 41.5 },
    bought: { type: 'date', value: '2024-05-01' },
    insured: { type: 'boolean', value: true },
    Serial: { type: 'string', value: 'SN-2' },
    colour: { type: 'string', value: 'grey' },
  })
  // The base is not changed: the editor keeps it to put the scan's own values back.
  assert.deepEqual(base, QUEST_FIELDS)
  assert.equal(applyTagFieldsPatch({ a: { type: 'boolean', value: true } }, { A: null }), undefined)
})

test('a field a hand-edited world file broke is passed over when the log is folded', () => {
  const next = applyTagFieldsPatch(undefined, { seats: 3, when: { type: 'date', value: 'soon' }, ok: { type: 'integer', value: 2 } } as never)
  assert.deepEqual(next, { ok: { type: 'integer', value: 2 } })
})

test('the fields show on one line, in the order they were added, a boolean as yes or no', () => {
  assert.equal(tagFieldsLine(readTagFields(QUEST_FIELDS)), 'serial: SN-12 345 · seats: 3 · weight kg: 41.5 · bought: 2024-05-01 · insured: yes')
  assert.equal(tagFieldsLine(undefined), '')
})
