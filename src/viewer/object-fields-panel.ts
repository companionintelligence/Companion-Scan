/**
 * The right panel's Fields section: a person's own fields on the selected object (TAM-6), the ones the Quest adds in its tag
 * sheet, each with an editor for its type: words for Text, a number for Number and Whole number, a day for Date, yes or
 * no for Yes / no. A new field is named and given a type below the rows; a yes/no one starts at yes, as on the headset,
 * and any other is saved with its first value. A field only a person added can be removed (×); a field the scan holds
 * can be changed, and a person's value of it taken back (↺) so the headset's shows again.
 *
 * Every change is saved at once, as the headset's sheet saves it: one patch with the one field, through the viewer's
 * saveObjectFields, which stages it with the object's other unsaved fields (key by key), sends it with the patch
 * revision and handles a refusal like any other field's (TAM-7: someone else's value is drawn, and the line at the top of
 * the right panel says whose). The rules (names, types, values) are ./object-fields.ts; the viewer reaches this panel only
 * through the deps it is mounted with.
 */
import type * as THREE from 'three'
import { readTagFields, type TagField, type TagFields, type TagFieldType } from '../shared/tag-fields.ts'
import { escapeHtml } from './html.ts'
import { baseOf, type ObjectFieldsPatch } from './object-edits.ts'
import {
  OWN_FIELD_TYPES,
  ownFieldKeyOf,
  ownFieldName,
  ownFieldPatch,
  ownFieldRows,
  ownFieldTakeBack,
  ownFieldText,
  ownFieldTypeLabel,
  ownFieldValue,
  type OwnFieldRow,
} from './object-fields.ts'

export interface OwnFieldsPanelDeps {
  /** Lays the change on the object, stages it and saves it. Resolves false when the save did not reach the server. */
  save: (obj: THREE.Object3D, fields: ObjectFieldsPatch) => Promise<boolean>
}

export interface OwnFieldsPanel {
  /** Shows `obj`'s own fields, or hides the section for null or a whole scan. The object shown already is read again. */
  sync: (obj: THREE.Object3D | null) => void
  /** How many rows hold what their type can't hold: kept as typed and marked, but not sent, so not saved. */
  unreadable: () => number
}

/** A row on screen: a field the object has, or one named here that has no value yet. */
interface ShownRow {
  key: string
  type: TagFieldType
  field: TagField | null
  source: OwnFieldRow['source'] | 'new'
  removable: boolean
  revertable: boolean
}

const isScanRoot = (obj: THREE.Object3D): boolean => obj.userData['scope'] === 'scan-root'

function inputMarkup(row: ShownRow, index: number, text: string, invalid: boolean): string {
  const common = `id="own-field-input-${index}" class="ci-input details-input" data-own-index="${index}" autocomplete="off"${invalid ? ' aria-invalid="true"' : ''}`
  const value = escapeHtml(text)
  switch (row.type) {
    case 'boolean':
      return `<select ${common.replace('ci-input', 'ci-select')}><option value="true"${text === 'true' ? ' selected' : ''}>Yes</option><option value="false"${text === 'false' ? ' selected' : ''}>No</option></select>`
    case 'date':
      return `<input ${common} type="date" value="${value}" />`
    case 'float':
      return `<input ${common} type="text" inputmode="decimal" placeholder="2.5" value="${value}" />`
    case 'integer':
      return `<input ${common} type="text" inputmode="numeric" placeholder="3" value="${value}" />`
    default:
      return `<input ${common} type="text" maxlength="200" value="${value}" />`
  }
}

function rowMarkup(row: ShownRow, index: number, text: string, invalid: boolean): string {
  const badge = row.source === 'you' ? 'you' : row.source === 'headset' ? 'headset' : 'new'
  const action = row.removable
    ? `<button class="details-revert" type="button" data-own-action="remove" data-own-index="${index}" title="Remove this field" aria-label="Remove ${escapeHtml(row.key)}">×</button>`
    : row.revertable
      ? `<button class="details-revert" type="button" data-own-action="revert" data-own-index="${index}" title="Take back your value: the headset's shows again" aria-label="Revert ${escapeHtml(row.key)}">↺</button>`
      : ''
  return `
    <div class="details-row own-field-row" data-own-row="${index}">
      <label class="details-label" for="own-field-input-${index}">${escapeHtml(row.key)} <span class="own-field-type">· ${escapeHtml(ownFieldTypeLabel(row.type))}</span></label>
      <span class="fact-badge" data-source="${row.source === 'you' ? 'user' : ''}">${badge}</span>
      ${action}
      <div class="details-inputs">${inputMarkup(row, index, text, invalid)}</div>
    </div>`
}

export function mountOwnFieldsPanel(deps: OwnFieldsPanelDeps): OwnFieldsPanel {
  const section = document.getElementById('edit-fields-section')
  const list = document.getElementById('own-fields')
  const empty = document.getElementById('own-fields-empty')
  const nameInput = document.getElementById('own-field-name') as HTMLInputElement | null
  const typeSelect = document.getElementById('own-field-type') as HTMLSelectElement | null
  const addButton = document.getElementById('own-field-add') as HTMLButtonElement | null
  const status = document.getElementById('own-fields-status')
  if (!section || !list) return { sync: () => {}, unreadable: () => 0 }
  typeSelect?.replaceChildren(...OWN_FIELD_TYPES.map(({ type, label }) => new Option(label, type)))

  let shown: THREE.Object3D | null = null
  let rows: ShownRow[] = []
  /** Fields named here that have no value yet, by key: a row each, saved with its first value. */
  let fresh: Array<{ key: string; type: TagFieldType }> = []
  /** What was typed into a row and not committed yet (a change event commits it), by key: a redraw keeps it. */
  const typed = new Map<string, string>()
  /** The rows, by key, whose typed text their type can't hold. Marked, as More details marks its own, until it is typed over. */
  const unreadable = new Set<string>()
  /** Bumped when another object is shown, so the answer to a save of the one before redraws nothing. */
  let generation = 0

  const setStatus = (text: string, tone: 'ok' | 'error' | '' = '') => {
    if (!status) return
    status.textContent = text
    status.dataset['tone'] = tone
  }

  /** The fields the object shows now, with those named here and not saved yet as if they were there. */
  function known(fields: TagFields | undefined): TagFields {
    const all: TagFields = { ...(fields ?? {}) }
    for (const entry of fresh) if (ownFieldKeyOf(all, entry.key) === undefined) all[entry.key] = { type: entry.type, value: '' }
    return all
  }

  function render(): void {
    if (!shown) return
    const focusedKey = (() => {
      const active = document.activeElement as HTMLElement | null
      const index = active?.dataset['ownIndex']
      return index !== undefined && list!.contains(active) ? rows[Number(index)]?.key : undefined
    })()
    const fields = readTagFields(shown.userData['fields'])
    fresh = fresh.filter((entry) => ownFieldKeyOf(fields, entry.key) === undefined)
    rows = [
      ...ownFieldRows(fields, baseOf(shown).fields).map((row): ShownRow => ({
        key: row.key,
        type: row.field.type,
        field: row.field,
        source: row.source,
        removable: row.removable,
        revertable: row.revertable,
      })),
      ...fresh.map((entry): ShownRow => ({ key: entry.key, type: entry.type, field: null, source: 'new', removable: true, revertable: false })),
    ]
    for (const key of [...typed.keys()]) if (!rows.some((row) => row.key === key)) typed.delete(key)
    for (const key of [...unreadable]) if (!typed.has(key)) unreadable.delete(key)
    list!.innerHTML = rows.map((row, index) => rowMarkup(row, index, typed.get(row.key) ?? (row.field ? ownFieldText(row.field) : ''), unreadable.has(row.key))).join('')
    if (empty) empty.hidden = rows.length > 0
    if (focusedKey !== undefined) focusRow(focusedKey)
  }

  function focusRow(key: string): void {
    const index = rows.findIndex((row) => row.key === key)
    const input = index >= 0 ? document.getElementById(`own-field-input-${index}`) as HTMLInputElement | null : null
    input?.focus()
  }

  /** Saves one field's change for the object shown, and draws the rows again when it is answered. */
  function save(patch: ObjectFieldsPatch, done: string): void {
    const obj = shown
    if (!obj) return
    const asked = generation
    setStatus('Saving…')
    const saving = deps.save(obj, patch)
    // The change is on the object already (saveObjectFields lays it on at once): show it.
    render()
    void saving.then((saved) => {
      if (asked !== generation || obj !== shown) return
      render()
      // One that didn't is said at the top of the panel, which also says when it has gone through.
      setStatus(saved ? done : '', saved ? 'ok' : '')
    })
  }

  function rowAt(target: EventTarget | null): ShownRow | undefined {
    const index = (target as HTMLElement | null)?.dataset?.['ownIndex']
    return index === undefined ? undefined : rows[Number(index)]
  }

  function add(): void {
    if (!shown || !nameInput) return
    const named = ownFieldName(nameInput.value, known(readTagFields(shown.userData['fields'])))
    if (named.kind === 'refused') {
      setStatus(named.problem, 'error')
      if (named.goTo === 'rename') document.getElementById('thing-rename')?.focus()
      else if (named.goTo === 'notes') document.getElementById('thing-add-note')?.click()
      else if (named.goTo === 'details') document.getElementById('edit-details-section')?.scrollIntoView({ block: 'nearest' })
      return
    }
    nameInput.value = ''
    if (named.kind === 'existing') {
      // A name the object has opens that field, with its type (the headset's AddOwnField).
      focusRow(named.key)
      setStatus(`${named.key} is here already: change it in its row.`)
      return
    }
    const type = (typeSelect?.value ?? 'string') as TagFieldType
    if (type === 'boolean') {
      save(ownFieldPatch(named.key, 'boolean', true), `Added ${named.key}.`)
      return
    }
    fresh.push({ key: named.key, type })
    render()
    focusRow(named.key)
    setStatus(`Give ${named.key} a value to save it.`)
  }

  function sync(obj: THREE.Object3D | null): void {
    const next = obj && !isScanRoot(obj) ? obj : null
    if (next && next === shown) {
      // The object shown already, its fields changed elsewhere: read again, and what was typed and not committed stays.
      render()
      return
    }
    generation++
    shown = next
    fresh = []
    typed.clear()
    unreadable.clear()
    section!.hidden = !shown
    setStatus('')
    if (nameInput) nameInput.value = ''
    if (shown) render()
  }

  list.addEventListener('input', (event) => {
    const row = rowAt(event.target)
    if (!row) return
    typed.set(row.key, (event.target as HTMLInputElement).value)
    // Read again when it is left.
    unreadable.delete(row.key)
    ;(event.target as HTMLElement).removeAttribute('aria-invalid')
  })

  // A text or number box commits when it loses focus or Enter is pressed; a day and a yes or no as soon as they change.
  list.addEventListener('change', (event) => {
    const row = rowAt(event.target)
    if (!row || !shown) return
    const text = (event.target as HTMLInputElement | HTMLSelectElement).value
    const read = ownFieldValue(row.key, row.type, text)
    if (!read.ok) {
      typed.set(row.key, text)
      unreadable.add(row.key)
      render()
      setStatus(read.problem, 'error')
      return
    }
    typed.delete(row.key)
    unreadable.delete(row.key)
    if (row.field && row.field.type === row.type && row.field.value === read.value) {
      setStatus('')
      return
    }
    save(ownFieldPatch(row.key, row.type, read.value), `Saved ${row.key}.`)
  })

  list.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') (event.target as HTMLInputElement).blur()
  })

  list.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-own-action]')
    const row = button ? rowAt(button) : undefined
    if (!button || !row || !shown) return
    typed.delete(row.key)
    if (!row.field) {
      // Named here and never saved: nothing to send.
      fresh = fresh.filter((entry) => entry.key !== row.key)
      render()
      setStatus('')
      return
    }
    save(ownFieldTakeBack(row.key), button.dataset['ownAction'] === 'remove' ? `Removed ${row.key}.` : `${row.key}: back to the headset's value.`)
  })

  addButton?.addEventListener('click', add)
  nameInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') add()
  })

  return { sync, unreadable: () => (shown ? unreadable.size : 0) }
}
