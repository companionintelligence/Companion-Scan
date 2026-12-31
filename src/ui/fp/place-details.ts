/**
 * Details, the first tab of a place on Home (it was the Place settings page: A31, docs/factory/29-footprint-redesign/0005):
 * everything the place says of itself in one pane. DOM only: what each row says comes in a {@link PlaceDetailsView}. What a
 * tap does goes out through {@link PlaceDetailsHandlers}. ./home-screen.ts reads the place and does the work.
 *
 * Every row shows its value. Name, Type, Address and Notes open a sheet that saves them. Rooms and Things open their tab.
 * On the map, Part of a bigger place and Suggested fixes open the editor, where the map registration, the hierarchy and the
 * alignment checks are edited. The rest are facts, with no chevron. Delete place sits apart, with a red icon and Text
 * words. A place shared with this account that it can't edit shows what it could change as facts.
 */
import { fpButton, setButtonBusy } from './button.ts'
import { fpChip, fpChips, setChipSelected } from './chip.ts'
import { h } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { dayWords, HOME_COPY, NEW_PLACE_COPY } from './home-copy.ts'
import { fpList, fpRow } from './row.ts'
import { keyed, redrawKeepingFocus } from './settings.ts'
import { marksText, PLACE_SETTINGS_COPY, roomsText } from './settings-copy.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'

export interface PlaceDetailsView {
  name: string
  /** The type's word (Home, Workshop), or null for a place made before places had one. */
  type: string | null
  address: string | null
  notes: string | null
  /** The place has a map position: its registration or its pin. */
  onMap: boolean
  /** It has none of its own, and the map shows it where a scan was made. */
  scanOnMap: boolean
  /** The bigger place's name, or null when it is in none. */
  parent: string | null
  rooms: number
  /** Things found, or null while they aren't known. */
  things: number | null
  /** Scans kept on the server, or null while they aren't known. */
  scans: number | null
  /** When the newest of them was made. */
  lastScanned: number | null
  /** When the place was made. */
  added: number | null
  /** What this account may do with a place somebody else shared with it (Can look). */
  role: string | null
  /** The marks it is lined up with, or null with none. */
  marks: { count: number, room: string | null } | null
  /** Suggested fixes to look at, or null when the place's world couldn't be read. */
  fixes: number | null
  /** Name, Type, Address and Notes can be changed: the place is this account's, or shared with it to edit. */
  canEdit: boolean
  canDelete: boolean
  /** The account's own AI can be given a key to this place (A30). */
  canShareWithAi: boolean
  /** Delete place is under way. */
  deleting: boolean
}

export interface PlaceDetailsHandlers {
  /** Saves the name. Resolves with the words to show under the field, or null once it is saved. */
  rename(name: string): Promise<string | null>
  /** Saves the type, by its word. Resolves as `rename` does. */
  setType(word: string): Promise<string | null>
  /** Saves the address and the notes, an empty one as none. Resolve as `rename` does. */
  setAddress(address: string): Promise<string | null>
  setNotes(notes: string): Promise<string | null>
  /** The place's rooms or its things: their tab. */
  show(list: 'rooms' | 'things'): void
  /** The editor on this place, for what the phone doesn't edit yet. */
  openEditor(): void
  ownAi(): void
  deletePlace(): void
}

export interface PlaceDetails {
  readonly element: HTMLElement
  update(view: PlaceDetailsView): void
}

const placeIcons = {
  name: 'pencil', type: 'house', address: 'map-pin', map: 'map',
  bigger: 'layers', rooms: 'room-outline', marks: 'locate-fixed', fixes: 'circle-alert',
  notes: 'notebook-pen', things: 'box', scans: 'images', last: 'clock', added: 'plus', role: 'share-2', ai: 'message-circle-question',
} as const

/** A row with its value, opening `onClick` with a chevron, or a fact with none when `onClick` is null. */
function valueRow(doc: Document, key: keyof typeof placeIcons, title: string, value: string, onClick: (() => void) | null): HTMLElement {
  const icon = placeIcons[key]
  if (!onClick) {
    const row = fpRow(doc, { title, icon, trailing: { kind: 'value', text: value } })
    row.querySelector('.fp-row-value')?.classList.add('no-trail')
    return row
  }
  return keyed(fpRow(doc, { title, icon, trailing: { kind: 'value', text: value, opens: true }, onClick }), key)
}

/** What somebody typed: under its title where it is there, since it can be long, and beside it where it isn't. */
function textRow(doc: Document, key: 'address' | 'notes', title: string, value: string | null, none: string, onClick: (() => void) | null): HTMLElement {
  if (!value) return valueRow(doc, key, title, none, onClick)
  return keyed(fpRow(doc, { title, secondary: value, icon: placeIcons[key], ...(onClick ? { trailing: { kind: 'chevron' as const }, onClick } : {}) }), key)
}

/** A day on its own: Today, or 9 Dec. */
function day(at: number): string {
  const words = dayWords(at)
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

export function placeDetails(doc: Document, handlers: PlaceDetailsHandlers): PlaceDetails {
  const content = h(doc, 'div', 'fp-set-rows')
  const element = h(doc, 'div', 'fp-settings fp-place-settings', { id: 'home-details' }, [content])
  const copy = PLACE_SETTINGS_COPY
  const editor = (): void => handlers.openEditor()

  const update = (view: PlaceDetailsView): void => {
    const edits = (open: () => void): (() => void) | null => (view.canEdit ? open : null)
    const count = (n: number | null): string => (n === null ? '' : String(n))
    const group = (heading: string, rows: HTMLElement[]): HTMLElement[] => [h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [heading]), fpList(doc, rows)]
    const parts: HTMLElement[] = [
      fpList(doc, [
        valueRow(doc, 'name', copy.name, view.name, edits(() => { openPlaceNameSheet(doc, view.name, handlers.rename) })),
        valueRow(doc, 'type', copy.type, view.type ?? copy.notSet, edits(() => { openPlaceTypeSheet(doc, view.type, handlers.setType) })),
        textRow(doc, 'address', copy.address, view.address, copy.notSet, edits(() => { openPlaceTextSheet(doc, 'address', view.address ?? '', handlers.setAddress) })),
        textRow(doc, 'notes', copy.notes, view.notes, view.canEdit ? copy.addNotes : copy.none, edits(() => { openPlaceTextSheet(doc, 'notes', view.notes ?? '', handlers.setNotes) })),
        ...(view.role ? [valueRow(doc, 'role', copy.sharedWithYou, view.role, null)] : []),
      ]),
      ...group(copy.contents, [
        valueRow(doc, 'rooms', copy.rooms, roomsText(view.rooms), () => handlers.show('rooms')),
        ...(view.things === null ? [] : [valueRow(doc, 'things', copy.things, count(view.things), () => handlers.show('things'))]),
        ...(view.scans === null ? [] : [valueRow(doc, 'scans', copy.scans, count(view.scans), null)]),
        ...(view.scans === null ? [] : [valueRow(doc, 'last', copy.lastScanned, view.lastScanned === null ? copy.notScanned : day(view.lastScanned), null)]),
        ...(view.added === null ? [] : [valueRow(doc, 'added', copy.added, day(view.added), null)]),
      ]),
      ...group(copy.location, [
        valueRow(doc, 'map', copy.onTheMap, view.onMap ? copy.placed : view.scanOnMap ? copy.placedByScan : copy.notOnTheMap, editor),
        valueRow(doc, 'bigger', copy.bigger, view.parent ?? copy.none, editor),
      ]),
      ...group(copy.liningUp, [
        valueRow(doc, 'marks', copy.marks, view.marks ? marksText(view.marks.count, view.marks.room) : copy.none, null),
        // With none to look at there is nothing to open.
        ...(view.fixes === null ? [] : [valueRow(doc, 'fixes', copy.fixes, view.fixes > 0 ? String(view.fixes) : copy.none, view.fixes > 0 ? editor : null)]),
      ]),
    ]
    if (view.canShareWithAi) {
      const own = fpList(doc, [keyed(fpRow(doc, { title: HOME_COPY.ownAi, icon: placeIcons.ai, trailing: { kind: 'chevron' }, onClick: () => handlers.ownAi() }), 'ai')])
      own.classList.add('fp-set-group')
      parts.push(own)
    }
    if (view.canDelete) {
      const remove = keyed(fpRow(doc, { title: copy.deletePlace, icon: 'trash-2', onClick: () => {
        if (!view.deleting) handlers.deletePlace()
      } }), 'delete')
      remove.classList.add('is-danger')
      remove.id = 'place-settings-delete'
      if (view.deleting) {
        remove.setAttribute('aria-busy', 'true')
        remove.setAttribute('aria-disabled', 'true')
      }
      const last = fpList(doc, [remove])
      last.classList.add('fp-set-group')
      parts.push(last)
    }
    redrawKeepingFocus(doc, content, parts)
  }

  return { element, update }
}

/** Waits on `save` with the sheet busy, then shows its problem under the field or closes the sheet. */
async function saveFromSheet(doc: Document, sheet: SheetHandle, button: HTMLButtonElement, save: () => Promise<string | null>, problem: (words: string) => void): Promise<void> {
  setButtonBusy(doc, button, PLACE_SETTINGS_COPY.save)
  setSheetBusy(sheet, true)
  const words = await save()
  if (!sheet.open) return
  setButtonBusy(doc, button, null)
  setSheetBusy(sheet, false)
  if (words) problem(words)
  else sheet.close()
}

/** Name: the place's name in New place's field, with Save. */
export function openPlaceNameSheet(doc: Document, name: string, save: (name: string) => Promise<string | null>): SheetHandle {
  const field = fpField(doc, { label: PLACE_SETTINGS_COPY.name, placeholder: NEW_PLACE_COPY.placeholder, autocomplete: 'off' })
  field.input.value = name
  field.input.setAttribute('autocapitalize', 'words')
  field.input.setAttribute('spellcheck', 'true')
  field.input.setAttribute('enterkeyhint', 'done')
  const button = fpButton(doc, { label: PLACE_SETTINGS_COPY.save, kind: 'primary', block: true })
  button.id = 'place-name-save'
  const sheet = openSheet(doc, {
    title: PLACE_SETTINGS_COPY.name,
    body: [field.element],
    actions: [button],
    className: 'fp-place-name',
    initialFocus: field.input,
  })
  let busy = false
  field.input.addEventListener('input', () => {
    if (field.input.getAttribute('aria-invalid') === 'true' && field.input.value.trim()) setFieldError(doc, field, null)
  })
  const submit = async (): Promise<void> => {
    if (busy) return
    const next = field.input.value.trim()
    if (!next) {
      setFieldError(doc, field, PLACE_SETTINGS_COPY.nameMissing)
      field.input.focus()
      return
    }
    if (next === name) {
      sheet.close()
      return
    }
    busy = true
    await saveFromSheet(doc, sheet, button, () => save(next), (words) => setFieldError(doc, field, words))
    busy = false
  }
  button.addEventListener('click', () => { void submit() })
  field.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  })
  return sheet
}

/** Type: New place's chips with the place's own selected, then Save. A problem is said under the chips. */
export function openPlaceTypeSheet(doc: Document, type: string | null, save: (word: string) => Promise<string | null>): SheetHandle {
  let chosen = type
  const chips = NEW_PLACE_COPY.types.map((word) => {
    const chip = fpChip(doc, { label: word, selected: word === chosen })
    chip.addEventListener('click', () => {
      chosen = word
      for (const other of chips) setChipSelected(other, other === chip)
    })
    return chip
  })
  const problem = h(doc, 'p', 'fp-field-error', { role: 'alert', hidden: '' })
  const button = fpButton(doc, { label: PLACE_SETTINGS_COPY.save, kind: 'primary', block: true })
  button.id = 'place-type-save'
  const sheet = openSheet(doc, {
    title: PLACE_SETTINGS_COPY.type,
    body: [fpChips(doc, chips, PLACE_SETTINGS_COPY.type), problem],
    actions: [button],
    className: 'fp-place-type',
  })
  let busy = false
  button.addEventListener('click', () => {
    if (busy) return
    if (!chosen || chosen === type) {
      sheet.close()
      return
    }
    const word = chosen
    busy = true
    void saveFromSheet(doc, sheet, button, () => save(word), (words) => {
      problem.textContent = words
      problem.hidden = false
    }).then(() => { busy = false })
  })
  return sheet
}

/** Address or Notes: a field with what the place says now, and Save. Emptied, it takes it away. */
export function openPlaceTextSheet(doc: Document, what: 'address' | 'notes', value: string, save: (text: string) => Promise<string | null>): SheetHandle {
  const label = PLACE_SETTINGS_COPY[what]
  const field = fpField(doc, { label, lines: what === 'notes' ? 5 : 2, ...(what === 'address' ? { autocomplete: 'street-address' } : {}) })
  field.input.value = value
  field.input.setAttribute('autocapitalize', what === 'address' ? 'words' : 'sentences')
  field.input.setAttribute('spellcheck', String(what === 'notes'))
  const button = fpButton(doc, { label: PLACE_SETTINGS_COPY.save, kind: 'primary', block: true })
  button.id = `place-${what}-save`
  const sheet = openSheet(doc, {
    title: label,
    body: [field.element],
    actions: [button],
    className: `fp-place-${what}`,
    initialFocus: field.input,
  })
  let busy = false
  button.addEventListener('click', () => {
    if (busy) return
    const next = field.input.value.trim()
    if (next === value.trim()) {
      sheet.close()
      return
    }
    busy = true
    void saveFromSheet(doc, sheet, button, () => save(next), (words) => setFieldError(doc, field, words)).then(() => { busy = false })
  })
  return sheet
}
