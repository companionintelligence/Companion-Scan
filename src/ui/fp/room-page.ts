/**
 * The Room page (A18, docs/factory/29-footprint-redesign/0011-room-page.md): a room after saving, led by its plan, then
 * its things with the unsure ones to check, what else the server can make from it, its scans by date and its notes.
 *
 * A view and its handlers, as Place settings (./place-settings.ts): the page draws what `RoomPageView` says and calls a
 * handler for every change; Home (./home-screen.ts) reads and writes the place. Every id the page sets starts with
 * `room-page-`.
 */
import type { MakeKind, MakeRow, RoomModel, RoomPhoto, RoomScan, RoomThing } from '../../project/room-model.ts'
import { PHOTO_CROP_SHARE, photoCrop, ROOM_THINGS_SHOWN } from '../../project/room-model.ts'
import type { LucideName } from '../icons.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { confirmSheet } from './confirm.ts'
import { h, iconEl } from './dom.ts'
import { fpField, setFieldError } from './field.ts'
import { fpEmptyPlan } from './footprint.ts'
import { openMenu } from './menu.ts'
import { openPage } from './page.ts'
import { fpPill } from './pill.ts'
import {
  buildingNews,
  cantRead,
  deleteRoomBody,
  deleteRoomTitle,
  deleteScanBody,
  isThisA,
  notesNudge,
  notLinedUpNews,
  notOnServer,
  ROOM_COPY,
  roomMeta,
  scanLine,
  scanWhen,
  showAllThings,
  waitingNews,
} from './room-copy.ts'
import { fpList, fpRow } from './row.ts'
import { keyed, redrawKeepingFocus } from './settings.ts'
import { openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'
import { notSureLine, thingTitle } from './walk-copy.ts'
import { savedWhen } from './finish-copy.ts'

export interface RoomPageView {
  model: RoomModel
  /** The place's name: Back's word and the notes' line. */
  placeName: string
  serverName: string
  /** The place's world couldn't be read: the page shows what it knows by name. */
  offline: boolean
  /** The inventory is being read. */
  thingsLoading: boolean
  canEdit: boolean
  now: number
}

/** A Check these answer: Yes keeps the name, Rename gives another, Remove takes the thing off. */
export type ThingAnswer = { kind: 'yes' } | { kind: 'rename', label: string } | { kind: 'remove' }

export interface RoomPageHandlers {
  lookAround(): void
  scanAgain(): void
  lineUp(): void
  openScan(scanId: string): void
  /** The 3D view, to put a thing whose spot wasn't found where it is (A22b, 0012). */
  placeIt(thing: RoomThing): void
  /** The 3D view, to add a thing the scan missed (decision 20). */
  addThing(): void
  download(scan: RoomScan): void
  deleteScan(scan: RoomScan): Promise<string | null>
  rename(name: string): Promise<string | null>
  deleteRoom(): Promise<void>
  answer(thing: RoomThing, answer: ThingAnswer): Promise<string | null>
  make(row: MakeRow): Promise<string | null>
  openMade(row: MakeRow): void
  addNote(body: string): Promise<string | null>
  /** An object URL for a thing's photo, or null when it can't be loaded. */
  loadPhoto(photo: RoomPhoto): Promise<string | null>
  /** Says a refusal where the page has no place for it. */
  problem(words: string): void
  closed?(): void
}

export interface RoomPage {
  readonly open: boolean
  update(view: RoomPageView): void
  close(): void
}

const MAKE_COPY: Readonly<Record<MakeKind, { title: string, meta: string }>> = {
  model: ROOM_COPY.model,
  photoReal: ROOM_COPY.photoReal,
  floorPlan: ROOM_COPY.floorPlan,
  deeper: ROOM_COPY.deeper,
}

const THUMB_PX = 48

const smallButton = (doc: Document, label: string, run: () => void): HTMLButtonElement => {
  const button = fpButton(doc, { label, kind: 'secondary', onClick: run })
  button.classList.add('is-small')
  return button
}

function section(doc: Document, title: string): HTMLElement {
  return h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [title])
}

export function openRoomPage(doc: Document, initial: RoomPageView, handlers: RoomPageHandlers): RoomPage {
  let view = initial
  let showAll = false
  const photos = new Map<string, Promise<string | null>>()
  const urls: string[] = []
  const busy = new Set<string>()

  const heading = h(doc, 'h1', 'fp-t-title fp-room-title', { id: 'room-page-title' }, [view.model.room.name ?? ''])
  // No footprint is saved with a room yet (0009's open question): the empty plan Home draws, at the plan's 240 px, with no
  // caption and no scale bar. Its dots are laid out for the frame's size, as Home lays them out.
  const plan = h(doc, 'div', 'fp-plan is-empty fp-room-plan', { id: 'room-page-plan', 'aria-hidden': 'true' })
  const planDots = h(doc, 'div', 'fp-plan-dots')
  plan.append(planDots)
  let dotsDrawn = ''
  const drawDots = (): void => {
    const width = planDots.clientWidth
    const height = planDots.clientHeight
    if (!width || !height || dotsDrawn === `${width}x${height}`) return
    dotsDrawn = `${width}x${height}`
    planDots.replaceChildren(fpEmptyPlan(doc, { width, height }))
  }
  const win = doc.defaultView
  if (win && 'ResizeObserver' in win) new win.ResizeObserver(drawDots).observe(planDots)
  const content = h(doc, 'div', 'fp-room-body')
  let moreButton: HTMLElement | null = null
  const page = openPage(doc, {
    heading,
    back: { label: view.placeName },
    actions: [{ icon: 'ellipsis', label: ROOM_COPY.more, menu: true, onClick: () => openMore() }],
    className: 'fp-room-page',
    body: [heading, content],
    onClose: () => {
      for (const url of urls) URL.revokeObjectURL(url)
      handlers.closed?.()
    },
  })
  page.element.id = 'room-page'
  moreButton = page.element.querySelector<HTMLElement>('.fp-topbar [aria-haspopup="menu"]')
  if (moreButton) moreButton.id = 'room-page-more'

  const openMore = (): void => {
    if (!moreButton) return
    const newest = view.model.newest
    const items = [
      ...(view.canEdit ? [{ label: ROOM_COPY.rename, icon: 'pencil' as const, run: () => { openRenameSheet() } }] : []),
      ...(newest ? [{ label: ROOM_COPY.download, icon: 'download' as const, run: () => handlers.download(newest) }] : []),
      ...(view.canEdit ? [{ label: ROOM_COPY.deleteRoom, icon: 'trash-2' as const, danger: true, separated: true, run: () => { void askDeleteRoom() } }] : []),
    ]
    if (items.length) openMenu(doc, moreButton, items)
  }

  const askDeleteRoom = async (): Promise<void> => {
    const name = view.model.room.name ?? ''
    const yes = await confirmSheet(doc, {
      title: deleteRoomTitle(name),
      body: deleteRoomBody(view.model.scans.length, view.model.room.things, view.serverName),
      action: ROOM_COPY.deleteRoom,
      keep: ROOM_COPY.keepIt,
    })
    if (yes) await handlers.deleteRoom()
  }

  const openRenameSheet = (): SheetHandle => openTextSheet(doc, {
    title: ROOM_COPY.rename,
    label: ROOM_COPY.roomName,
    value: view.model.room.name ?? '',
    action: ROOM_COPY.save,
    missing: ROOM_COPY.noName,
    id: 'room-page-rename',
    save: handlers.rename,
  })

  const photoThumb = (thing: RoomThing): HTMLElement => {
    const box = h(doc, 'span', 'fp-room-thumb')
    const photo = thing.photo
    if (!photo) {
      box.classList.add('is-none')
      box.append(iconEl(doc, 'box'))
      return box
    }
    let loading = photos.get(photo.url)
    if (!loading) {
      loading = handlers.loadPhoto(photo).then((url) => {
        if (url) urls.push(url)
        return url
      })
      photos.set(photo.url, loading)
    }
    const { width: w, height: hgt, left, top } = photoCrop(photo, THUMB_PX, PHOTO_CROP_SHARE)
    void loading.then((url) => {
      if (!url) {
        box.classList.add('is-none')
        box.replaceChildren(iconEl(doc, 'box'))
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

  const run = async (key: string, work: () => Promise<string | null>): Promise<void> => {
    if (busy.has(key)) return
    busy.add(key)
    draw()
    const words = await work()
    busy.delete(key)
    if (words) handlers.problem(words)
    if (page.open) draw()
  }

  const head = (): HTMLElement[] => {
    const { model } = view
    const parts: HTMLElement[] = []
    const meta = roomMeta(model.room.scannedAt, model.room.things, view.now)
    const pill = view.offline ? null : model.lineUp === 'lined-up'
      ? fpPill(doc, { label: ROOM_COPY.linedUp, kind: 'success' })
      : model.lineUp === 'by-hand'
        ? fpPill(doc, { label: ROOM_COPY.placedByHand, kind: 'info' })
        : fpPill(doc, { label: ROOM_COPY.notLinedUp, kind: 'warning' })
    if (pill) pill.id = 'room-page-pill'
    parts.push(h(doc, 'div', 'fp-room-meta', {}, [
      meta ? h(doc, 'p', 'fp-t-secondary fp-room-meta-line', { id: 'room-page-meta' }, [meta]) : null,
      pill,
    ]))
    const news: HTMLElement[] = []
    if (model.room.building) news.push(h(doc, 'span', '', {}, [buildingNews(view.serverName)]))
    if (model.room.waiting > 0) news.push(h(doc, 'span', '', {}, [waitingNews(view.serverName)]))
    if (view.offline) news.push(h(doc, 'span', '', {}, [cantRead(view.serverName)]))
    if (news.length) {
      parts.push(h(doc, 'p', 'fp-room-news', { id: 'room-page-news', role: 'status' }, [iconEl(doc, 'info'), h(doc, 'span', 'fp-room-news-lines', {}, news)]))
    }
    if (model.lineUpNews) {
      const lineUp = keyed(fpButton(doc, { label: ROOM_COPY.lineUp, kind: 'secondary', onClick: () => handlers.lineUp() }), 'line-up')
      lineUp.classList.add('is-small')
      lineUp.id = 'room-page-line-up'
      parts.push(h(doc, 'div', 'fp-room-news is-warn', { id: 'room-page-not-lined-up' }, [
        iconEl(doc, 'triangle-alert'),
        h(doc, 'span', 'fp-room-news-lines', {}, [h(doc, 'span', '', {}, [notLinedUpNews(view.placeName)])]),
        lineUp,
      ]))
    }
    parts.push(plan)
    const look = keyed(fpButton(doc, { label: ROOM_COPY.lookAround, kind: 'primary', block: true, onClick: () => handlers.lookAround() }), 'look')
    look.id = 'room-page-look'
    if (!model.newest) look.disabled = true
    const again = keyed(fpButton(doc, { label: ROOM_COPY.scanAgain, kind: 'secondary', icon: 'footprints', block: true, onClick: () => handlers.scanAgain() }), 'again')
    again.id = 'room-page-scan-again'
    parts.push(h(doc, 'div', 'fp-room-acts', {}, [look, ...(view.canEdit ? [again] : [])]))
    return parts
  }

  const thingRows = (): HTMLElement[] => {
    const things = view.model.things
    if (!things) {
      if (!view.thingsLoading || view.offline) return []
      return [section(doc, ROOM_COPY.things), h(doc, 'p', 'fp-t-secondary fp-room-loading', { id: 'room-page-things-loading' }, [ROOM_COPY.thingsLoading])]
    }
    const parts: HTMLElement[] = []
    // Add a thing ends the list, so a room with nothing found yet still has the way to add one.
    const canAdd = view.canEdit && view.model.newest !== null
    if (things.sure.length || canAdd) {
      const shown = showAll ? things.sure : things.sure.slice(0, ROOM_THINGS_SHOWN)
      const rows = shown.map((thing) => fpRow(doc, {
        title: thingTitle(thing.label),
        ...(thing.description ? { secondary: thing.description } : {}),
        thumb: photoThumb(thing),
      }))
      if (!showAll && things.sure.length > ROOM_THINGS_SHOWN) {
        const all = keyed(fpRow(doc, { title: showAllThings(things.sure.length), trailing: { kind: 'chevron' }, onClick: () => {
          showAll = true
          draw()
        } }), 'show-all')
        all.id = 'room-page-show-all'
        rows.push(all)
      }
      if (canAdd) {
        const add = keyed(fpRow(doc, { title: ROOM_COPY.addThing, icon: 'plus', trailing: { kind: 'chevron' }, onClick: () => handlers.addThing() }), 'add-thing')
        add.id = 'room-page-add-thing'
        rows.push(add)
      }
      const list = fpList(doc, rows, ROOM_COPY.things)
      list.id = 'room-page-things'
      parts.push(section(doc, ROOM_COPY.things), list)
    }
    const check = [...things.unsure.map((thing) => unsureRow(thing)), ...things.notFound.map((thing) => notFoundRow(thing))]
    if (check.length) {
      const list = fpList(doc, check, ROOM_COPY.checkThese)
      list.id = 'room-page-check'
      parts.push(section(doc, ROOM_COPY.checkThese), list)
    }
    return parts
  }

  const answers = (thing: RoomThing, yes: boolean): HTMLElement => {
    const key = `thing:${thing.id}`
    const buttons: HTMLButtonElement[] = []
    if (yes) buttons.push(smallButton(doc, ROOM_COPY.yes, () => { void run(key, () => handlers.answer(thing, { kind: 'yes' })) }))
    buttons.push(smallButton(doc, ROOM_COPY.rename, () => {
      openTextSheet(doc, {
        title: ROOM_COPY.rename,
        label: ROOM_COPY.name,
        value: thingTitle(thing.label),
        action: ROOM_COPY.save,
        missing: ROOM_COPY.noName,
        id: 'room-page-thing-name',
        save: async (label) => {
          busy.add(key)
          const words = await handlers.answer(thing, { kind: 'rename', label })
          busy.delete(key)
          if (page.open) draw()
          return words
        },
      })
    }))
    buttons.push(smallButton(doc, ROOM_COPY.remove, () => { void run(key, () => handlers.answer(thing, { kind: 'remove' })) }))
    if (busy.has(key) || !thing.objectId || !view.canEdit) for (const button of buttons) button.disabled = true
    return h(doc, 'span', 'fp-walk-ask fp-room-answers', {}, buttons)
  }

  const unsureRow = (thing: RoomThing): HTMLElement => {
    const row = fpRow(doc, {
      title: isThisA(thing.label),
      thumb: photoThumb(thing),
      pills: [fpPill(doc, { label: notSureLine(thing.confidence ?? 0), kind: 'warning', icon: 'circle-help' })],
    })
    row.classList.add('is-check', 'is-top')
    row.setAttribute('data-thing', thing.id)
    row.querySelector('.fp-row-main')?.append(answers(thing, true))
    return row
  }

  const notFoundRow = (thing: RoomThing): HTMLElement => {
    const row = fpRow(doc, { title: thingTitle(thing.label), secondary: ROOM_COPY.notFound, thumb: photoThumb(thing) })
    row.classList.add('is-top')
    row.setAttribute('data-thing', thing.id)
    const place = smallButton(doc, ROOM_COPY.placeIt, () => handlers.placeIt(thing))
    if (!thing.objectId || !thing.filename || !view.canEdit || view.model.newest === null) place.disabled = true
    row.querySelector('.fp-row-main')?.append(h(doc, 'span', 'fp-walk-ask fp-room-answers', {}, [place]))
    return row
  }

  const makeRows = (): HTMLElement[] => {
    const make = view.model.make
    if (!make || view.offline) return []
    const rows = make.map((row) => {
      const words = MAKE_COPY[row.kind]
      const key = `make:${row.kind}`
      let trailing: HTMLElement | null = null
      let reason: { icon: LucideName, text: string } | null = null
      if (row.state === 'building' || busy.has(key)) trailing = fpPill(doc, { label: ROOM_COPY.building, kind: 'info' })
      else if (row.state === 'ready') {
        trailing = h(doc, 'span', 'fp-room-made', {}, [
          fpPill(doc, { label: ROOM_COPY.ready, kind: 'success' }),
          smallButton(doc, ROOM_COPY.open, () => handlers.openMade(row)),
        ])
      } else if (row.state === 'make' && view.canEdit) {
        trailing = smallButton(doc, ROOM_COPY.makeIt, () => { void run(key, () => handlers.make(row)) })
      } else if (row.state === 'needs-model') reason = { icon: 'clock', text: ROOM_COPY.needsModel }
      else if (row.state === 'not-here') reason = { icon: 'circle-slash', text: notOnServer(view.serverName) }
      const element = h(doc, 'div', `fp-row no-lead fp-room-make${reason ? ' is-unavailable' : ''}`, { 'data-make': row.kind, id: `room-page-make-${row.kind}` }, [
        h(doc, 'span', 'fp-row-main', {}, [
          h(doc, 'span', 'fp-row-title', {}, [words.title]),
          h(doc, 'span', 'fp-row-meta', {}, [words.meta]),
          reason ? h(doc, 'span', 'fp-row-reason fp-room-reason', {}, [iconEl(doc, reason.icon, 16), reason.text]) : null,
        ]),
        trailing,
      ])
      return element
    })
    const list = fpList(doc, rows, ROOM_COPY.makeMore)
    list.id = 'room-page-make'
    return [section(doc, ROOM_COPY.makeMore), list]
  }

  const scanRows = (): HTMLElement[] => {
    const scans = view.model.scans
    if (!scans.length) return []
    const rows = scans.map((scan) => {
      const more = h(doc, 'button', 'fp-bar-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `More for the scan ${scan.capturedAt === null ? '' : scanWhen(scan.capturedAt, view.now)}`.trim() }, [
        iconEl(doc, 'ellipsis'),
        h(doc, 'span', 'fp-walk-more-word', { 'aria-hidden': 'true' }, [ROOM_COPY.more]),
      ])
      more.addEventListener('click', () => {
        openMenu(doc, more, [
          { label: ROOM_COPY.download, icon: 'download', run: () => handlers.download(scan) },
          ...(view.canEdit ? [{ label: ROOM_COPY.deleteScan, icon: 'trash-2' as const, danger: true, separated: true, run: () => { void askDeleteScan(scan) } }] : []),
        ])
      })
      const open = h(doc, 'button', 'fp-btn is-text', { type: 'button' }, [h(doc, 'span', 'fp-btn-label', {}, [ROOM_COPY.open])])
      open.addEventListener('click', () => handlers.openScan(scan.scanId))
      const row = fpRow(doc, {
        title: scan.capturedAt === null ? ROOM_COPY.scans : scanWhen(scan.capturedAt, view.now),
        ...(scanLine(scan.things) ? { secondary: scanLine(scan.things) } : {}),
        trailing: { kind: 'control', element: h(doc, 'span', 'fp-room-scan-acts', {}, [open, more]) },
      })
      row.setAttribute('data-scan', scan.scanId)
      if (busy.has(`scan:${scan.scanId}`)) row.setAttribute('aria-busy', 'true')
      return row
    })
    const list = fpList(doc, rows, ROOM_COPY.scans)
    list.id = 'room-page-scans'
    return [section(doc, ROOM_COPY.scans), list]
  }

  const askDeleteScan = async (scan: RoomScan): Promise<void> => {
    const yes = await confirmSheet(doc, {
      title: ROOM_COPY.deleteScanTitle,
      body: deleteScanBody(scan.things, view.serverName),
      action: ROOM_COPY.deleteScan,
      keep: ROOM_COPY.keepIt,
    })
    if (yes) await run(`scan:${scan.scanId}`, () => handlers.deleteScan(scan))
  }

  const noteRows = (): HTMLElement[] => {
    if (view.offline) return []
    const add = keyed(fpButton(doc, { label: ROOM_COPY.addNote, kind: 'secondary', onClick: () => {
      openTextSheet(doc, {
        title: ROOM_COPY.addNote,
        label: ROOM_COPY.note,
        value: '',
        action: ROOM_COPY.add,
        missing: ROOM_COPY.noNote,
        id: 'room-page-note',
        save: handlers.addNote,
      })
    } }), 'add-note')
    add.id = 'room-page-add-note'
    const notes = view.model.notes
    if (!notes.length) {
      return [section(doc, ROOM_COPY.notes), h(doc, 'div', 'fp-empty fp-room-notes-empty', { id: 'room-page-notes' }, [
        iconEl(doc, 'notebook-pen', 24),
        h(doc, 'p', 'fp-empty-what', {}, [ROOM_COPY.noNotes]),
        h(doc, 'p', 'fp-empty-nudge', {}, [notesNudge(view.placeName)]),
        add,
      ])]
    }
    const list = fpList(doc, notes.map((note) => {
      const at = Date.parse(note.createdAt)
      return fpRow(doc, { title: note.body, ...(Number.isFinite(at) ? { secondary: savedWhen(at, view.now) } : {}) })
    }), ROOM_COPY.notes)
    list.id = 'room-page-notes'
    return [section(doc, ROOM_COPY.notes), list, h(doc, 'div', 'fp-room-note-add', {}, [add])]
  }

  const draw = (): void => {
    heading.textContent = view.model.room.name ?? ''
    redrawKeepingFocus(doc, content, [...head(), ...thingRows(), ...makeRows(), ...scanRows(), ...noteRows()])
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

/** A sheet with one text field and its action: Rename, Add a note. A non-empty answer from `save` is said under the field. */
function openTextSheet(doc: Document, options: {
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
