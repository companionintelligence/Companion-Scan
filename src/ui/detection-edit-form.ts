/**
 * The one form that edits a detection, used by the side panel's list (./panel.ts) and by the history drawer's rows
 * (./history.ts) (F-44): its label and description, the facts a person most often knows (name, colours, materials,
 * length × width × height in cm or in, mass in kg or lb, condition), and a Delete button where the caller offers one.
 *
 * The two used to build their own forms. They were the same markup under different class names, with
 * two copies of the save rule, and the drawer's had no placeholders. The structure is built here and
 * the text goes in as DOM properties, never into the markup: a label is model or person text, and
 * `Samsung 27" monitor` once cut a `value="…"` attribute short (tests/mock-pin-edit.spec.ts).
 *
 * Facts are kept in Companion Memory's canonical units (mm, g; src/shared/object-facts.ts) and shown in the units chosen
 * beside the fields. A save sends only the facts a person changed (factsPatchFromText): a field shown as it was stored
 * is left alone, so a fact the model estimated keeps its 'vision' source until someone actually types over it. An
 * emptied field clears the fact (`null`). A value that is not a positive number is refused on the form, with the line
 * saying why, and nothing is saved.
 *
 * Where the form sits, and what happens around a save (closing it, keeping a draft across a re-render),
 * stays with each caller, which gets the fields back. The form owns its fields, its buttons and the
 * save rule.
 */
import type { ObjectFacts, ObjectFactsPatch } from '../world/types.ts'
import { OBJECT_CONDITIONS, cleanFactsPatch, normalizeWordList } from '../shared/object-facts.ts'
import { MAX_DESCRIPTION_CHARS, MAX_LABEL_CHARS } from '../shared/tag-limits.ts'

/** A detection's editable text. */
export interface DetectionText {
  label: string
  description: string
}

/**
 * What a save writes: each field as typed, trimmed, or the stored text when the field was left
 * empty. A field holding only spaces counts as empty. The old rule (`(typed || stored).trim()`)
 * saved a label of spaces as an empty label.
 */
export function editedText(typed: DetectionText, stored: DetectionText): DetectionText {
  return {
    label: typed.label.trim() || stored.label.trim(),
    description: typed.description.trim() || stored.description.trim(),
  }
}

export type LengthUnit = 'cm' | 'in'
export type MassUnit = 'kg' | 'lb'

/** The fact fields as typed: text, in the units chosen beside them. */
export interface DetectionFactsText {
  name: string
  colors: string
  materials: string
  length: string
  width: string
  height: string
  lengthUnit: LengthUnit
  mass: string
  massUnit: MassUnit
  /** '' or one of OBJECT_CONDITIONS. */
  condition: string
}

/** What a save hands the caller: the text, and the facts patch only when a fact changed. */
export interface DetectionFormEdit extends DetectionText {
  facts?: ObjectFactsPatch
}

/** Everything the form holds, which is what a caller keeps as a draft across a re-render. */
export interface DetectionFormValues extends DetectionText {
  facts: DetectionFactsText
}

const MM_PER: Record<LengthUnit, number> = { cm: 10, in: 25.4 }
const G_PER: Record<MassUnit, number> = { kg: 1000, lb: 453.59237 }
const LENGTH_DIGITS: Record<LengthUnit, number> = { cm: 1, in: 2 }
const MASS_DIGITS: Record<MassUnit, number> = { kg: 3, lb: 2 }

/** The units a form opens in: the last ones chosen on this page, metric until then. */
const preferredUnits: { length: LengthUnit; mass: MassUnit } = { length: 'cm', mass: 'kg' }

function lengthUnitOf(value: unknown): LengthUnit {
  return value === 'in' ? 'in' : 'cm'
}

function massUnitOf(value: unknown): MassUnit {
  return value === 'lb' ? 'lb' : 'kg'
}

/** A number with at most `digits` decimals and no trailing zeros. */
function shown(value: number, digits: number): string {
  const text = value.toFixed(digits)
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

function lengthText(mm: number | undefined, unit: LengthUnit): string {
  return mm === undefined ? '' : shown(mm / MM_PER[unit], LENGTH_DIGITS[unit])
}

function massText(g: number | undefined, unit: MassUnit): string {
  return g === undefined ? '' : shown(g / G_PER[unit], MASS_DIGITS[unit])
}

/** The fact fields as a form shows `facts` (absent ones empty), in the given units or the page's last ones. */
export function factsText(facts: ObjectFacts | undefined, units: { length?: LengthUnit; mass?: MassUnit } = {}): DetectionFactsText {
  const f = facts ?? {}
  const lengthUnit = units.length ?? preferredUnits.length
  const massUnit = units.mass ?? preferredUnits.mass
  return {
    name: f.name ?? '',
    colors: (f.colors ?? []).join(', '),
    materials: (f.materials ?? []).join(', '),
    length: lengthText(f.lengthMm, lengthUnit),
    width: lengthText(f.widthMm, lengthUnit),
    height: lengthText(f.heightMm, lengthUnit),
    lengthUnit,
    mass: massText(f.massG, massUnit),
    massUnit,
    condition: f.condition ?? '',
  }
}

/** A typed number, with a comma read as a decimal point. NaN when it is not one. */
function typedNumber(text: string): number {
  const t = text.trim().replace(',', '.')
  return t === '' ? NaN : Number(t)
}

function sameWords(a: string[] | undefined, b: string[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}

/**
 * The facts a person changed, as an EditPatch-shaped patch, or the problem that stops the save. A field that still
 * shows what is stored (in its unit) is unchanged and left out; an emptied one is `null` (a clear); anything else is
 * the typed value in canonical units. The result is validated as the server validates it (cleanFactsPatch). An empty
 * result is `{}`: nothing changed.
 */
export function factsPatchFromText(typed: DetectionFactsText, stored: ObjectFacts | undefined): { patch?: ObjectFactsPatch; problem?: string } {
  const f = stored ?? {}
  const was = factsText(f, { length: typed.lengthUnit, mass: typed.massUnit })
  const patch: Record<string, unknown> = {}

  const name = typed.name.replace(/\s+/g, ' ').trim()
  if (name !== was.name.trim()) patch['name'] = name === '' ? null : name

  for (const key of ['colors', 'materials'] as const) {
    if (typed[key].trim() === was[key].trim()) continue
    const words = normalizeWordList(typed[key])
    if (!words) {
      if (f[key] !== undefined) patch[key] = null
    } else if (!sameWords(words, f[key])) {
      patch[key] = words
    }
  }

  const axes: Array<['length' | 'width' | 'height', 'lengthMm' | 'widthMm' | 'heightMm', string]> = [
    ['length', 'lengthMm', 'Length'], ['width', 'widthMm', 'Width'], ['height', 'heightMm', 'Height'],
  ]
  for (const [field, key, name] of axes) {
    const text = typed[field].trim()
    if (text === was[field]) continue
    if (text === '') {
      if (f[key] !== undefined) patch[key] = null
      continue
    }
    const n = typedNumber(text)
    if (!Number.isFinite(n) || n <= 0) return { problem: `${name} must be a number above 0.` }
    patch[key] = Math.round(n * MM_PER[typed.lengthUnit] * 1000) / 1000
  }

  const massTyped = typed.mass.trim()
  if (massTyped !== was.mass) {
    if (massTyped === '') {
      if (f.massG !== undefined) patch['massG'] = null
    } else {
      const n = typedNumber(massTyped)
      if (!Number.isFinite(n) || n <= 0) return { problem: 'Mass must be a number above 0.' }
      patch['massG'] = Math.round(n * G_PER[typed.massUnit] * 1000) / 1000
    }
  }

  if (typed.condition !== was.condition) patch['condition'] = typed.condition === '' ? null : typed.condition

  const cleaned = cleanFactsPatch(patch)
  if (cleaned.problem) return { problem: cleaned.problem }
  return cleaned.patch ? { patch: cleaned.patch } : {}
}

export interface DetectionEditFormOptions {
  /** What the fields open with: a draft the caller kept, or the stored text. Facts absent: the stored facts. */
  initial: DetectionText & { facts?: DetectionFactsText }
  /** The stored text and facts, which an empty text field falls back to and the fact fields are compared with. */
  stored: DetectionText & { facts?: ObjectFacts }
  /** Called with what a save writes, after the click. The caller closes the form and writes the store. */
  onSave: (edit: DetectionFormEdit) => void | Promise<void>
  onCancel: () => void
  /** Offered as a Delete button when given. The caller confirms and deletes. */
  onDelete?: () => void | Promise<void>
  /** Called after any field changes, with everything the form holds: what a caller keeps as its draft. */
  onChange?: (values: DetectionFormValues) => void
}

export interface DetectionEditForm {
  element: HTMLElement
  labelInput: HTMLInputElement
  descInput: HTMLTextAreaElement
  saveBtn: HTMLButtonElement
  cancelBtn: HTMLButtonElement
  /** Null when the caller offered no Delete. */
  deleteBtn: HTMLButtonElement | null
  /** Everything the form holds now. */
  values(): DetectionFormValues
}

const CONDITION_WORDS: Record<string, string> = {
  new: 'New', like_new: 'Like new', good: 'Good', fair: 'Fair', poor: 'Poor', broken: 'Broken', 'n/a': 'Not applicable',
}

/** Build the form, hidden or shown as the caller styles `element`. */
export function buildDetectionEditForm(options: DetectionEditFormOptions): DetectionEditForm {
  const element = document.createElement('div')
  const conditionOptions = OBJECT_CONDITIONS.map((c) => `<option value="${c}">${CONDITION_WORDS[c] ?? c}</option>`).join('')
  // The label field stays the first <input> and the description the first <textarea>: callers and tests find them so.
  // Their limits are the ones every client and the server keep (src/shared/tag-limits.ts, TAM-11).
  element.innerHTML = `
    <input type="text" placeholder="Label" maxlength="${MAX_LABEL_CHARS}"
      class="ci-field"
      style="margin-bottom:5px;" />
    <textarea placeholder="Description" rows="2" maxlength="${MAX_DESCRIPTION_CHARS}"
      class="ci-field ci-textarea"></textarea>
    <div class="edit-facts" style="display:flex;flex-direction:column;gap:5px;margin-top:5px;">
      <input type="text" placeholder="Name (what it is)" class="ci-field edit-name" aria-label="Name" />
      <input type="text" placeholder="Colours, comma separated" class="ci-field edit-colors" aria-label="Colours" />
      <input type="text" placeholder="Materials, comma separated" class="ci-field edit-materials" aria-label="Materials" />
      <div style="display:flex;gap:4px;align-items:center;">
        <input type="number" inputmode="decimal" min="0" step="any" placeholder="L" class="ci-field edit-length" aria-label="Length" style="min-width:0;flex:1;" />
        <input type="number" inputmode="decimal" min="0" step="any" placeholder="W" class="ci-field edit-width" aria-label="Width" style="min-width:0;flex:1;" />
        <input type="number" inputmode="decimal" min="0" step="any" placeholder="H" class="ci-field edit-height" aria-label="Height" style="min-width:0;flex:1;" />
        <select class="ci-field edit-length-unit" aria-label="Length unit" style="width:auto;flex:0 0 auto;"><option value="cm">cm</option><option value="in">in</option></select>
      </div>
      <div style="display:flex;gap:4px;align-items:center;">
        <input type="number" inputmode="decimal" min="0" step="any" placeholder="Mass" class="ci-field edit-mass" aria-label="Mass" style="min-width:0;flex:1;" />
        <select class="ci-field edit-mass-unit" aria-label="Mass unit" style="width:auto;flex:0 0 auto;"><option value="kg">kg</option><option value="lb">lb</option></select>
        <select class="ci-field edit-condition" aria-label="Condition" style="min-width:0;flex:1;"><option value="">Condition</option>${conditionOptions}</select>
      </div>
    </div>
    <p class="edit-error" role="alert" style="margin:5px 0 0;font-size:12px;line-height:1.4;color:#ffb7b7;"></p>
    <div style="display:flex;gap:6px;margin-top:5px;">
      <button class="edit-save ci-inline-btn ci-inline-btn--primary" style="flex:1;">Save</button>
      <button class="edit-cancel ci-inline-btn ci-inline-btn--muted" style="flex:1;">Cancel</button>
    </div>
    ${options.onDelete ? '<button class="edit-delete ci-inline-btn ci-inline-btn--danger" style="width:100%;margin-top:6px;">Delete tag</button>' : ''}
  `
  const labelInput = element.querySelector<HTMLInputElement>('input')!
  const descInput = element.querySelector<HTMLTextAreaElement>('textarea')!
  const saveBtn = element.querySelector<HTMLButtonElement>('.edit-save')!
  const cancelBtn = element.querySelector<HTMLButtonElement>('.edit-cancel')!
  const deleteBtn = options.onDelete ? element.querySelector<HTMLButtonElement>('.edit-delete') : null
  const errorLine = element.querySelector<HTMLElement>('.edit-error')
  const field = <T extends HTMLElement>(cls: string) => element.querySelector<T>(`.${cls}`)!
  const nameInput = field<HTMLInputElement>('edit-name')
  const colorsInput = field<HTMLInputElement>('edit-colors')
  const materialsInput = field<HTMLInputElement>('edit-materials')
  const lengthInput = field<HTMLInputElement>('edit-length')
  const widthInput = field<HTMLInputElement>('edit-width')
  const heightInput = field<HTMLInputElement>('edit-height')
  const lengthUnitSelect = field<HTMLSelectElement>('edit-length-unit')
  const massInput = field<HTMLInputElement>('edit-mass')
  const massUnitSelect = field<HTMLSelectElement>('edit-mass-unit')
  const conditionSelect = field<HTMLSelectElement>('edit-condition')

  labelInput.value = options.initial.label
  descInput.value = options.initial.description
  const start = options.initial.facts ?? factsText(options.stored.facts)
  nameInput.value = start.name
  colorsInput.value = start.colors
  materialsInput.value = start.materials
  lengthInput.value = start.length
  widthInput.value = start.width
  heightInput.value = start.height
  lengthUnitSelect.value = start.lengthUnit
  massInput.value = start.mass
  massUnitSelect.value = start.massUnit
  conditionSelect.value = start.condition
  // The unit each field's text is in now, so a change of unit converts what is there.
  let lengthUnit: LengthUnit = start.lengthUnit
  let massUnit: MassUnit = start.massUnit

  const typedFacts = (): DetectionFactsText => ({
    name: nameInput.value,
    colors: colorsInput.value,
    materials: materialsInput.value,
    length: lengthInput.value,
    width: widthInput.value,
    height: heightInput.value,
    lengthUnit,
    mass: massInput.value,
    massUnit,
    condition: conditionSelect.value,
  })
  const typed = (): DetectionText => ({ label: labelInput.value, description: descInput.value })
  const values = (): DetectionFormValues => ({ ...typed(), facts: typedFacts() })
  const changed = () => options.onChange?.(values())
  const showProblem = (problem: string | null) => {
    if (!errorLine) return
    errorLine.textContent = problem ?? ''
  }

  /** A field's text in another unit: what is stored, shown in it, when the field still shows that; else the typed value converted. */
  const convert = (text: string, storedValue: number | undefined, fromText: (v: number | undefined) => string, toText: (v: number | undefined) => string, perFrom: number): string => {
    if (text.trim() === fromText(storedValue)) return toText(storedValue)
    const n = typedNumber(text)
    return Number.isFinite(n) ? toText(n * perFrom) : text
  }
  lengthUnitSelect.addEventListener('change', () => {
    const next = lengthUnitOf(lengthUnitSelect.value)
    if (next === lengthUnit) return
    const sf = options.stored.facts ?? {}
    const from = (v: number | undefined) => lengthText(v, lengthUnit)
    const to = (v: number | undefined) => lengthText(v, next)
    lengthInput.value = convert(lengthInput.value, sf.lengthMm, from, to, MM_PER[lengthUnit])
    widthInput.value = convert(widthInput.value, sf.widthMm, from, to, MM_PER[lengthUnit])
    heightInput.value = convert(heightInput.value, sf.heightMm, from, to, MM_PER[lengthUnit])
    lengthUnit = next
    preferredUnits.length = next
    changed()
  })
  massUnitSelect.addEventListener('change', () => {
    const next = massUnitOf(massUnitSelect.value)
    if (next === massUnit) return
    const sf = options.stored.facts ?? {}
    massInput.value = convert(massInput.value, sf.massG, (v) => massText(v, massUnit), (v) => massText(v, next), G_PER[massUnit])
    massUnit = next
    preferredUnits.mass = next
    changed()
  })
  for (const input of [labelInput, descInput, nameInput, colorsInput, materialsInput, lengthInput, widthInput, heightInput, massInput]) {
    input.addEventListener('input', changed)
  }
  conditionSelect.addEventListener('change', changed)

  // stopPropagation: a click in the form is not a click on the card or row it sits in.
  saveBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    const text = editedText(typed(), options.stored)
    const facts = factsPatchFromText(typedFacts(), options.stored.facts)
    if (facts.problem) {
      showProblem(facts.problem)
      return
    }
    showProblem(null)
    const edit: DetectionFormEdit = facts.patch ? { ...text, facts: facts.patch } : text
    Promise.resolve(options.onSave(edit)).catch((error: unknown) => {
      console.warn('[edit] the edit was not saved:', error)
    })
  })
  cancelBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    showProblem(null)
    options.onCancel()
  })
  if (deleteBtn && options.onDelete) {
    const onDelete = options.onDelete
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      Promise.resolve(onDelete()).catch((error: unknown) => {
        console.warn('[edit] the delete did not go through:', error)
      })
    })
  }
  return { element, labelInput, descInput, saveBtn, cancelBtn, deleteBtn, values }
}
