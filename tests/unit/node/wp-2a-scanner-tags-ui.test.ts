/**
 * WP-2A scanner tags, the scanner UI: the edit form's facts, the facts line on cards and rows, the panel's Delete,
 * and Add a thing (wave 29's A13, src/ui/add-tag.ts).
 *
 *  - the form shows the stored facts in the units chosen beside them, and a save sends only what a person changed
 *    (an emptied field clears), validated as the server validates it; a unit change converts what is shown;
 *  - the panel's card shows the facts line and where a tag came from, and its form's Delete removes the detection;
 *  - Add a thing arms the next tap on the camera view, reads it through the host, asks What is it?, and places it.
 *
 * panel.ts uses constructor parameter properties, which Node's strip-only loader cannot run, so a load hook compiles it
 * with the TypeScript compiler, as wp-ar-run-views.test.ts does; the stand-in document is a smaller copy of that file's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-2a-scanner-tags-ui.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import type { ObjectFacts } from '../../../src/world/types.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      const missing = (error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND'
      if (missing && /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context)
      throw error
    }
  },
  load(url, context, nextLoad) {
    if (/\/src\/ui\/panel\.ts$/.test(url)) {
      const source = readFileSync(fileURLToPath(url), 'utf8')
      const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
      return { format: 'module', source: ts.transpileModule(source, { fileName: url, compilerOptions }).outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

// ── A small stand-in for the document ──────────────────────────────────────────────────────────────

type Listener = (event: unknown) => void
const registry = new Map<string, El>()

/** A style object whose `cssText` is read into its properties, as a browser's is (`display:none` sets `display`). */
function styleObject(): Record<string, string> {
  const style: Record<string, string> = {}
  Object.defineProperty(style, 'cssText', {
    enumerable: false,
    set(text: string) {
      for (const part of text.split(';')) {
        const at = part.indexOf(':')
        if (at < 0) continue
        const name = part.slice(0, at).trim().replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        if (name) style[name] = part.slice(at + 1).trim()
      }
    },
    get() { return '' },
  })
  Object.defineProperty(style, 'setProperty', { enumerable: false, value: (name: string, value: string) => { style[name] = value } })
  return style
}

class El {
  readonly tag: string
  className = ''
  textContent = ''
  title = ''
  value = ''
  disabled = false
  hidden = false
  dataset: Record<string, string> = {}
  style: Record<string, string> = styleObject()
  children: El[] = []
  parent: El | null = null
  attrs: Record<string, string> = {}
  listeners = new Map<string, Listener[]>()
  private _id = ''
  private _html = ''
  readonly classList = {
    add: (...names: string[]) => { this.className = [...new Set([...this.names(), ...names])].join(' ') },
    remove: (...names: string[]) => { this.className = this.names().filter((n) => !names.includes(n)).join(' ') },
    contains: (name: string) => this.names().includes(name),
    toggle: (name: string, on?: boolean) => {
      if (on ?? !this.names().includes(name)) this.classList.add(name)
      else this.classList.remove(name)
    },
  }
  constructor(tag: string) { this.tag = tag }
  private names(): string[] { return this.className.split(' ').filter(Boolean) }
  get id(): string { return this._id }
  set id(value: string) {
    this._id = value
    if (value) registry.set(value, this)
  }
  get innerHTML(): string { return this._html }
  set innerHTML(markup: string) {
    this._html = markup
    this.children = []
    for (const [, tag, attributes, text] of markup.matchAll(/<(\w+)([^>]*)>([^<]*)/g)) {
      const child = new El(tag!)
      child.parent = this
      child.className = /class="([^"]*)"/.exec(attributes!)?.[1] ?? ''
      const value = /\svalue="([^"]*)"/.exec(attributes!)?.[1]
      if (value !== undefined) child.attrs['value'] = value
      child.textContent = text!.replace(/\s+/g, ' ').trim()
      this.children.push(child)
    }
  }
  append(...nodes: El[]): void { for (const n of nodes) { n.parent = this; this.children.push(n) } }
  replaceChildren(...nodes: El[]): void { for (const n of this.children) n.parent = null; this.children = []; this.append(...nodes) }
  appendChild(n: El): El { this.append(n); return n }
  insertBefore(n: El): void { this.append(n) }
  after(n: El): void { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, n); n.parent = this.parent } }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this)
    this.parent = null
  }
  replaceWith(n: El): void {
    if (!this.parent) return
    const at = this.parent.children.indexOf(this)
    this.parent.children.splice(at, 1, n)
    n.parent = this.parent
    this.parent = null
  }
  contains(n: El | null): boolean { return !!n && (n === this || this.children.some((c) => c.contains(n))) }
  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  removeEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)) }
  setAttribute(name: string, value: string): void { this.attrs[name] = value }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null }
  removeAttribute(name: string): void { delete this.attrs[name] }
  focus(): void {}
  getBoundingClientRect(): { left: number, top: number, width: number, height: number } { return { left: 0, top: 0, width: 400, height: 800 } }
  get scrollHeight(): number { return 0 }
  get clientHeight(): number { return 0 }
  private matches(selector: string): boolean {
    if (selector.startsWith('.')) return this.names().includes(selector.slice(1))
    if (selector.startsWith('#')) return this._id === selector.slice(1)
    return this.tag === selector
  }
  find(predicate: (n: El) => boolean): El[] {
    return this.children.flatMap((c) => [...(predicate(c) ? [c] : []), ...c.find(predicate)])
  }
  querySelector<T = El>(selector: string): T | null { return (this.find((n) => n.matches(selector))[0] ?? null) as unknown as T | null }
  querySelectorAll<T = El>(selector: string): T[] { return this.find((n) => n.matches(selector)) as unknown as T[] }
  fire(type: string, event: unknown = {}): void { for (const fn of this.listeners.get(type) ?? []) fn({ stopPropagation() {}, ...(event as object) }) }
  click(): void { this.fire('click') }
  get allText(): string { return [this.textContent, ...this.children.map((c) => c.allText)].filter(Boolean).join(' | ') }
}

let confirmAnswer = true
function install(ids: string[]): El {
  registry.clear()
  for (const id of ids) new El('div').id = id
  const body = new El('body')
  const g = globalThis as unknown as Record<string, unknown>
  g['document'] = {
    getElementById: (id: string) => registry.get(id) ?? null,
    createElement: (tag: string) => new El(tag),
    addEventListener() {},
    body,
    activeElement: null,
  }
  g['window'] = { innerWidth: 400, innerHeight: 800, addEventListener() {} }
  g['HTMLElement'] = El
  g['HTMLInputElement'] = class {}
  g['HTMLTextAreaElement'] = class {}
  g['confirm'] = () => confirmAnswer
  return body
}

install([])
const { buildDetectionEditForm, factsPatchFromText, factsText } = await import('../../../src/ui/detection-edit-form.ts')
const { DELETE_TAG_CONFIRM, detectionDistanceText, detectionPositionText, detectionFactsLine, detectionSourceNote } = await import('../../../src/ui/detection-facts.ts')
const { MAX_TAG_RANGE_M, canvasPoint, mountAddTag, tagRefusalText } = await import('../../../src/ui/add-tag.ts')
const { WALK_COPY } = await import('../../../src/ui/fp/walk-copy.ts')
const { DetectionStore } = await import('../../../src/scene/store.ts')
const { SidePanel } = await import('../../../src/ui/panel.ts')

const SOFA_FACTS: ObjectFacts = { name: 'grey sofa', colors: ['grey', 'black'], materials: ['fabric'], lengthMm: 2000, widthMm: 905, heightMm: 800, massG: 40000, condition: 'good' }

// ── The facts fields ───────────────────────────────────────────────────────────────────────────────

test('the facts open in the chosen units, metric by default', () => {
  assert.deepEqual(factsText(SOFA_FACTS, { length: 'cm', mass: 'kg' }), {
    name: 'grey sofa', colors: 'grey, black', materials: 'fabric', length: '200', width: '90.5', height: '80', lengthUnit: 'cm',
    mass: '40', massUnit: 'kg', condition: 'good',
  })
  const imperial = factsText(SOFA_FACTS, { length: 'in', mass: 'lb' })
  assert.equal(imperial.length, '78.74')
  assert.equal(imperial.mass, '88.18')
  assert.deepEqual(factsText(undefined, { length: 'cm', mass: 'kg' }), {
    name: '', colors: '', materials: '', length: '', width: '', height: '', lengthUnit: 'cm', mass: '', massUnit: 'kg', condition: '',
  })
})

test('a save sends only the facts a person changed; what is shown as stored is left alone', () => {
  const shown = factsText(SOFA_FACTS, { length: 'in', mass: 'lb' })
  assert.deepEqual(factsPatchFromText(shown, SOFA_FACTS), {}, 'nothing typed, nothing sent, even in other units')
  assert.deepEqual(factsPatchFromText({ ...shown, mass: '50', height: '' }, SOFA_FACTS), {
    patch: { heightMm: null, massG: 22679.619 },
  })
  const metric = factsText(SOFA_FACTS, { length: 'cm', mass: 'kg' })
  assert.deepEqual(factsPatchFromText({ ...metric, length: '210,5', colors: 'Grey, Black', materials: '', condition: '' }, SOFA_FACTS), {
    patch: { materials: null, condition: null, lengthMm: 2105 },
  }, 'a decimal comma reads; the same words in other case are no change')
  assert.deepEqual(factsPatchFromText({ ...metric, name: '  big   grey sofa ', colors: 'grey; navy' }, SOFA_FACTS), {
    patch: { name: 'big grey sofa', colors: ['grey', 'navy'] },
  })
})

test('a fact that is not a positive number is refused with the reason, and nothing is sent', () => {
  const metric = factsText(SOFA_FACTS, { length: 'cm', mass: 'kg' })
  assert.deepEqual(factsPatchFromText({ ...metric, width: '-4' }, SOFA_FACTS), { problem: 'Width must be a number above 0.' })
  assert.deepEqual(factsPatchFromText({ ...metric, mass: 'heavy' }, SOFA_FACTS), { problem: 'Mass must be a number above 0.' })
  assert.deepEqual(factsPatchFromText({ ...factsText(undefined, { length: 'cm', mass: 'kg' }), length: '0' }, undefined), { problem: 'Length must be a number above 0.' })
})

test('the form shows the stored facts, converts on a unit change, and hands the save its patch', async () => {
  install([])
  const saved: unknown[] = []
  const changes: unknown[] = []
  const form = buildDetectionEditForm({
    initial: { label: 'sofa', description: 'grey' },
    stored: { label: 'sofa', description: 'grey', facts: SOFA_FACTS },
    onSave: (edit) => { saved.push(edit) },
    onCancel: () => {},
    onChange: (values) => changes.push(values),
  })
  const field = (cls: string) => (form.element as unknown as El).querySelector(`.${cls}`) as unknown as El
  field('edit-length-unit').value = 'cm'
  field('edit-length-unit').fire('change')
  assert.equal(field('edit-length').value, '200')
  field('edit-length-unit').value = 'in'
  field('edit-length-unit').fire('change')
  assert.equal(field('edit-length').value, '78.74', 'an untouched field shows the stored length in the new unit')
  assert.equal(changes.length, 1, 'the unit change is a change a draft keeps')
  field('edit-mass').value = '30'
  field('edit-mass').fire('input')
  ;(form.saveBtn as unknown as El).click()
  await Promise.resolve()
  const unit = (field('edit-mass-unit').value || 'kg') as 'kg' | 'lb'
  assert.deepEqual(saved, [{ label: 'sofa', description: 'grey', facts: { massG: unit === 'lb' ? 13607.771 : 30000 } }])
  assert.equal(form.values().facts.lengthUnit, 'in')
})

test('a refused fact keeps the form open with the reason, and nothing is saved', async () => {
  install([])
  const saved: unknown[] = []
  const form = buildDetectionEditForm({
    initial: { label: 'lamp', description: '' },
    stored: { label: 'lamp', description: '' },
    onSave: (edit) => { saved.push(edit) },
    onCancel: () => {},
  })
  const el = form.element as unknown as El
  ;(el.querySelector('.edit-height') as unknown as El).value = '-1'
  ;(form.saveBtn as unknown as El).click()
  await Promise.resolve()
  assert.deepEqual(saved, [])
  assert.equal((el.querySelector('.edit-error') as unknown as El).textContent, 'Height must be a number above 0.')
})

test('Delete is offered only when the caller gives one, and calls it', async () => {
  install([])
  const plain = buildDetectionEditForm({ initial: { label: 'a', description: '' }, stored: { label: 'a', description: '' }, onSave: () => {}, onCancel: () => {} })
  assert.equal(plain.deleteBtn, null)
  let deleted = 0
  const withDelete = buildDetectionEditForm({
    initial: { label: 'a', description: '' }, stored: { label: 'a', description: '' }, onSave: () => {}, onCancel: () => {}, onDelete: () => { deleted++ },
  })
  assert.ok(withDelete.deleteBtn)
  ;(withDelete.deleteBtn as unknown as El).click()
  await Promise.resolve()
  assert.equal(deleted, 1)
})

// ── The facts line ─────────────────────────────────────────────────────────────────────────────────

test('the facts line is the name and the summary; a tag and a room object say where they came from', () => {
  assert.equal(detectionFactsLine({ facts: SOFA_FACTS }), 'grey sofa · 2 × 0.91 × 0.8 m · 40 kg · grey, black · fabric')
  assert.equal(detectionFactsLine({ facts: { lengthMm: 450 } }), '45 cm')
  assert.equal(detectionFactsLine({}), '')
  assert.equal(detectionSourceNote({ origin: 'user' }), 'tagged')
  assert.equal(detectionSourceNote({ origin: 'scene' }), 'room')
  assert.equal(detectionSourceNote({ origin: 'vision' }), null)
  assert.equal(detectionSourceNote({}), null)
})

// ── The panel ──────────────────────────────────────────────────────────────────────────────────────

function found(label: string, extra: Partial<WorldDetection> = {}): WorldDetection {
  return {
    label, confidence: 0.9, description: `a ${label}`, bbox: [0.1, 0.1, 0.4, 0.4], detectionId: `d-${label}`, observations: [],
    lastSeenAt: 1, worldPos: { x: 0, y: 0, z: -2 }, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1, ...extra,
  }
}

function mountPanel(store: InstanceType<typeof DetectionStore>): void {
  install(['side-panel', 'panel-content', 'panel-footer', 'panel-toggle'])
  const panel = new SidePanel(store, () => 'exported', undefined, undefined, undefined, 'server', undefined, undefined, null)
  panel.mount()
}

const cardOf = (key: string) => registry.get('panel-content')!.find((n) => n.dataset['key'] === key)[0]

test('a card shows its facts line, and a tag placed by hand says so where the confidence would be', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(new Map([
    ['sofa:k', found('sofa', { facts: SOFA_FACTS })],
    ['user:1', found('lamp', { origin: 'user', labelSource: 'user', confidence: 1 })],
  ]), new Map())
  mountPanel(store)
  const sofa = cardOf('sofa:k')
  assert.ok(sofa)
  assert.equal(sofa.find((n) => n.classList.contains('detection-facts'))[0]?.textContent, 'grey sofa · 2 × 0.91 × 0.8 m · 40 kg · grey, black · fabric')
  const lamp = cardOf('user:1')
  assert.ok(lamp)
  assert.match(lamp.allText, /tagged/)
  assert.doesNotMatch(lamp.allText, /100%/)
  assert.equal(lamp.find((n) => n.classList.contains('detection-facts')).length, 0, 'no facts, no empty line')
})

test('the card\'s Delete asks, then removes the detection from the store and the list', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(new Map([['lamp:k', found('lamp')], ['mug:k', found('mug')]]), new Map())
  mountPanel(store)
  const deleteOf = (key: string) => cardOf(key)!.find((n) => n.className.includes('edit-delete'))[0]!
  const asked: string[] = []
  ;(globalThis as unknown as { confirm: (q: string) => boolean }).confirm = (q) => { asked.push(q); return false }
  deleteOf('lamp:k').click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(store.getDetection('lamp:k'), 'kept when the person says no')
  ;(globalThis as unknown as { confirm: (q: string) => boolean }).confirm = (q) => { asked.push(q); return true }
  deleteOf('lamp:k').click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(store.getDetection('lamp:k'), undefined)
  assert.equal(cardOf('lamp:k'), undefined, 'the list follows the store')
  assert.ok(cardOf('mug:k'))
  assert.deepEqual(asked, [DELETE_TAG_CONFIRM, DELETE_TAG_CONFIRM])
})

test('what a person is typing, facts and units included, survives a capture that rebuilds the list', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(new Map([['sofa:k', found('sofa', { facts: { lengthMm: 2000 } })]]), new Map())
  mountPanel(store)
  let card = cardOf('sofa:k')!
  card.find((n) => n.attrs['aria-label'] === 'Edit sofa')[0]!.click()
  const field = (c: El, cls: string) => c.find((n) => n.className.includes(cls))[0]!
  field(card, 'edit-length-unit').value = 'in'
  field(card, 'edit-length-unit').fire('change')
  field(card, 'edit-colors').value = 'teal'
  field(card, 'edit-colors').fire('input')
  ;(card.querySelector('input') as unknown as El).value = 'couch'
  ;(card.querySelector('input') as unknown as El).fire('input')
  // A capture lands: the store changes and the panel rebuilds every card.
  await store.upsert(new Map([['lamp:k', found('lamp')]]), new Map())
  card = cardOf('sofa:k')!
  assert.equal(card.dataset['editing'], 'true', 'the form is still open')
  assert.equal((card.querySelector('input') as unknown as El).value, 'couch')
  assert.equal(field(card, 'edit-colors').value, 'teal')
  assert.equal(field(card, 'edit-length-unit').value, 'in')
  assert.equal(field(card, 'edit-length').value, '78.74')
  field(card, 'edit-save').click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const saved = store.getDetection('sofa:k')
  assert.equal(saved?.label, 'couch')
  assert.deepEqual(saved?.facts, { lengthMm: 2000, colors: ['teal'] }, 'the unit change alone changed no fact')
})

test('the card\'s Save writes the facts a person typed, as theirs', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(new Map([['sofa:k', found('sofa', { facts: { lengthMm: 2000 }, factSources: { lengthMm: 'measured' } })]]), new Map())
  mountPanel(store)
  const card = cardOf('sofa:k')!
  ;(card.find((n) => n.className.includes('edit-colors'))[0]!).value = 'green'
  card.find((n) => n.className.includes('edit-save'))[0]!.click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const det = store.getDetection('sofa:k')
  assert.deepEqual(det?.facts, { lengthMm: 2000, colors: ['green'] })
  assert.deepEqual(det?.factSources, { lengthMm: 'measured', colors: 'user' })
})

// ── Add a thing ────────────────────────────────────────────────────────────────────────────────────

test('a tap that finds no spot, or one out of reach, says the design\'s miss line; a phone that moved says to hold still', () => {
  assert.equal(tagRefusalText({ reason: 'no-hit' }), WALK_COPY.miss)
  assert.equal(tagRefusalText({ reason: 'too-few-hits' }), WALK_COPY.miss)
  assert.equal(tagRefusalText({ reason: 'too-far', rangeM: 6.4 }), WALK_COPY.miss)
  assert.match(tagRefusalText({ reason: 'tracking' }), /Tracking is recovering/)
  assert.match(tagRefusalText({ reason: 'unsteady' }), /Hold the phone still/)
  assert.equal(MAX_TAG_RANGE_M, 5)
  assert.deepEqual(canvasPoint(100, 200, { left: 0, top: 0, width: 400, height: 800 }), { x: 0.25, y: 0.25 })
  assert.equal(canvasPoint(500, 200, { left: 0, top: 0, width: 400, height: 800 }), null)
  assert.equal(canvasPoint(1, 1, { left: 0, top: 0, width: 0, height: 800 }), null)
})

function tagRig(overrides: Partial<Parameters<typeof mountAddTag>[0]> = {}) {
  install(['camerafeed'])
  const said: string[] = []
  const failed: string[] = []
  const modes: boolean[] = []
  const placed: Array<{ position: unknown; label: string }> = []
  const reads: Array<[number, number]> = []
  /** What is it?'s answers, in turn; 'chair' once they run out. */
  const names: Array<string | null> = []
  let asked = 0
  const canvas = registry.get('camerafeed')!
  const tag = mountAddTag({
    canvas: canvas as unknown as HTMLElement,
    blocked: () => null,
    readTap: async (x, y) => { reads.push([x, y]); return { position: { x: 1, y: 0.5, z: -2 } } },
    ask: async () => {
      asked += 1
      return names.length > 0 ? names.shift()! : 'chair'
    },
    place: async (position, label) => { placed.push({ position, label }); return null },
    say: (text) => said.push(text),
    fail: (text) => failed.push(text),
    onArmedChange: (on) => modes.push(on),
    ...overrides,
  })
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  const tap = async (x: number, y: number) => {
    canvas.fire('pointerdown', { pointerType: 'mouse', clientX: x, clientY: y })
    await settle()
    await settle()
  }
  return { tag, canvas, said, failed, modes, placed, reads, names, asked: () => asked, tap, settle }
}

test('Add a thing arms the next tap: the plate says what to do, the tap is read, What is it? names it and it is placed', async () => {
  const rig = tagRig()
  await rig.tap(100, 100)
  assert.equal(rig.reads.length, 0, 'an unarmed tap is not a thing')
  assert.equal(rig.tag.arm(), true)
  assert.equal(rig.tag.armed, true)
  assert.deepEqual(rig.modes, [true], 'the page is told, so the camera shows the mode')
  assert.deepEqual(rig.said, [WALK_COPY.plate])
  await rig.tap(200, 400)
  assert.deepEqual(rig.reads, [[0.5, 0.5]])
  assert.equal(rig.asked(), 1)
  assert.deepEqual(rig.placed, [{ position: { x: 1, y: 0.5, z: -2 }, label: 'chair' }])
  assert.equal(rig.tag.armed, false, 'one tap, one thing')
  assert.deepEqual(rig.modes, [true, false])
  assert.deepEqual(rig.failed, [])
})

test('What is it? closed without a name goes back to the plate, still armed, and the next tap names one', async () => {
  const rig = tagRig()
  rig.names.push(null, 'Espresso machine')
  rig.tag.arm()
  await rig.tap(10, 10)
  assert.equal(rig.placed.length, 0)
  assert.equal(rig.tag.armed, true)
  assert.equal(rig.said.at(-1), WALK_COPY.plate)
  await rig.tap(10, 10)
  assert.deepEqual(rig.placed.map((p) => p.label), ['Espresso machine'])
})

test('a tap that finds no spot says why on the plate and stays armed for another try', async () => {
  let refusals = 1
  const rig = tagRig({
    readTap: async () => (refusals-- > 0 ? { refusal: WALK_COPY.miss } : { position: { x: 0, y: 0, z: -1 } }),
  })
  rig.tag.arm()
  await rig.tap(10, 10)
  assert.equal(rig.said.at(-1), WALK_COPY.miss)
  assert.equal(rig.tag.armed, true)
  assert.equal(rig.asked(), 0, 'no name is asked for a tap with no spot')
  await rig.tap(10, 10)
  assert.equal(rig.asked(), 1, 'the second tap found a spot')
})

test('Cancel while What is it? is open places nothing, and the next thing still works', async () => {
  let answer: (name: string | null) => void = () => {}
  let first = true
  const rig = tagRig({
    ask: () => {
      if (!first) return Promise.resolve('lamp')
      first = false
      return new Promise((resolve) => { answer = resolve })
    },
  })
  rig.tag.arm()
  await rig.tap(10, 10)
  rig.tag.disarm()
  answer('sofa')
  await rig.settle()
  assert.equal(rig.placed.length, 0)
  assert.equal(rig.tag.armed, false)
  rig.tag.arm()
  await rig.tap(20, 20)
  assert.deepEqual(rig.placed.map((p) => p.label), ['lamp'], 'the first tap is not still waiting on a closed sheet')
})

test('Add a thing says why when a thing cannot be added now, and does not arm', () => {
  const rig = tagRig({ blocked: () => 'Start the scan first, then add a tag.' })
  assert.equal(rig.tag.arm(), false)
  assert.equal(rig.tag.armed, false)
  assert.deepEqual(rig.failed, ['Start the scan first, then add a tag.'])
  assert.deepEqual(rig.said, [])
  assert.deepEqual(rig.modes, [])
})

test('a thing the store refuses is said as a toast, and the mode has ended', async () => {
  const rig = tagRig({ place: async () => 'The thing was not added. Try again.' })
  rig.tag.arm()
  await rig.tap(10, 10)
  assert.deepEqual(rig.failed, ['The thing was not added. Try again.'])
  assert.equal(rig.tag.armed, false)
})

test('a touch tap is read once, not twice', async () => {
  const rig = tagRig()
  rig.tag.arm()
  rig.canvas.fire('touchstart', { targetTouches: [{ clientX: 40, clientY: 80 }] })
  rig.canvas.fire('pointerdown', { pointerType: 'touch', clientX: 40, clientY: 80 })
  await rig.settle()
  assert.deepEqual(rig.reads, [[0.1, 0.1]])
})

test('an unmeasured ray never claims the two-metre placeholder as a distance or coordinates', () => {
  const worldPos = { x: 0, y: 0, z: -2 }
  assert.equal(detectionPositionText({ placement: 'fallback', worldPos }), 'Depth unknown')
  assert.equal(detectionDistanceText({ placement: 'fallback' }, 2), '')
  assert.equal(detectionDistanceText({ placement: 'fallback' }, 0.8), '')
  assert.equal(detectionPositionText({ placement: 'depth', worldPos }), '(0.00, 0.00, -2.00)')
  assert.equal(detectionDistanceText({ placement: 'hit-test' }, 2), '2.0 m')
  assert.equal(detectionDistanceText({ placement: 'point-cloud' }, 0.8), '80 cm')
})
