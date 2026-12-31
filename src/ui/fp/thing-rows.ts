/**
 * The rows of a thing to check, shared by the Room page's Check these (A18, 0011) and Home's Check these sheet (A23,
 * 0013): a thing's 48 px photo crop, an unsure find with Yes, Rename and Remove, and a thing whose spot wasn't found
 * with Place it. Each page keeps its own list round them; the rows, their answers and their busy state are one.
 */
import type { RoomPhoto, RoomThing } from '../../project/room-model.ts'
import { PHOTO_CROP_SHARE, photoCrop } from '../../project/room-model.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { thingIcon } from './thing-icon.ts'
import { h, iconEl } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { fpPill } from './pill.ts'
import { isThisA, ROOM_COPY } from './room-copy.ts'
import { fpRow } from './row.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'
import { notSureLine, thingTitle } from './walk-copy.ts'

/** A Check these answer: Yes keeps the name, Rename gives another, Remove takes the thing off. */
export type ThingAnswer = { kind: 'yes' } | { kind: 'rename', label: string } | { kind: 'remove' }

export const THING_THUMB_PX = 48

export interface ThingRowsDeps {
  /** An object URL for a thing's photo, or null when it can't be loaded. */
  loadPhoto(photo: RoomPhoto): Promise<string | null>
  answer(thing: RoomThing, answer: ThingAnswer): Promise<string | null>
  placeIt(thing: RoomThing): void
  canEdit(): boolean
  /** Place it can run for this thing: its room has a scan the 3D view opens on. */
  canPlace(thing: RoomThing): boolean
  /** Place it is left out. It opens the 3D view, which reads the room from the server: the Room page offline. */
  hidePlace?(): boolean
  /** Runs `work` once at a time per key, drawing the page busy while it runs and saying what it refuses. */
  run(key: string, work: () => Promise<string | null>): Promise<void>
  /** The keys running now. */
  busy: Set<string>
  /** Draws the page's rows again. */
  redraw(): void
  isOpen(): boolean
}

export interface ThingRows {
  thumb(thing: Pick<RoomThing, 'photo' | 'label'>): HTMLElement
  unsureRow(thing: RoomThing): HTMLElement
  notFoundRow(thing: RoomThing): HTMLElement
  /** Lets go of the photos' object URLs. */
  dispose(): void
}

const smallButton = (doc: Document, label: string, run: () => void): HTMLButtonElement => {
  const button = fpButton(doc, { label, kind: 'secondary', onClick: run })
  button.classList.add('is-small')
  return button
}

/** Things' photo crops, 48 px on the phone, each photo loaded once; the icon of its kind for a thing with none or one that won't load. */
export interface ThingThumbs {
  thumb(thing: Pick<RoomThing, 'photo' | 'label'>): HTMLElement
  /** Lets go of the photos' object URLs. */
  dispose(): void
}

export function thingThumbs(doc: Document, loadPhoto: (photo: RoomPhoto) => Promise<string | null>, px = THING_THUMB_PX): ThingThumbs {
  const photos = new Map<string, Promise<string | null>>()
  const urls: string[] = []
  const thumb = (thing: Pick<RoomThing, 'photo' | 'label'>): HTMLElement => {
    const box = h(doc, 'span', 'fp-room-thumb')
    const photo = thing.photo
    if (!photo) {
      box.classList.add('is-none')
      box.append(iconEl(doc, thingIcon(thing.label)))
      return box
    }
    let loading = photos.get(photo.url)
    if (!loading) {
      loading = loadPhoto(photo).then((url) => {
        if (url) urls.push(url)
        return url
      }, () => null)
      photos.set(photo.url, loading)
    }
    const { width: w, height: hgt, left, top } = photoCrop(photo, px, PHOTO_CROP_SHARE)
    void loading.then((url) => {
      if (!url) {
        box.classList.add('is-none')
        box.replaceChildren(iconEl(doc, thingIcon(thing.label)))
        return
      }
      const img = h(doc, 'img', 'fp-room-crop', { alt: '', src: url })
      img.style.width = `${w.toFixed(1)}px`
      img.style.height = `${hgt.toFixed(1)}px`
      img.style.left = `${left.toFixed(1)}px`
      img.style.top = `${top.toFixed(1)}px`
      box.replaceChildren(img)
    })
    return box
  }
  return {
    thumb,
    dispose() {
      for (const url of urls) URL.revokeObjectURL(url)
      urls.length = 0
      photos.clear()
    },
  }
}

export function thingRows(doc: Document, deps: ThingRowsDeps): ThingRows {
  const thumbs = thingThumbs(doc, deps.loadPhoto)
  const thumb = thumbs.thumb

  const answers = (thing: RoomThing, yes: boolean): HTMLElement => {
    const key = `thing:${thing.id}`
    const buttons: HTMLButtonElement[] = []
    if (yes) buttons.push(smallButton(doc, ROOM_COPY.yes, () => { void deps.run(key, () => deps.answer(thing, { kind: 'yes' })) }))
    buttons.push(smallButton(doc, ROOM_COPY.rename, () => {
      openTextSheet(doc, {
        title: ROOM_COPY.rename,
        label: ROOM_COPY.name,
        value: thingTitle(thing.label),
        action: ROOM_COPY.save,
        missing: ROOM_COPY.noThingName,
        id: 'room-page-thing-name',
        save: async (label) => {
          deps.busy.add(key)
          const words = await deps.answer(thing, { kind: 'rename', label })
          deps.busy.delete(key)
          if (deps.isOpen()) deps.redraw()
          return words
        },
      })
    }))
    buttons.push(smallButton(doc, ROOM_COPY.remove, () => { void deps.run(key, () => deps.answer(thing, { kind: 'remove' })) }))
    if (deps.busy.has(key) || !thing.objectId || !deps.canEdit()) for (const button of buttons) button.disabled = true
    return h(doc, 'span', 'fp-walk-ask fp-room-answers', {}, buttons)
  }

  const unsureRow = (thing: RoomThing): HTMLElement => {
    const row = fpRow(doc, {
      title: isThisA(thing.label),
      thumb: thumb(thing),
      pills: [fpPill(doc, { label: notSureLine(thing.confidence ?? 0), kind: 'warning', icon: 'circle-help' })],
    })
    row.classList.add('is-check', 'is-top')
    row.setAttribute('data-thing', thing.id)
    row.querySelector('.fp-row-main')?.append(answers(thing, true))
    return row
  }

  const notFoundRow = (thing: RoomThing): HTMLElement => {
    const row = fpRow(doc, { title: thingTitle(thing.label), secondary: ROOM_COPY.notFound, thumb: thumb(thing) })
    row.classList.add('is-top')
    row.setAttribute('data-thing', thing.id)
    if (deps.hidePlace?.()) return row
    const place = smallButton(doc, ROOM_COPY.placeIt, () => deps.placeIt(thing))
    if (!thing.objectId || !thing.filename || !deps.canEdit() || !deps.canPlace(thing)) place.disabled = true
    row.querySelector('.fp-row-main')?.append(h(doc, 'span', 'fp-walk-ask fp-room-answers', {}, [place]))
    return row
  }

  return {
    thumb,
    unsureRow,
    notFoundRow,
    dispose: thumbs.dispose,
  }
}

/** A sheet with one text field and its action: Rename, Add a note. A non-empty answer from `save` is said under the field. */
export function openTextSheet(doc: Document, options: {
  title: string
  label: string
  value: string
  action: string
  missing: string
  id: string
  save: (text: string) => Promise<string | null>
}): SheetHandle {
  const field = fpField(doc, { label: options.label, autocomplete: 'off' })
  field.input.value = options.value
  field.input.id = `${options.id}-input`
  field.input.setAttribute('enterkeyhint', 'done')
  const button = fpButton(doc, { label: options.action, kind: 'primary', block: true })
  button.id = `${options.id}-save`
  const sheet = openSheet(doc, { title: options.title, body: [field.element], actions: [button], initialFocus: field.input })
  let saving = false
  const submit = async (): Promise<void> => {
    if (saving) return
    const text = field.input.value.trim()
    if (!text) {
      setFieldError(doc, field, options.missing)
      field.input.focus()
      return
    }
    if (text === options.value) {
      sheet.close()
      return
    }
    saving = true
    setButtonBusy(doc, button, options.action)
    setSheetBusy(sheet, true)
    const words = await options.save(text)
    saving = false
    if (!sheet.open) return
    setButtonBusy(doc, button, null)
    setSheetBusy(sheet, false)
    if (words) setFieldError(doc, field, words)
    else sheet.close()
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
