/**
 * More details keeps a value it can't read as typed, marks it (aria-invalid) and doesn't send it. The viewer counts such
 * a row as not saved (unreadableCount in viewer.ts), so leaving asks first. This mounts the real panel on stand-ins.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type * as THREE from 'three'
import { DETAILS_FIELDS } from '../../../src/viewer/object-details.ts'
import type { ObjectFieldsPatch } from '../../../src/viewer/object-edits.ts'

type Listener = (event: Record<string, unknown>) => void

/** An element as the panel uses one: a value, attributes, classes and listeners. */
class Box {
  value = ''
  hidden = false
  disabled = false
  textContent = ''
  innerHTML = ''
  id: string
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

  constructor(id: string) {
    this.id = id
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  closest(): Box | null {
    return this.row
  }

  contains(): boolean {
    return false
  }

  querySelector(): null {
    return null
  }

  querySelectorAll(): Box[] {
    return []
  }

  appendChild(): void {}

  replaceChildren(): void {}
}

function standIns(): (id: string) => Box {
  const byId = new Map<string, Box>()
  const element = (id: string): Box => {
    const known = byId.get(id)
    if (known) return known
    const made = new Box(id)
    const input = id.startsWith('details-input-') ? id.slice('details-input-'.length) : ''
    const field = DETAILS_FIELDS.find((one) => (one.inputs as readonly string[]).includes(input))
    if (field) {
      made.dataset['input'] = input
      made.row = new Box(`row-${field.id}`)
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

const thing = (): THREE.Object3D => ({ userData: { label: 'lamp' } }) as unknown as THREE.Object3D

/** Types `value` into `input` and leaves its row, as a person does. */
function typeAndLeave(el: (id: string) => Box, input: string, value: string): void {
  const target = el(`details-input-${input}`)
  target.value = value
  for (const listener of el('details-fields').listeners.get('input') ?? []) listener({ target })
  for (const listener of el('details-fields').listeners.get('focusout') ?? []) listener({ target, relatedTarget: null })
}

test('More details marks a value it can\'t read and counts it until it is typed again or another thing is shown', async () => {
  const el = standIns()
  const { mountDetailsPanel } = await import('../../../src/viewer/object-details-panel.ts')
  const sent: ObjectFieldsPatch[] = []
  const panel = mountDetailsPanel({
    selected: () => null,
    save: async (_obj, patch) => {
      sent.push(patch)
      return true
    },
    picture: async () => null,
    describe: async () => ({ ok: false, reason: 'none' }) as never,
  })
  assert.equal(panel.unreadable(), 0, 'nothing shown')
  const lamp = thing()
  panel.sync(lamp)

  typeAndLeave(el, 'mass', 'lots')
  assert.equal(el('details-input-mass').getAttribute('aria-invalid'), 'true')
  assert.notEqual(el('details-status').textContent, '', 'says why')
  assert.deepEqual(sent, [], 'not sent')
  assert.equal(panel.unreadable(), 1)

  // Typing again takes the mark off: the row is being typed, and leaving it saves or marks it again.
  for (const listener of el('details-fields').listeners.get('input') ?? []) listener({ target: el('details-input-mass') })
  assert.equal(panel.unreadable(), 0)
  typeAndLeave(el, 'mass', 'lots')
  assert.equal(panel.unreadable(), 1)

  // Another thing shown reads its own values: what was typed for the lamp is gone.
  panel.sync(thing())
  assert.equal(panel.unreadable(), 0)
  typeAndLeave(el, 'mass', 'lots')
  panel.sync(null)
  assert.equal(panel.unreadable(), 0, 'nothing shown, nothing kept')
})
