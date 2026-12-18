/**
 * The Edit tab's Fields section (G24): a person's own typed fields on an object (TAM-6), edited with the headset's rules
 * and saved as the object's other fields are. The rules are src/viewer/object-fields.ts; the staging is
 * PendingObjectFields (src/viewer/object-edits.ts); the merge is src/shared/tag-fields.ts's, the one the replay, the export
 * and the Memory push lay a saved patch with. A refused field (TAM-7) is in edit_conflict.test.ts, with the editor's
 * other conflicts. The panel (src/viewer/object-fields-panel.ts) is run below with a stand-in for the few DOM calls it
 * makes, and its wiring into viewer.ts and viewer.html is checked against source.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/object_fields.test.ts
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type * as THREE from 'three'
import { OBJECT_FACT_KEYS } from '../../../src/shared/object-facts.ts'
import { scanObjectEdits, type ObjectEdit } from '../../../src/shared/scan-object-edits.ts'
import {
  applyTagFieldsPatch,
  cleanTagFieldsPatch,
  isMemoryKey,
  MAX_TAG_FIELD_KEY_CHARS,
  mergeTagFieldsPatches,
  QUEST_ONLY_FACT_KEYS,
  readTagFields,
  type TagFields,
  type TagFieldsPatch,
} from '../../../src/shared/tag-fields.ts'
import { applyObjectFields, applyResolvedTag, objectFieldsBody, PendingObjectFields, type ObjectFieldsPatch } from '../../../src/viewer/object-edits.ts'
import { ownFieldName, ownFieldPatch, ownFieldRows, ownFieldTakeBack, ownFieldValue } from '../../../src/viewer/object-fields.ts'
import type { EditPatch } from '../../../src/world/types.ts'

const SCAN = { scanId: 'scan-a', filename: 'scan-a.glb' }
const OBJECT_ID = '3f2b8c1e-9d4a-4e6b-8c2f-1a5d7e9b0c34'
const TARGET = `${SCAN.scanId}:${OBJECT_ID}:lod`
const KEY = `fields:${TARGET}`

/** An object as the editor holds it: only its userData is read. */
const objectWith = (userData: Record<string, unknown>): THREE.Object3D => ({ userData }) as unknown as THREE.Object3D

// ─── Names, values and rows: the headset's rules ─────────────────────────────────────────────────────────────────────

test('a new field is named as the headset names one: the object\'s name and Memory\'s fields are refused, and a name it has opens that field', () => {
  const fields: TagFields = { Serial: { type: 'string', value: '12-345' } }
  assert.deepEqual(ownFieldName('  Bought   on ', fields), { kind: 'new', key: 'Bought on' })
  assert.deepEqual(ownFieldName('SERIAL', fields), { kind: 'existing', key: 'Serial' }, 'case ignored, kept as the object spells it')
  assert.deepEqual(ownFieldName('   ', fields), { kind: 'refused', problem: 'A field needs a name.' })
  assert.deepEqual(ownFieldName('Kind', fields), { kind: 'refused', problem: '"Kind" is the object\'s name: change it with Rename.', goTo: 'rename' })
  assert.deepEqual(ownFieldName('colour', fields), { kind: 'refused', problem: 'Colours is one of Memory\'s fields: set it in Details.', goTo: 'details' })
  assert.deepEqual(ownFieldName('Weight', fields), { kind: 'refused', problem: 'Mass is one of Memory\'s fields: set it in Details.', goTo: 'details' })
  assert.deepEqual(ownFieldName('Note', fields), { kind: 'refused', problem: 'Notes are one of Memory\'s fields: write them in Notes.', goTo: 'notes' })
  assert.deepEqual(ownFieldName('price', fields), { kind: 'refused', problem: 'Price paid is one of Memory\'s fields: give your field another name.' })
  assert.deepEqual(ownFieldName('composition', fields), { kind: 'refused', problem: '"composition" is kept for Memory: give your field another name.' })
  assert.deepEqual(ownFieldName('__proto__', fields), { kind: 'refused', problem: '"__proto__" cannot be a field\'s name.' })
  assert.deepEqual(ownFieldName('x'.repeat(MAX_TAG_FIELD_KEY_CHARS + 5), undefined), { kind: 'new', key: 'x'.repeat(MAX_TAG_FIELD_KEY_CHARS) }, 'cut as the headset cuts it')

  const full = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`f${i}`, { type: 'integer', value: i }])) as TagFields
  assert.deepEqual(ownFieldName('one more', full), { kind: 'refused', problem: 'An object holds at most 24 fields of its own.' })
  assert.deepEqual(ownFieldName('F3', full), { kind: 'existing', key: 'f3' }, 'a full object still opens a field it has')
})

test('every name Memory keeps, the Quest\'s own facts included, is refused here and by the server, so a field never shadows one', () => {
  for (const key of [...OBJECT_FACT_KEYS, ...QUEST_ONLY_FACT_KEYS, 'description', 'type', 'label']) {
    assert.equal(isMemoryKey(key), true, key)
    assert.equal(ownFieldName(key, undefined).kind, 'refused', key)
    assert.equal(ownFieldName(key.toUpperCase(), undefined).kind, 'refused', key)
    assert.equal(cleanTagFieldsPatch({ [key]: { type: 'string', value: 'x' } }).ok, false, key)
  }
  // Read from a scan, a field under one of them is left out, as the Quest's FromJson leaves it out.
  assert.deepEqual(readTagFields({ purchasePrice: { type: 'float', value: 12 }, shelf: { type: 'integer', value: 3 } }), { shelf: { type: 'integer', value: 3 } })
})

test('a value is read as its type holds it, and every value the editor takes the server takes', () => {
  assert.deepEqual(ownFieldValue('Serial', 'string', '  12   345 '), { ok: true, value: '12 345' })
  assert.deepEqual(ownFieldValue('Serial', 'string', '   '), { ok: false, problem: 'Serial needs some text.' })
  assert.deepEqual(ownFieldValue('Serial', 'string', 'x'.repeat(201)), { ok: false, problem: 'Serial is at most 200 characters.' })
  assert.deepEqual(ownFieldValue('Width', 'float', '2,5'), { ok: true, value: 2.5 }, 'the comma some keyboards give for a point')
  assert.deepEqual(ownFieldValue('Width', 'float', ' -1e3 '), { ok: true, value: -1000 })
  assert.deepEqual(ownFieldValue('Width', 'float', '2.5 cm'), { ok: false, problem: 'Width needs a number, such as 2.5.' })
  assert.deepEqual(ownFieldValue('Width', 'float', ''), { ok: false, problem: 'Width needs a number, such as 2.5.' })
  assert.deepEqual(ownFieldValue('Shelf', 'integer', '3'), { ok: true, value: 3 })
  assert.deepEqual(ownFieldValue('Shelf', 'integer', '3.5'), { ok: false, problem: 'Shelf needs a whole number, such as 3.' })
  assert.deepEqual(ownFieldValue('Shelf', 'integer', '1e15'), { ok: false, problem: 'Shelf needs a whole number, such as 3.' })
  assert.deepEqual(ownFieldValue('Bought', 'date', '2024-02-29'), { ok: true, value: '2024-02-29' })
  assert.deepEqual(ownFieldValue('Bought', 'date', '2023-02-29'), { ok: false, problem: 'Bought needs a day, such as 2024-05-01.' })
  assert.deepEqual(ownFieldValue('Boxed', 'boolean', 'Yes'), { ok: true, value: true })
  assert.deepEqual(ownFieldValue('Boxed', 'boolean', 'false'), { ok: true, value: false })
  assert.deepEqual(ownFieldValue('Boxed', 'boolean', 'maybe'), { ok: false, problem: 'Boxed is yes or no.' })

  for (const [type, text] of [['string', 'twelve'], ['float', '2.5'], ['integer', '-3'], ['date', '2024-05-01'], ['boolean', 'no']] as const) {
    const read = ownFieldValue('Thing', type, text)
    if (!read.ok) throw new Error(read.problem)
    const { fields } = ownFieldPatch('Thing', type, read.value)
    assert.deepEqual(cleanTagFieldsPatch(fields), { ok: true, patch: fields }, `the server takes a ${type} the editor took`)
  }
  assert.deepEqual(ownFieldPatch('Serial', 'string', '12-345'), { fields: { Serial: { type: 'string', value: '12-345' } } })
  assert.deepEqual(ownFieldTakeBack('Serial'), { fields: { Serial: null } })
  assert.deepEqual(cleanTagFieldsPatch(ownFieldTakeBack('Serial').fields), { ok: true, patch: { Serial: null } })
})

test('each row says whose value it holds: the headset\'s, or a person\'s, which is taken back or removed', () => {
  const base: TagFields = { serial: { type: 'string', value: '12-345' }, boxed: { type: 'boolean', value: true }, shelf: { type: 'integer', value: 2 } }
  const shown: TagFields = {
    serial: { type: 'string', value: '12-345' },
    Boxed: { type: 'boolean', value: true },
    shelf: { type: 'integer', value: 3 },
    colourway: { type: 'string', value: 'teal' },
  }
  assert.deepEqual(ownFieldRows(shown, base).map(({ key, source, removable, revertable }) => [key, source, removable, revertable]), [
    ['serial', 'headset', false, false],
    ['Boxed', 'you', false, true],
    ['shelf', 'you', false, true],
    ['colourway', 'you', true, false],
  ])
  assert.deepEqual(ownFieldRows(undefined, base), [])
})

// ─── Saving: key by key, as the replay, the export and the Memory push lay a patch ───────────────────────────────────

test('staged field edits merge key by key: another spelling replaces a key, a take-back is kept, and a save forgets only what it sent', () => {
  const pending = new PendingObjectFields()
  pending.stage(KEY, { label: 'Lamp' })
  pending.stage(KEY, ownFieldPatch('Serial', 'string', '12-345'))
  pending.stage(KEY, ownFieldPatch('shelf', 'integer', 3))
  pending.stage(KEY, ownFieldPatch('SERIAL', 'string', '99'))
  pending.stage(KEY, ownFieldTakeBack('Shelf'))
  const staged = { label: 'Lamp', fields: { SERIAL: { type: 'string', value: '99' }, Shelf: null } }
  assert.deepEqual(pending.get(KEY), staged)
  const body = objectFieldsBody(pending.get(KEY)!)
  assert.deepEqual(body, staged)
  assert.deepEqual(cleanTagFieldsPatch(body.fields), { ok: true, patch: body.fields }, 'the server takes the merged patch: no key twice')

  // Changed again while the save was out: the new spelling's value stays for the next save, with the field added since.
  pending.stage(KEY, ownFieldPatch('Bought', 'date', '2024-05-01'))
  pending.stage(KEY, ownFieldPatch('serial', 'string', '100'))
  assert.deepEqual(body.fields, staged.fields, 'what was sent is a copy')
  pending.settle(KEY, body)
  assert.deepEqual(pending.get(KEY), { fields: { Bought: { type: 'date', value: '2024-05-01' }, serial: { type: 'string', value: '100' } } })

  // Refused for someone else's change of it (TAM-7): dropped by the name changedFields gives it, in lower case.
  assert.deepEqual(pending.drop(KEY, ['fields.serial']), { fields: { Bought: { type: 'date', value: '2024-05-01' } } })
  assert.equal(pending.drop(KEY, ['fields.bought']), undefined)
  assert.equal(pending.size, 0)
})

test('two edits merged are the two laid in turn: the law the staging relies on', () => {
  const fold: TagFields = { Serial: { type: 'string', value: '12-345' }, shelf: { type: 'integer', value: 2 } }
  const earlier: TagFieldsPatch = { Bought: { type: 'date', value: '2024-05-01' }, shelf: { type: 'integer', value: 5 } }
  const later: TagFieldsPatch = { SHELF: null, bought: null, serial: { type: 'string', value: '9' } }
  assert.deepEqual(applyTagFieldsPatch(fold, mergeTagFieldsPatches(earlier, later)), applyTagFieldsPatch(applyTagFieldsPatch(fold, earlier), later))
  assert.deepEqual(mergeTagFieldsPatches(earlier, later), { SHELF: null, bought: null, serial: { type: 'string', value: '9' } })
  assert.deepEqual(mergeTagFieldsPatches(undefined, { ['__proto__']: null }), {}, 'a key that would set the prototype is passed over')
})

/** The object's edit after `patches` are stored, as the Memory push and the world export read the log (scanObjectEdits). */
function folded(patches: ReadonlyArray<ObjectFieldsPatch>): ObjectEdit | undefined {
  const editPatches = patches.map((fields, index) => ({
    patchId: `p-${index + 1}`, worldId: 'w', scope: 'object', scanId: SCAN.scanId, targetId: TARGET, createdAt: '', revision: index + 1, ...fields,
  }) as EditPatch)
  return scanObjectEdits({ editPatches, things: [], thingObservations: [] }, SCAN).byKey.get(OBJECT_ID)
}

/** The fields the Memory push sends for the object (server/memory_push.ts meshObjectWire): the fold over the scan's own. */
function pushedFields(base: TagFields, patches: ReadonlyArray<ObjectFieldsPatch>): TagFields | undefined {
  const edit = folded(patches)
  return edit?.fields ? applyTagFieldsPatch(readTagFields(base), edit.fields) : readTagFields(base)
}

test('G24: the editor shows what the Memory push sends, whether each field is saved on its own or staged into one save', () => {
  // The Quest's own fields on the object, as its scan carries them.
  const base: TagFields = { Serial: { type: 'string', value: '12-345' }, boxed: { type: 'boolean', value: true }, shelf: { type: 'integer', value: 2 } }
  const edits: ObjectFieldsPatch[] = [
    ownFieldPatch('Bought', 'date', '2024-05-01'),
    ownFieldPatch('SERIAL', 'string', '99-000'),
    ownFieldPatch('shelf', 'integer', 5),
    ownFieldTakeBack('Shelf'),
    ownFieldPatch('boxed', 'boolean', false),
    ownFieldTakeBack('bought'),
    ownFieldPatch('Colourway', 'string', 'teal'),
  ]
  const expected: TagFields = {
    SERIAL: { type: 'string', value: '99-000' },
    shelf: { type: 'integer', value: 2 },
    boxed: { type: 'boolean', value: false },
    Colourway: { type: 'string', value: 'teal' },
  }

  // On screen: each change laid on the object as the panel saves it (saveObjectFields → applyObjectFields).
  const node = objectWith({ fields: structuredClone(base) })
  for (const fields of edits) applyObjectFields(node, fields)
  assert.deepEqual(node.userData['fields'], expected, 'the scan\'s shelf shows again once the person\'s is taken back')

  // Saved one by one, a patch each: the push sends what the screen showed.
  assert.deepEqual(pushedFields(base, edits), expected)

  // Staged while a save was out, and sent as one patch: the same.
  const pending = new PendingObjectFields()
  for (const fields of edits) pending.stage(KEY, fields)
  const body = objectFieldsBody(pending.get(KEY)!)
  assert.deepEqual(cleanTagFieldsPatch(body.fields), { ok: true, patch: body.fields }, 'the server takes it')
  assert.deepEqual(pushedFields(base, [body]), expected)

  // Read back from the log (the replay, applyResolvedTag), saved one by one or as one: the same again.
  for (const saved of [edits, [body]]) {
    const replayed = objectWith({ fields: structuredClone(base) })
    applyResolvedTag(replayed, folded(saved))
    assert.deepEqual(replayed.userData['fields'], expected)
  }
})

// ─── The panel, with a stand-in for the DOM calls it makes ───────────────────────────────────────────────────────────

interface StandIn {
  hidden: boolean
  value: string
  innerHTML: string
  textContent: string
  dataset: Record<string, string>
  focused: number
  scrolled: number
  options: Array<{ label: string; value: string }>
  listeners: Map<string, Array<(event: unknown) => void>>
  addEventListener(type: string, listener: (event: unknown) => void): void
  replaceChildren(...children: Array<{ label: string; value: string }>): void
  contains(other: unknown): boolean
  focus(): void
  scrollIntoView(): void
}

function standInDom(): Map<string, StandIn> {
  const byId = new Map<string, StandIn>()
  const element = (id: string): StandIn => {
    const known = byId.get(id)
    if (known) return known
    const made: StandIn = {
      hidden: id === 'edit-fields-section',
      value: '',
      innerHTML: '',
      textContent: '',
      dataset: {},
      focused: 0,
      scrolled: 0,
      options: [],
      listeners: new Map(),
      addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]) },
      replaceChildren(...children) { this.options = children },
      contains: () => false,
      focus() { this.focused += 1 },
      scrollIntoView() { this.scrolled += 1 },
    }
    byId.set(id, made)
    return made
  }
  const globals = globalThis as Record<string, unknown>
  globals['document'] = { getElementById: element, activeElement: null }
  globals['Option'] = class {
    readonly label: string
    readonly value: string
    constructor(label: string, value: string) {
      this.label = label
      this.value = value
    }
  }
  return byId
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Fires `type` on `element` as a person's input would, with `target` as the event's target. */
function fire(element: StandIn, type: string, target: Record<string, unknown>): void {
  for (const listener of element.listeners.get(type) ?? []) listener({ target, key: target['key'] })
}

/** A row's input as the panel wrote it: what its listener reads. */
const rowInput = (index: number, value: string): Record<string, unknown> => ({ dataset: { ownIndex: String(index) }, value, tagName: 'INPUT' })

/** A row's × or ↺ as the panel wrote it. */
function rowButton(index: number, action: 'remove' | 'revert'): Record<string, unknown> {
  const button = { dataset: { ownIndex: String(index), ownAction: action } }
  return { closest: () => button }
}

test('G24: the Fields panel edits each type, names a field as the headset does, and saves one field a change through the viewer', async () => {
  const dom = standInDom()
  const { mountOwnFieldsPanel } = await import('../../../src/viewer/object-fields-panel.ts')
  const sent: ObjectFieldsPatch[] = []
  let answer: () => Promise<boolean> = async () => true
  const panel = mountOwnFieldsPanel({
    // As saveObjectFields does: laid on the object at once, then saved.
    save: (obj, fields) => {
      applyObjectFields(obj, fields)
      sent.push(fields)
      return answer()
    },
  })
  const el = (id: string): StandIn => dom.get(id)!
  assert.deepEqual(el('own-field-type').options.map((option) => option.label), ['Text', 'Number', 'Whole number', 'Date', 'Yes / no'])

  panel.sync(objectWith({ scope: 'scan-root' }))
  assert.equal(el('edit-fields-section').hidden, true, 'a whole scan has no fields of its own')

  const lamp = objectWith({ fields: { Serial: { type: 'string', value: '12-345' } } })
  panel.sync(lamp)
  assert.equal(el('edit-fields-section').hidden, false)
  assert.equal(el('own-fields-empty').hidden, true)
  assert.match(el('own-fields').innerHTML, /for="own-field-input-0">Serial <span class="own-field-type">· Text<\/span>/)
  assert.match(el('own-fields').innerHTML, /data-source="">headset<\/span>/)
  assert.match(el('own-fields').innerHTML, /type="text" maxlength="200" value="12-345"/)

  // A change is saved at once, the one field in the patch.
  fire(el('own-fields'), 'change', rowInput(0, '99-000'))
  assert.equal(el('own-fields-status').textContent, 'Saving…')
  await settled()
  assert.deepEqual(sent.at(-1), { fields: { Serial: { type: 'string', value: '99-000' } } })
  assert.equal(el('own-fields-status').textContent, 'Saved Serial.')
  assert.match(el('own-fields').innerHTML, /data-source="user">you<\/span>/)
  assert.match(el('own-fields').innerHTML, /data-own-action="revert"/)

  // A value its type cannot hold is said, and not sent. It stays as typed, marked, and counts as not saved.
  fire(el('own-fields'), 'change', rowInput(0, '   '))
  assert.deepEqual([el('own-fields-status').textContent, el('own-fields-status').dataset['tone'], sent.length], ['Serial needs some text.', 'error', 1])
  assert.match(el('own-fields').innerHTML, /id="own-field-input-0"[^>]* aria-invalid="true" type="text" maxlength="200" value="   "/)
  assert.equal(panel.unreadable(), 1)

  // ↺ takes the person's value back: the headset's shows again.
  fire(el('own-fields'), 'click', rowButton(0, 'revert'))
  await settled()
  assert.deepEqual(sent.at(-1), { fields: { Serial: null } })
  assert.deepEqual(lamp.userData['fields'], { Serial: { type: 'string', value: '12-345' } })
  assert.equal(el('own-fields-status').textContent, 'Serial: back to the headset\'s value.')
  assert.equal(panel.unreadable(), 0, 'what was typed went with it')
  assert.doesNotMatch(el('own-fields').innerHTML, /aria-invalid/)

  // Memory's fields are set where they are, as the headset's sheet sends them.
  el('own-field-name').value = 'colour'
  fire(el('own-field-add'), 'click', {})
  assert.equal(el('own-fields-status').textContent, 'Colours is one of Memory\'s fields: set it in Details.')
  assert.equal(el('edit-details-section').scrolled, 1)
  el('own-field-name').value = 'kind'
  fire(el('own-field-add'), 'click', {})
  assert.equal(el('thing-rename').focused, 1)
  assert.equal(sent.length, 2, 'nothing refused is sent')

  // A yes/no field starts at yes, as on the headset, and is saved as it is added.
  el('own-field-name').value = 'Boxed'
  el('own-field-type').value = 'boolean'
  fire(el('own-field-name'), 'keydown', { key: 'Enter' })
  await settled()
  assert.deepEqual(sent.at(-1), { fields: { Boxed: { type: 'boolean', value: true } } })
  assert.match(el('own-fields').innerHTML, /<option value="true" selected>Yes<\/option>/)

  // Any other type waits for its first value.
  el('own-field-name').value = 'Shelf'
  el('own-field-type').value = 'integer'
  fire(el('own-field-add'), 'click', {})
  assert.equal(sent.length, 3)
  assert.equal(el('own-fields-status').textContent, 'Give Shelf a value to save it.')
  assert.match(el('own-fields').innerHTML, /for="own-field-input-2">Shelf <span class="own-field-type">· Whole number/)
  assert.match(el('own-fields').innerHTML, /data-source="">new<\/span>/)
  fire(el('own-fields'), 'change', rowInput(2, '3.5'))
  assert.equal(el('own-fields-status').textContent, 'Shelf needs a whole number, such as 3.')
  assert.equal(panel.unreadable(), 1)
  fire(el('own-fields'), 'change', rowInput(2, '3'))
  assert.equal(panel.unreadable(), 0)
  await settled()
  assert.deepEqual(sent.at(-1), { fields: { Shelf: { type: 'integer', value: 3 } } })

  // A name the object has opens that field.
  const focused = el('own-field-input-2').focused
  el('own-field-name').value = 'SHELF'
  fire(el('own-field-add'), 'click', {})
  assert.equal(el('own-fields-status').textContent, 'Shelf is here already: change it in its row.')
  assert.equal(el('own-field-input-2').focused, focused + 1)
  assert.equal(sent.length, 4)

  // × removes a field only a person added.
  fire(el('own-fields'), 'click', rowButton(1, 'remove'))
  await settled()
  assert.deepEqual(sent.at(-1), { fields: { Boxed: null } })
  assert.deepEqual(lamp.userData['fields'], { Serial: { type: 'string', value: '12-345' }, Shelf: { type: 'integer', value: 3 } })

  // A save that did not reach the server is said at the top of the panel, so nothing is claimed here (TAM-7).
  answer = async () => false
  fire(el('own-fields'), 'change', rowInput(1, '4'))
  await settled()
  assert.deepEqual([el('own-fields-status').textContent, el('own-fields-status').dataset['tone']], ['', ''])

  // The answer to a save of the object before says nothing about the one shown now.
  let release!: (saved: boolean) => void
  answer = () => new Promise<boolean>((resolve) => { release = resolve })
  fire(el('own-fields'), 'change', rowInput(1, '5'))
  fire(el('own-fields'), 'change', rowInput(1, 'lots'))
  assert.equal(panel.unreadable(), 1)
  panel.sync(objectWith({}))
  assert.equal(panel.unreadable(), 0, 'what was typed for another object is gone')
  release(true)
  await settled()
  assert.equal(el('own-fields-status').textContent, '')
  assert.equal(el('own-fields-empty').hidden, false)
})

// ─── Wiring, against source ──────────────────────────────────────────────────────────────────────────────────────────

const source = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

function functionBody(text: string, head: string): string {
  const start = text.indexOf(head)
  assert.ok(start >= 0, `${head} is in the source`)
  return text.slice(start, text.indexOf('\n}\n', start))
}

test('G24: the viewer mounts the Fields panel on its save path, and shows it with the selected object', () => {
  const viewer = source('src/viewer/viewer.ts')
  assert.match(viewer, /const fieldsPanel: OwnFieldsPanel = mountOwnFieldsPanel\(\{\n {2}save: \(obj, fields\) => saveObjectFields\(obj, fields\),\n\}\)/)
  assert.match(functionBody(viewer, '\nfunction syncThingForms('), /detailsPanel\.sync\(thing\)\n {2}fieldsPanel\.sync\(thing\)/)
  assert.match(functionBody(viewer, '\nfunction clearSelection('), /syncThingForms\(null\)/)

  const panel = source('src/viewer/object-fields-panel.ts')
  assert.doesNotMatch(panel, /fetch\(/, 'the panel saves only through the viewer\'s queue, with its revision (TAM-7)')

  const html = source('viewer.html')
  assert.match(html, /<div class="ed-part" id="edit-fields-section" data-edit hidden>/)
  for (const id of ['own-fields-empty', 'own-fields', 'own-field-type', 'own-field-add', 'own-fields-status']) assert.match(html, new RegExp(`id="${id}"`))
  assert.match(html, new RegExp(`id="own-field-name" type="text" maxlength="${MAX_TAG_FIELD_KEY_CHARS}"`))
})
