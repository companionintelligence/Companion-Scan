/**
 * The room a save goes into, by name: the Room name field with its chips under it (the design's A15). Finish uses it,
 * and so does the Video and Photos pages' Saves as sheet (A28). Two room names other than the one typed, then Other,
 * which empties the field.
 */
import { fpChip, fpChips } from './chip.ts'
import { h } from './dom.ts'
import { fpField, type Field } from './field.ts'
import { OTHER_CHIP, roomChips } from './room-name.ts'

export interface RoomFieldOptions {
  label: string
  value?: string
  /** False for a field that names a thing, not a room: no chips. */
  chips?: boolean
  /** The name was typed or a chip was tapped. */
  onEdit?: (name: string) => void
}

export interface RoomField extends Field {
  chips: HTMLElement
}

export function fpRoomField(doc: Document, options: RoomFieldOptions): RoomField {
  const field = fpField(doc, { label: options.label, value: options.value ?? '', placeholder: options.label, autocomplete: 'off' })
  field.input.setAttribute('autocapitalize', 'words')
  field.input.setAttribute('enterkeyhint', 'done')
  const chips = h(doc, 'div', 'fp-finish-chips')
  const draw = (): void => {
    if (options.chips === false) return
    chips.replaceChildren(fpChips(doc, roomChips(field.input.value).map((label) => fpChip(doc, {
      label,
      onClick: () => {
        field.input.value = label === OTHER_CHIP ? '' : label
        edited()
        field.input.focus()
      },
    })), 'Other names'))
  }
  const edited = (): void => {
    draw()
    options.onEdit?.(field.input.value)
  }
  draw()
  field.input.addEventListener('input', edited)
  return { ...field, chips }
}
