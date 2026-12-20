/**
 * Place settings (A31; docs/factory/29-footprint-redesign/0005): the place Home shows, opened from Home's More. DOM
 * only: what each row says comes in a {@link PlaceSettingsView}. What a tap does goes out through
 * {@link PlaceSettingsHandlers}. ./home-screen.ts reads the place and does the work.
 *
 * Every row shows its value. Name and Type open a sheet that saves them. Address, On the map, Part of a bigger place,
 * Rooms and floors and Suggested fixes open the editor, where the place's address, its map registration, its hierarchy,
 * its areas and the alignment checks are edited today. Marks is a fact, with no chevron. Delete place sits apart, with
 * a red icon and Text words. A place shared with this account that it can't edit shows its values with no chevrons.
 */
import { fpButton, setButtonBusy } from './button.ts'
import { fpChip, fpChips, setChipSelected } from './chip.ts'
import { h } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { NEW_PLACE_COPY } from './home-copy.ts'
import { openPage } from './page.ts'
import { fpList, fpRow } from './row.ts'
import { keyed, redrawKeepingFocus } from './settings.ts'
import { marksText, PLACE_SETTINGS_COPY, roomsText } from './settings-copy.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'

export interface PlaceSettingsView {
  name: string
  /** The type's word (Home, Workshop), or null for a place made before places had one. */
  type: string | null
  address: string | null
  /** The place has a map position: its registration or its pin. */
  onMap: boolean
  /** The bigger place's name, or null when it is in none. */
  parent: string | null
  rooms: number
  /** The marks it is lined up with, or null with none. */
  marks: { count: number, room: string | null } | null
  /** Suggested fixes to look at, or null when the place's world couldn't be read. */
  fixes: number | null
  /** Name and Type can be changed: the place is this account's, or shared with it to edit. */
  canEdit: boolean
  canDelete: boolean
  /** Delete place is under way. */
  deleting: boolean
}

export interface PlaceSettingsHandlers {
  /** Saves the name. Resolves with the words to show under the field, or null once it is saved. */
  rename(name: string): Promise<string | null>
  /** Saves the type, by its word. Resolves as `rename` does. */
  setType(word: string): Promise<string | null>
  /** The editor on this place, for what the phone doesn't edit yet. */
  openEditor(): void
  deletePlace(): void
  /** Place settings closed, by Back or from code. */
  closed?(): void
}

export interface PlaceSettingsPage {
  readonly open: boolean
  update(view: PlaceSettingsView): void
  close(): void
}

const placeIcons = {
  name: 'pencil', type: 'house', address: 'map-pin', map: 'map',
  bigger: 'layers', rooms: 'room-outline', marks: 'locate-fixed', fixes: 'circle-alert',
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

export function openPlaceSettings(doc: Document, initial: PlaceSettingsView, handlers: PlaceSettingsHandlers): PlaceSettingsPage {
  let view = initial
  const heading = h(doc, 'h1', 'fp-t-title fp-set-title', {}, [PLACE_SETTINGS_COPY.title])
  const content = h(doc, 'div', 'fp-set-rows')
  const page = openPage(doc, {
    heading,
    back: { label: PLACE_SETTINGS_COPY.back },
    className: 'fp-settings fp-place-settings',
    body: [heading, content],
    onClose: () => handlers.closed?.(),
  })

  const editName = (): void => { openPlaceNameSheet(doc, view.name, handlers.rename) }
  const editType = (): void => { openPlaceTypeSheet(doc, view.type, handlers.setType) }
  const editor = (): void => handlers.openEditor()

  const draw = (): void => {
    const first = [
      valueRow(doc, 'name', PLACE_SETTINGS_COPY.name, view.name, view.canEdit ? editName : null),
      valueRow(doc, 'type', PLACE_SETTINGS_COPY.type, view.type ?? PLACE_SETTINGS_COPY.notSet, view.canEdit ? editType : null),
      valueRow(doc, 'address', PLACE_SETTINGS_COPY.address, view.address ?? PLACE_SETTINGS_COPY.notSet, editor),
      valueRow(doc, 'map', PLACE_SETTINGS_COPY.onTheMap, view.onMap ? PLACE_SETTINGS_COPY.placed : PLACE_SETTINGS_COPY.notOnTheMap, editor),
      valueRow(doc, 'bigger', PLACE_SETTINGS_COPY.bigger, view.parent ?? PLACE_SETTINGS_COPY.none, editor),
      valueRow(doc, 'rooms', PLACE_SETTINGS_COPY.rooms, roomsText(view.rooms), editor),
    ]
    const lining = [
      valueRow(doc, 'marks', PLACE_SETTINGS_COPY.marks, view.marks ? marksText(view.marks.count, view.marks.room) : PLACE_SETTINGS_COPY.none, null),
    ]
    // With none to look at there is nothing to open.
    if (view.fixes !== null) {
      lining.push(valueRow(doc, 'fixes', PLACE_SETTINGS_COPY.fixes, view.fixes > 0 ? String(view.fixes) : PLACE_SETTINGS_COPY.none, view.fixes > 0 ? editor : null))
    }
    const parts: HTMLElement[] = [
      fpList(doc, first),
      h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [PLACE_SETTINGS_COPY.liningUp]),
      fpList(doc, lining),
    ]
    if (view.canDelete) {
      const remove = keyed(fpRow(doc, { title: PLACE_SETTINGS_COPY.deletePlace, icon: 'trash-2', onClick: () => {
        if (!view.deleting) handlers.deletePlace()
      } }), 'delete')
      remove.classList.add('is-danger')
      remove.id = 'place-settings-delete'
      if (view.deleting) {
        remove.setAttribute('aria-busy', 'true')
        remove.setAttribute('aria-disabled', 'true')
      }
      const group = fpList(doc, [remove])
      group.classList.add('fp-set-group')
      parts.push(group)
    }
    redrawKeepingFocus(doc, content, parts)
  }
  draw()

  return {
    get open() {
      return page.open
    },
    update(next) {
      view = next
      draw()
    },
    close() {
      page.close()
    },
  }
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
