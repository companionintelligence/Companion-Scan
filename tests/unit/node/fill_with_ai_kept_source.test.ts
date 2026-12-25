/**
 * Fill with AI's Keep them keeps the values as the vision model's: the patch marks them 'vision' (EditPatch.factSources,
 * descriptionSource). The editor and every reader of the patch log fold them so. A person's later edit of a field
 * makes it theirs again. While the values wait to be kept or dropped, their rows say "AI".
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/fill_with_ai_kept_source.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type * as THREE from 'three'
import { applyFactsPatch } from '../../../src/shared/object-facts.ts'
import { objectKey, resolveEdits } from '../../../src/shared/thing_tags.ts'
import { DETAILS_FIELDS, detailsSave, fieldRevertable, revertPatch, type DetailsCurrent, type DetailsInputId } from '../../../src/viewer/object-details.ts'
import { applyObjectFields, applyResolvedTag, keptVisionValues, objectFieldsBody, PendingObjectFields, type ObjectFieldsPatch } from '../../../src/viewer/object-edits.ts'
import { planObjectRevert } from '../../../src/world/object-revert.ts'
import type { EditPatch } from '../../../src/world/types.ts'

const SCAN = { scanId: 'scan-a', filename: 'scan-a.glb' }
const LAMP = 'scan-a:lamp-1:lod'
let counter = 0
const patch = (over: Partial<EditPatch>): EditPatch => ({
  patchId: `patch-${++counter}`, worldId: 'world-a', scanId: SCAN.scanId, targetId: LAMP, scope: 'object',
  createdAt: '2026-12-25T10:00:00.000Z', ...over,
})
const lampTag = (editPatches: EditPatch[]) =>
  resolveEdits({ things: [], thingObservations: [], editPatches }, [SCAN]).objects.get(objectKey(SCAN.scanId, LAMP))?.tag ?? {}
const objectWith = (userData: Record<string, unknown>): THREE.Object3D => ({ userData }) as unknown as THREE.Object3D

const EMPTY: DetailsCurrent = { facts: {}, sources: {} }
const values = (over: Partial<Record<DetailsInputId, string>>) =>
  Object.fromEntries(DETAILS_FIELDS.flatMap((field) => field.inputs).map((input) => [input, over[input] ?? ''])) as Record<DetailsInputId, string>

test('Keep them saves the values as the vision model\'s; a typed save is the person\'s, as before', () => {
  const kept = detailsSave(new Set<DetailsInputId>(['category', 'colors', 'description']), values({ category: 'lamp', colors: 'black, white', description: 'A desk lamp' }), 'metric', EMPTY, 'vision')
  assert.deepEqual(kept.facts, { category: 'lamp', colors: ['black', 'white'] })
  assert.deepEqual(kept.factSources, { category: 'vision', colors: 'vision' })
  assert.equal(kept.description, 'A desk lamp')
  assert.equal(kept.descriptionSource, 'vision')
  const typed = detailsSave(new Set<DetailsInputId>(['category']), values({ category: 'lamp' }), 'metric', EMPTY)
  assert.deepEqual(typed.facts, { category: 'lamp' })
  assert.equal(typed.factSources, undefined)
  assert.equal(typed.descriptionSource, undefined)
})

test('the shared rule sets a kept value with the source it names and every other value as the person\'s', () => {
  const applied = applyFactsPatch({ facts: { brand: 'Anglepoise' }, sources: { brand: 'vision' } }, { colors: ['black'], massG: 900 }, { colors: 'vision' })
  assert.deepEqual(applied.sources, { brand: 'vision', colors: 'vision', massG: 'user' })
})

test('the patch log folds a kept value as the vision model\'s until a person sets that field again', () => {
  const keep = patch({ facts: { category: 'lamp', colors: ['black'] }, factSources: { category: 'vision', colors: 'vision' }, description: 'A desk lamp', descriptionSource: 'vision' })
  assert.deepEqual(lampTag([keep]).factSources, { category: 'vision', colors: 'vision' })
  assert.equal(lampTag([keep]).descriptionSource, 'vision')

  const typed = patch({ facts: { category: 'desk lamp' }, description: 'My desk lamp' })
  const after = lampTag([keep, typed])
  assert.deepEqual(after.facts, { category: 'desk lamp', colors: ['black'] })
  assert.deepEqual(after.factSources, { colors: 'vision' }, 'the category is the person\'s now')
  assert.equal(after.descriptionSource, undefined, 'and so is the description')

  const cleared = lampTag([keep, patch({ facts: { colors: null } })])
  assert.deepEqual(cleared.factSources, { category: 'vision' }, 'a clear takes the source with the value')
})

test('the editor shows a kept value as the vision model\'s live and after a reload; a typed one is the person\'s', () => {
  const kept: ObjectFieldsPatch = { facts: { category: 'lamp', colors: ['black'] }, factSources: { category: 'vision', colors: 'vision' }, description: 'A desk lamp', descriptionSource: 'vision' }
  const live = objectWith({ label: 'lamp', description: 'lamp', descriptionSource: 'vision' })
  applyObjectFields(live, kept)
  assert.deepEqual(live.userData['factSources'], { category: 'vision', colors: 'vision' })
  assert.equal(live.userData['descriptionSource'], 'vision')
  assert.equal(live.userData['reviewedByUser'], false, 'no field is a person\'s')

  const replayed = objectWith({ label: 'lamp', description: 'lamp', descriptionSource: 'vision' })
  applyResolvedTag(replayed, lampTag([patch({ ...kept })]))
  assert.deepEqual(replayed.userData['factSources'], { category: 'vision', colors: 'vision' })
  assert.equal(replayed.userData['description'], 'A desk lamp')
  assert.equal(replayed.userData['descriptionSource'], 'vision')

  applyObjectFields(live, { facts: { category: 'desk lamp' } })
  assert.deepEqual(live.userData['factSources'], { category: 'user', colors: 'vision' })
  assert.equal(live.userData['reviewedByUser'], true)
})

test('a kept value can be taken back with Revert or by emptying it, as a person\'s can; the scan\'s own AI value cannot', () => {
  const lamp = objectWith({ label: 'lamp', facts: { brand: 'Anglepoise' }, factSources: { brand: 'vision' } })
  assert.deepEqual([...keptVisionValues(lamp)], [], 'nothing kept on a node no patch touched')
  applyObjectFields(lamp, { facts: { colors: ['black'] }, factSources: { colors: 'vision' }, description: 'A desk lamp', descriptionSource: 'vision' })
  const kept = keptVisionValues(lamp)
  assert.deepEqual([...kept].sort(), ['colors', 'description'], 'the scan\'s own brand is not one')
  const field = (id: string) => DETAILS_FIELDS.find((one) => one.id === id)!
  const sources = { brand: 'vision', colors: 'vision' } as const
  assert.equal(fieldRevertable(field('colors'), sources, 'vision', kept), true)
  assert.equal(fieldRevertable(field('description'), sources, 'vision', kept), true)
  assert.equal(fieldRevertable(field('brand'), sources, 'vision', kept), false)
  assert.deepEqual(revertPatch(field('colors'), sources, 'vision', kept), { facts: { colors: null } })
  assert.deepEqual(revertPatch(field('description'), sources, 'vision', kept), { description: null })
  const current: DetailsCurrent = { facts: { brand: 'Anglepoise', colors: ['black'] }, sources, description: 'A desk lamp', descriptionSource: 'vision', kept }
  const emptied = detailsSave(new Set<DetailsInputId>(['colors', 'brand', 'description']), values({}), 'metric', current)
  assert.deepEqual(emptied.facts, { colors: null })
  assert.equal(emptied.description, null)
  assert.deepEqual(emptied.kept, ['Brand'], 'the scan\'s value stays')
})

test('a value typed while Keep them is being saved is sent as the person\'s, not as the vision model\'s', () => {
  const pending = new PendingObjectFields()
  const key = `fields:${LAMP}`
  pending.stage(key, { facts: { category: 'lamp', colors: ['black'] }, factSources: { category: 'vision', colors: 'vision' }, description: 'A desk lamp', descriptionSource: 'vision' })
  const sent = objectFieldsBody(pending.get(key)!)
  assert.deepEqual(sent.factSources, { category: 'vision', colors: 'vision' })
  assert.equal(sent.descriptionSource, 'vision')
  // Typed while the post is out: the category, the description again and a brand.
  pending.stage(key, { facts: { category: 'desk lamp', brand: 'Anglepoise' }, description: 'Mine' })
  pending.settle(key, sent)
  const next = objectFieldsBody(pending.get(key)!)
  assert.deepEqual(next.facts, { category: 'desk lamp', brand: 'Anglepoise' })
  assert.equal(next.factSources, undefined)
  assert.equal(next.description, 'Mine')
  assert.equal(next.descriptionSource, undefined)
})

test('undoing a person\'s edit over a kept value puts the vision model\'s value back as the model\'s', () => {
  const keep = patch({ facts: { category: 'lamp' }, factSources: { category: 'vision' }, description: 'A desk lamp', descriptionSource: 'vision' })
  const typed = patch({ facts: { category: 'desk lamp' }, description: 'Mine' })
  const plan = planObjectRevert({ worldId: 'world-a', editPatches: [keep, typed], things: [], thingObservations: [], scans: [SCAN] }, { patchId: typed.patchId })
  assert.ok(plan.ok)
  const undo = patch({ ...plan.patch })
  const tag = lampTag([keep, typed, undo])
  assert.deepEqual(tag.facts, { category: 'lamp' })
  assert.deepEqual(tag.factSources, { category: 'vision' })
  assert.equal(tag.description, 'A desk lamp')
  assert.equal(tag.descriptionSource, 'vision')
})

// ─── The panel itself, on stand-ins ─────────────────────────────────────────

type Listener = (event: Record<string, unknown>) => void

class Box {
  value = ''
  hidden = false
  disabled = false
  textContent = ''
  innerHTML = ''
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly classes = new Set<string>()
  readonly listeners = new Map<string, Listener[]>()
  row: Box | null = null
  readonly classList = {
    add: (name: string) => { this.classes.add(name) },
    remove: (name: string) => { this.classes.delete(name) },
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, on: boolean) => { if (on) this.classes.add(name); else this.classes.delete(name) },
  }
  readonly id: string
  private readonly find: ((selector: string) => Box[]) | undefined
  constructor(id: string, find?: (selector: string) => Box[]) {
    this.id = id
    this.find = find
  }
  addEventListener(type: string, listener: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]) }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value) }
  removeAttribute(name: string): void { this.attributes.delete(name) }
  closest(): Box | null { return this.row }
  contains(): boolean { return false }
  querySelector(selector: string): Box | null { return this.find?.(selector)[0] ?? null }
  querySelectorAll(selector: string): Box[] { return this.find?.(selector) ?? [] }
  appendChild(): void {}
  replaceChildren(): void {}
  fire(type: string, event: Record<string, unknown> = {}): void { for (const listener of this.listeners.get(type) ?? []) listener({ target: this, ...event }) }
}

function standIns(): (id: string) => Box {
  const byId = new Map<string, Box>()
  const parts = new Map<string, Box>()
  const part = (selector: string): Box => {
    const known = parts.get(selector)
    if (known) return known
    const made = new Box(selector)
    parts.set(selector, made)
    return made
  }
  const inFields = (selector: string): Box[] => {
    if (selector === '.is-proposed') return [...byId.values()].filter((box) => box.classes.has('is-proposed'))
    return /^\[data-(badge|revert|field)="[^"]+"\]$/.test(selector) ? [part(selector)] : []
  }
  const element = (id: string): Box => {
    const known = byId.get(id)
    if (known) return known
    const made = new Box(id, id === 'details-fields' ? inFields : undefined)
    const input = id.startsWith('details-input-') ? id.slice('details-input-'.length) : ''
    const field = DETAILS_FIELDS.find((one) => (one.inputs as readonly string[]).includes(input))
    if (field) {
      made.dataset['input'] = input
      made.row = part(`[data-field="${field.id}"]`)
      made.row.setAttribute('data-field', field.id)
    }
    byId.set(id, made)
    return made
  }
  const globals = globalThis as Record<string, unknown>
  globals['document'] = { getElementById: element, createElement: () => new Box(''), activeElement: null }
  globals['Option'] = class {
    readonly label: string
    readonly value: string
    constructor(label: string, value: string) {
      this.label = label
      this.value = value
    }
  }
  return element
}

const badgeOf = (el: (id: string) => Box, field: string): string => {
  const fields = el('details-fields')
  const badge = fields.querySelector(`[data-badge="${field}"]`)!
  return badge.hidden ? '' : badge.textContent
}

test('More details marks the rows Fill with AI filled "AI" while they wait; Keep them sends them as the model\'s', async () => {
  const el = standIns()
  const { mountDetailsPanel } = await import('../../../src/viewer/object-details-panel.ts')
  const sent: ObjectFieldsPatch[] = []
  const panel = mountDetailsPanel({
    selected: () => null,
    save: async (obj, fields) => {
      applyObjectFields(obj, fields)
      sent.push(fields)
      return true
    },
    picture: async () => ({ dataUrl: 'data:image/jpeg;base64,AAAA' }) as never,
    describe: async () => ({ ok: true, result: { facts: { category: 'lamp', colors: ['black', 'white'] }, description: 'A desk lamp' } }),
  })
  const lamp = objectWith({ label: 'lamp' })
  panel.sync(lamp)
  assert.equal(badgeOf(el, 'category'), '', 'nothing yet')

  el('details-fill-ai').fire('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(el('details-status').textContent, /^Filled 3 fields from the vision model/)
  assert.equal(badgeOf(el, 'category'), 'AI', 'waiting: the vision model\'s')
  assert.equal(badgeOf(el, 'colors'), 'AI')
  assert.equal(badgeOf(el, 'description'), 'AI')

  // The person types over the category before keeping the rest: that row is theirs.
  const category = el('details-input-category')
  category.value = 'desk lamp'
  el('details-fields').fire('input', { target: category })
  el('details-fields').fire('focusout', { target: category, relatedTarget: null })
  assert.deepEqual(sent.at(-1), { facts: { category: 'desk lamp' } })

  el('details-keep').fire('click')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(sent.at(-1), {
    facts: { colors: ['black', 'white'] },
    factSources: { colors: 'vision' },
    description: 'A desk lamp',
    descriptionSource: 'vision',
  })
  assert.equal(badgeOf(el, 'colors'), 'AI', 'kept: still the vision model\'s')
  assert.equal(badgeOf(el, 'description'), 'AI')
  assert.equal(badgeOf(el, 'category'), 'you')
  assert.equal(el('details-fields').querySelector('[data-revert="colors"]')!.hidden, false, 'a kept value has its Revert')
  panel.sync(null)
})
