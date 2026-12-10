/**
 * The Edit tab's Details section: what an object is, in the fields Companion Memory keeps on a physical Thing (name,
 * description, category, brand, model, condition, colours and swatch, materials, composition, size, mass, capacity,
 * value). Each row shows where its value came from (`factSourceLabel`: "you", "measured", "AI") and has a Revert for a
 * person's value. Save posts one patch with only the changed fields; Fill with AI asks the server's vision model about
 * the object's picture and fills the empty and AI-sourced rows for review; Delete hides the object (a `visible: false`
 * patch, brought back from the Hidden objects list).
 *
 * The rules (units, what a Save posts, what Fill may fill) are ./object-details.ts. The viewer owns the scene, the
 * saves and the server calls; it reaches this panel only through the DetailsPanelDeps it is mounted with.
 */
import type * as THREE from 'three'
import { OBJECT_CONDITIONS } from '../shared/object-facts.ts'
import type { FactSource } from '../world/types.ts'
import { escapeHtml } from './html.ts'
import {
  CATEGORY_SUGGESTIONS,
  convertShown,
  DETAILS_FIELDS,
  DETAILS_INPUTS,
  describeFill,
  describeIsEmpty,
  detailsSave,
  detailsValuesFrom,
  fieldBadge,
  fieldRevertable,
  fieldSource,
  inputUnitLabel,
  revertPatch,
  type DescribeOutcome,
  type DetailsCurrent,
  type DetailsFieldDef,
  type DetailsInputId,
  type DetailsUnits,
  type DetailsValues,
} from './object-details.ts'
import { nodeFacts, type ObjectFieldsPatch } from './object-edits.ts'

export interface DetailsPanelDeps {
  /** The object the Edit tab shows, or null. */
  selected: () => THREE.Object3D | null
  /** Lays the change on the object, stages it and saves it. Resolves false when the save did not reach the server. */
  save: (obj: THREE.Object3D, fields: ObjectFieldsPatch) => Promise<boolean>
  /** The picture Fill with AI describes: the object's thumbnail, or a render of it. Null when there is none. */
  picture: (obj: THREE.Object3D) => Promise<Blob | null>
  /** `POST /infer` with `mode=describe` and the label (describeObject, with the page's token). */
  describe: (image: Blob, label: string) => Promise<DescribeOutcome>
  /** Deletes the object: the Hide patch, `visible: false`. */
  remove: (obj: THREE.Object3D) => void
}

export interface DetailsPanel {
  /**
   * Shows `obj`'s details, or hides the section for null or a whole scan. Another object drops what was typed and not
   * saved; the object shown already (a tag chip, a relabel in the Things tab) has its values read again and keeps it.
   */
  sync: (obj: THREE.Object3D | null) => void
}

const UNITS_KEY = 'companion-scan-editor-units'

const CONDITION_LABELS: Record<string, string> = {
  'new': 'New', 'like_new': 'Like new', 'good': 'Good', 'fair': 'Fair', 'poor': 'Poor', 'broken': 'Broken', 'n/a': 'Not applicable',
}

function readUnits(): DetailsUnits {
  try {
    return localStorage.getItem(UNITS_KEY) === 'imperial' ? 'imperial' : 'metric'
  } catch {
    return 'metric'
  }
}

function writeUnits(units: DetailsUnits): void {
  try {
    localStorage.setItem(UNITS_KEY, units)
  } catch {
    // A private window or blocked storage: the choice lasts for this page only.
  }
}

const isScanRoot = (obj: THREE.Object3D): boolean => obj.userData['scope'] === 'scan-root'

function inputMarkup(input: DetailsInputId): string {
  const id = `details-input-${input}`
  const common = `id="${id}" class="ci-input details-input" data-input="${input}" autocomplete="off"`
  switch (input) {
    case 'description':
      return `<textarea ${common} rows="2" maxlength="500" placeholder="What it is, in a sentence"></textarea>`
    case 'condition':
      return `<select ${common.replace('ci-input', 'ci-select')}><option value="">Not known</option>${OBJECT_CONDITIONS.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(CONDITION_LABELS[c] ?? c)}</option>`).join('')}</select>`
    case 'category':
      return `<input ${common} type="text" maxlength="80" list="details-category-options" placeholder="Furniture, Electronics…" />`
    case 'colors':
      return `<input ${common} type="text" placeholder="grey, black" />`
    case 'materials':
      return `<input ${common} type="text" placeholder="fabric, wood" />`
    case 'composition':
      return `<input ${common} type="text" placeholder="80% wood, 20% steel" />`
    case 'colorHex':
      return `<input ${common} type="text" maxlength="7" placeholder="#8a8a8a" /><input id="details-swatch" class="details-swatch" type="color" value="#808080" aria-label="Pick the swatch colour" />`
    case 'length':
    case 'width':
    case 'height':
      return `<input ${common} type="text" inputmode="decimal" placeholder="${input === 'length' ? 'L' : input === 'width' ? 'W' : 'H'}" aria-label="${input === 'length' ? 'Length' : input === 'width' ? 'Width' : 'Height'}" />`
    case 'mass':
    case 'capacity':
    case 'value':
      return `<input ${common} type="text" inputmode="decimal" />`
    case 'currency':
      return `<input ${common} type="text" maxlength="3" placeholder="USD" aria-label="Currency" />`
    default:
      return `<input ${common} type="text" maxlength="${input === 'name' ? 120 : 80}" />`
  }
}

function rowMarkup(field: DetailsFieldDef): string {
  const units = field.inputs.some((input) => input === 'length' || input === 'mass' || input === 'capacity')
    ? `<span class="details-unit" data-unit-for="${field.id}"></span>`
    : ''
  return `
    <div class="details-row" data-field="${field.id}">
      <label class="details-label" for="details-input-${field.inputs[0]}">${escapeHtml(field.label)}</label>
      <span class="fact-badge" data-badge="${field.id}"></span>
      <button class="details-revert" type="button" data-revert="${field.id}" title="Take back your value: the scan's value shows again" aria-label="Revert ${escapeHtml(field.label.toLowerCase())}">↺</button>
      <div class="details-inputs${field.inputs.length > 1 ? ' is-multi' : ''}">${field.inputs.map(inputMarkup).join('')}${units}</div>
    </div>`
}

export function mountDetailsPanel(deps: DetailsPanelDeps): DetailsPanel {
  const section = document.getElementById('edit-details-section')
  const fields = document.getElementById('details-fields')
  const status = document.getElementById('details-status')
  const origin = document.getElementById('details-origin')
  const unitsSelect = document.getElementById('details-units') as HTMLSelectElement | null
  const fillButton = document.getElementById('details-fill-ai') as HTMLButtonElement | null
  const saveButton = document.getElementById('details-save') as HTMLButtonElement | null
  const discardButton = document.getElementById('details-discard') as HTMLButtonElement | null
  const deleteButton = document.getElementById('details-delete') as HTMLButtonElement | null
  if (!section || !fields) return { sync: () => {} }

  fields.innerHTML = DETAILS_FIELDS.map(rowMarkup).join('')
  // The category's suggestions: the one tag menu's groups, in its order (CATEGORY_SUGGESTIONS reads TAG_MENU).
  const categories = document.createElement('datalist')
  categories.id = 'details-category-options'
  categories.replaceChildren(...CATEGORY_SUGGESTIONS.map((c) => new Option(c, c)))
  fields.appendChild(categories)

  let units: DetailsUnits = readUnits()
  if (unitsSelect) unitsSelect.value = units
  let shown: THREE.Object3D | null = null
  let current: DetailsCurrent = { facts: {}, sources: {} }
  /** What the Object section's name box held when this object was shown: a Save takes a label typed there since. */
  let renameShown = ''
  const renameInput = () => document.getElementById('edit-obj-rename') as HTMLInputElement | null
  const dirty = new Set<DetailsInputId>()
  /** True when the last save of the shown object did not reach the server, so a Save with nothing new sends it again. */
  let retry = false
  /** Bumped when another object is shown, so a describe answer for an object that is no longer shown is dropped. */
  let generation = 0

  const inputEl = (input: DetailsInputId) => document.getElementById(`details-input-${input}`) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null
  const setStatus = (text: string, tone: 'ok' | 'error' | '' = '') => {
    if (!status) return
    status.textContent = text
    status.dataset['tone'] = tone
  }

  function readValues(): DetailsValues {
    const values = {} as DetailsValues
    for (const input of DETAILS_INPUTS) values[input] = inputEl(input)?.value ?? ''
    return values
  }

  function writeValues(values: Partial<DetailsValues>): void {
    for (const input of DETAILS_INPUTS) {
      const value = values[input]
      if (value === undefined) continue
      const el = inputEl(input)
      if (el) el.value = value
    }
    syncSwatch()
  }

  function syncSwatch(): void {
    const hex = (inputEl('colorHex')?.value ?? '').trim().toLowerCase()
    const swatch = document.getElementById('details-swatch') as HTMLInputElement | null
    // A colour input always holds a colour: grey stands for "none" rather than the last object's swatch.
    if (swatch) swatch.value = /^#[0-9a-f]{6}$/.test(hex) ? hex : '#808080'
  }

  function renderUnits(): void {
    for (const el of fields!.querySelectorAll<HTMLElement>('[data-unit-for]')) {
      const id = el.dataset['unitFor']
      el.textContent = id === 'dimensions' ? inputUnitLabel('length', units) : id === 'mass' ? inputUnitLabel('mass', units) : inputUnitLabel('capacity', units)
    }
  }

  function renderBadges(): void {
    const hasDescription = !!current.description
    for (const field of DETAILS_FIELDS) {
      const badge = fields!.querySelector<HTMLElement>(`[data-badge="${field.id}"]`)
      const source: FactSource | undefined = fieldSource(field, current.facts, current.sources, current.descriptionSource, hasDescription)
      if (badge) {
        badge.textContent = fieldBadge(field, current.facts, current.sources, current.descriptionSource, hasDescription)
        badge.dataset['source'] = source ?? ''
        badge.hidden = !source
      }
      const revert = fields!.querySelector<HTMLButtonElement>(`[data-revert="${field.id}"]`)
      if (revert) revert.hidden = !fieldRevertable(field, current.sources, current.descriptionSource)
      const row = fields!.querySelector<HTMLElement>(`[data-field="${field.id}"]`)
      row?.classList.toggle('is-dirty', field.inputs.some((input) => dirty.has(input)))
    }
  }

  function originText(obj: THREE.Object3D): string {
    const ud = obj.userData as Record<string, unknown>
    if (ud['origin'] === 'user') return 'Added by hand.'
    if (ud['origin'] === 'scene') return 'From the room setup the headset or phone reported.'
    return ud['labelSource'] === 'user' ? 'Seen by the vision model, relabelled by a person.' : 'Seen by the vision model.'
  }

  /**
   * Reads the object's values into the form. Every input shows its value now, except those in `keep`: inputs a person
   * typed into and has not saved, which stay as typed (and marked changed, or proposed by Fill with AI).
   */
  function show(obj: THREE.Object3D, keep: ReadonlySet<DetailsInputId> = new Set()): void {
    const facts = nodeFacts(obj)
    const ud = obj.userData as Record<string, unknown>
    const description = typeof ud['description'] === 'string' && ud['description'].trim() ? ud['description'] : undefined
    const descriptionSource = ud['descriptionSource']
    current = {
      facts: facts.facts,
      sources: facts.sources,
      ...(description ? { description } : {}),
      ...(descriptionSource === 'user' || descriptionSource === 'vision' || descriptionSource === 'measured'
        ? { descriptionSource }
        : description ? { descriptionSource: 'vision' as const } : {}),
    }
    for (const input of [...dirty]) if (!keep.has(input)) dirty.delete(input)
    for (const el of fields!.querySelectorAll<HTMLElement>('.is-proposed')) {
      if (!keep.has(el.dataset['input'] as DetailsInputId)) el.classList.remove('is-proposed')
    }
    const values: Partial<DetailsValues> = detailsValuesFrom(current.facts, current.description, units)
    for (const input of keep) delete values[input]
    writeValues(values)
    renderUnits()
    renderBadges()
    if (origin) origin.textContent = originText(obj)
    renameShown = renameInput()?.value.trim() ?? ''
  }

  /**
   * The inputs still typed and not saved once a save that posted the inputs `posted`, read as `sent`, is answered: every
   * other changed input, and a posted one typed again while the save was out.
   */
  function stillTyped(posted: ReadonlySet<DetailsInputId>, sent: DetailsValues): Set<DetailsInputId> {
    const now = readValues()
    return new Set([...dirty].filter((input) => !posted.has(input) || now[input] !== sent[input]))
  }

  /** The inputs a person typed into and has not saved: changed, and not a Fill with AI proposal. */
  function typedInputs(): Set<DetailsInputId> {
    return new Set([...dirty].filter((input) => !inputEl(input)?.classList.contains('is-proposed')))
  }

  /**
   * Saves `patch` for `obj`, which the inputs `posted` (read as `sent`) gave. Answered, the rows it posted show the
   * object's values and the others keep what was typed. Not answered, a Save sends it again: with `keepPosted` the posted
   * inputs stay as typed (a Save posts them again), else the rows show the change, which waits to be sent.
   */
  function post(obj: THREE.Object3D, patch: ObjectFieldsPatch, posted: ReadonlySet<DetailsInputId>, sent: DetailsValues, done: string, keepPosted: boolean): void {
    setStatus('Saving…')
    if (saveButton) saveButton.disabled = true
    void deps.save(obj, patch).then((saved) => {
      if (saveButton) saveButton.disabled = false
      if (obj !== shown) return
      retry = !saved
      if (saved || !keepPosted) show(obj, stillTyped(posted, sent))
      setStatus(saved ? done : 'Not saved. Save again to retry.', saved ? 'ok' : 'error')
    })
  }

  function sync(obj: THREE.Object3D | null): void {
    const next = obj && !isScanRoot(obj) ? obj : null
    if (next && next === shown) {
      // The object shown already, its fields changed elsewhere (a tag chip, a relabel in the Things tab): read again,
      // and what was typed and not saved stays, as does a Fill with AI still waiting for its answer.
      show(next, new Set(dirty))
      return
    }
    generation++
    shown = next
    retry = false
    section!.hidden = !shown
    setStatus('')
    if (fillButton) fillButton.disabled = false
    if (shown) show(shown)
  }

  fields.addEventListener('input', (event) => {
    const target = event.target as HTMLElement
    if (target.id === 'details-swatch') {
      const hex = inputEl('colorHex')
      if (hex) hex.value = (target as HTMLInputElement).value
      dirty.add('colorHex')
    } else {
      const input = target.dataset['input'] as DetailsInputId | undefined
      if (input) dirty.add(input)
      if (input === 'colorHex') syncSwatch()
    }
    target.closest('.details-row')?.classList.add('is-dirty')
    target.classList.remove('is-proposed')
  })
  // A select reports its choice as `change`.
  fields.addEventListener('change', (event) => {
    const input = (event.target as HTMLElement).dataset['input'] as DetailsInputId | undefined
    if (input) dirty.add(input)
  })

  fields.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-revert]')
    if (!button || !shown) return
    const field = DETAILS_FIELDS.find((f) => f.id === button.dataset['revert'])
    if (!field) return
    const patch = revertPatch(field, current.sources, current.descriptionSource)
    if (!patch.facts && patch.description === undefined) return
    // Only this row goes back: what was typed in the others and not saved stays. Not answered, the row shows the
    // scan's value already (the change waits to be sent), and a Save sends it again.
    post(shown, patch, new Set(field.inputs), readValues(), `${field.label}: back to the scan's value.`, false)
  })

  unitsSelect?.addEventListener('change', () => {
    const next: DetailsUnits = unitsSelect.value === 'imperial' ? 'imperial' : 'metric'
    if (next === units) return
    // What was typed and not saved stays, the measured inputs converted into the new units.
    const typed = readValues()
    const values = detailsValuesFrom(current.facts, current.description, next)
    for (const input of DETAILS_INPUTS) {
      if (dirty.has(input)) values[input] = convertShown(input, typed[input], units, next)
    }
    units = next
    writeUnits(units)
    writeValues(values)
    renderUnits()
  })

  saveButton?.addEventListener('click', () => {
    if (!shown) return
    const obj = shown
    const typed = readValues()
    const save = detailsSave(dirty, typed, units, current)
    if (save.problems.length > 0) {
      setStatus(save.problems.join(' '), 'error')
      return
    }
    const patch: ObjectFieldsPatch = {}
    if (save.facts) patch.facts = save.facts
    if (save.description !== undefined) patch.description = save.description
    // A label typed in the Object section since this object was shown, and not renamed yet, is part of this save.
    const rename = renameInput()?.value.trim() ?? ''
    const label = typeof obj.userData['label'] === 'string' ? obj.userData['label'] : ''
    if (rename && rename !== renameShown && rename !== label) patch.label = rename
    const kept = save.kept.length > 0 ? ` ${save.kept.join(', ')} kept the scan's value: a value from the scan can be replaced, not removed.` : ''
    if (!patch.facts && patch.description === undefined && patch.label === undefined) {
      // Nothing new, but the last save did not reach the server: what it staged is sent again.
      if (retry) {
        post(obj, {}, new Set(), typed, `Saved.${kept}`, true)
        return
      }
      show(obj)
      setStatus(`Nothing changed.${kept}`)
      return
    }
    // Not answered, the inputs it posted stay as typed, so the next Save posts them again.
    post(obj, patch, new Set(dirty), typed, `Saved.${kept}`, true)
  })

  discardButton?.addEventListener('click', () => {
    if (!shown) return
    show(shown)
    setStatus('Changes not saved were dropped.')
  })

  deleteButton?.addEventListener('click', () => {
    if (shown) deps.remove(shown)
  })

  fillButton?.addEventListener('click', () => {
    if (!shown) return
    const obj = shown
    const asked = generation
    const label = typeof obj.userData['label'] === 'string' ? obj.userData['label'] : ''
    fillButton.disabled = true
    setStatus('Asking the vision model about this object. It can take up to a minute.')
    void (async () => {
      const picture = await deps.picture(obj)
      if (asked !== generation) return
      if (!picture) {
        fillButton.disabled = false
        setStatus('There is no picture of this object to describe.', 'error')
        return
      }
      const outcome = await deps.describe(picture, label)
      if (asked !== generation) return
      fillButton.disabled = false
      if (!outcome.ok) {
        setStatus(outcome.message, 'error')
        return
      }
      if (describeIsEmpty(outcome.result)) {
        setStatus('The vision model gave no details for this object.')
        return
      }
      // What the person typed and has not saved is theirs: the answer does not write over it.
      const fill = describeFill(outcome.result, current, units, typedInputs())
      if (fill.filled.length === 0) {
        setStatus('The vision model\'s answer adds nothing to the fields: they are set or typed by you, measured, or the same.')
        return
      }
      writeValues(fill.values)
      for (const input of fill.filled) {
        dirty.add(input)
        inputEl(input)?.classList.add('is-proposed')
      }
      renderBadges()
      setStatus(`Filled ${fill.filled.length} ${fill.filled.length === 1 ? 'field' : 'fields'} from the vision model. Check them, then Save.`, 'ok')
    })()
  })

  section.hidden = true
  return { sync }
}
