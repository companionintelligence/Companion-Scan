/**
 * The Room page (A18, docs/factory/29-footprint-redesign/0011-room-page.md): a room after saving, led by its plan, then
 * its things with the unsure ones to check, what else the server can make from it, its scans by date and its notes.
 *
 * A view and its handlers, as Place settings (./place-settings.ts): the page draws what `RoomPageView` says and calls a
 * handler for every change; Home (./home-screen.ts) reads and writes the place. Every id the page sets starts with
 * `room-page-`.
 */
import { needsNewWalk } from '../../project/job-problem.ts'
import { NO_ROOM_ID } from '../../project/home-model.ts'
import type { MakeKind, MakeRow, RoomModel, RoomPhoto, RoomScan, RoomThing } from '../../project/room-model.ts'
import { ROOM_THINGS_SHOWN } from '../../project/room-model.ts'
import { planRoom, stoodSquare, type RoomFloor, type RoomTiles } from '../../project/room-plan.ts'
import type { LucideName } from '../icons.ts'
import type { BackStack } from './back-stack.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { confirmSheet } from './confirm.ts'
import { h, iconEl } from './dom.ts'
import { drawFootprint } from './footprint.ts'
import { HOME_COPY } from './home-copy.ts'
import { openMenu } from './menu.ts'
import { openPage } from './page.ts'
import { fpPill } from './pill.ts'
import { PlanZoom } from './plan-zoom.ts'
import { JOB_PROBLEM_COPY, jobProblemText, SERVER_PROBLEM_COPY } from './problem-copy.ts'
import {
  buildingNews,
  buildingShape,
  cantRead,
  removeRoomBody,
  removeRoomTitle,
  deleteScanBody,
  notesNudge,
  notLinedUpNews,
  notOnServer,
  photoOf,
  ROOM_COPY,
  roomMeta,
  scanLine,
  scanWhen,
  showAllThings,
  signInToRead,
  uploadLines,
  waitingNews,
  planCaptionOf,
} from './room-copy.ts'
import { fpList, fpRow } from './row.ts'
import { keyed, redrawKeepingFocus } from './settings.ts'
import { type SheetHandle } from './sheet.ts'
import { openTextSheet, thingRows as makeThingRows, type ThingAnswer } from './thing-rows.ts'
import { thingTitle } from './walk-copy.ts'
import { savedWhen } from './finish-copy.ts'
import { SHARE_COPY } from './share-copy.ts'

export interface RoomPageView {
  model: RoomModel
  /** The place's name: Back's word and the notes' line. */
  placeName: string
  serverName: string
  /** The place's world couldn't be read: the page shows what it knows by name. `sign-in`: the server asks for one first. */
  offline: boolean | 'sign-in'
  /**
   * The phone is online, so while the page can't read the room its server is away and Try again asks it again, as Home's
   * card's Try again does. Offline the network coming back reads it again.
   */
  canTryAgain: boolean
  /** The inventory is being read. */
  thingsLoading: boolean
  canEdit: boolean
  /** Photos for 3D are on, so a room whose walk sent none is told only to scan again. */
  photosOn: boolean
  now: number
}

export type { ThingAnswer } from './thing-rows.ts'

export interface RoomPageHandlers {
  /** Signs in again at the server, which asks for it before it says what the room holds. */
  signIn(): void
  /** Reads the server again as Home's card's Try again does, then draws the page with what it answers. */
  tryAgain(): Promise<void>
  lookAround(): void
  /** Share Home, opened on this room (A29). */
  share(): void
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
  removeRoom(roomId: string, name: string): Promise<void>
  answer(thing: RoomThing, answer: ThingAnswer): Promise<string | null>
  make(row: MakeRow): Promise<string | null>
  /** Asks to send photos for 3D and turns them on after a yes. */
  turnOnPhotos(): Promise<string | null>
  openMade(row: MakeRow): void
  addNote(body: string): Promise<string | null>
  /** An object URL for a thing's photo, or null when it can't be loaded. */
  loadPhoto(photo: RoomPhoto): Promise<string | null>
  /** The floor a scan saw, for the rough plan, or null when there is none to draw. */
  roomTiles?(filename: string): Promise<RoomFloor | null>
  /** An object URL for the room's photo, its newest scan's first picture, or null when there is none to show (0014). */
  roomPhoto?(scanId: string): Promise<string | null>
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

const smallButton = (doc: Document, label: string, run: () => void): HTMLButtonElement => {
  const button = fpButton(doc, { label, kind: 'secondary', onClick: run })
  button.classList.add('is-small')
  return button
}

function section(doc: Document, title: string): HTMLElement {
  return h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [title])
}

/** Opens the page. `stack` is the scan page's own unless a test gives one. */
export function openRoomPage(doc: Document, initial: RoomPageView, handlers: RoomPageHandlers, stack?: BackStack): RoomPage {
  let view = initial
  let showAll = false
  const busy = new Set<string>()

  const heading = h(doc, 'h1', 'fp-t-title fp-room-title', { id: 'room-page-title' }, [view.model.room.name ?? HOME_COPY.noRoom])
  // A model can be missing or unreadable. Reserve the full grid for an actual footprint.
  const plan = h(doc, 'div', 'fp-plan is-empty fp-room-plan', { id: 'room-page-plan' })
  const planStatus = h(doc, 'span', 'fp-room-plan-status', { role: 'status' })
  const placeholder = h(doc, 'div', 'fp-room-plan-empty', {}, [iconEl(doc, 'map'), planStatus])
  const planCaption = h(doc, 'p', 'fp-room-plan-caption', { id: 'room-page-plan-caption', hidden: '' }, [ROOM_COPY.planCaption])
  let tiles: RoomTiles | null = null
  let tilesOf: string | null = null
  let readingPlan = false
  let drawnWidth = 0
  let drawnHeight = 0
  const zoom = new PlanZoom()
  /** Apply the size class before measuring so a loaded plan gets the full frame immediately. */
  const drawPlan = (): void => {
    plan.classList.toggle('is-empty', tiles === null)
    planCaption.hidden = tiles === null
    if (tiles) {
      const width = plan.clientWidth
      const height = plan.clientHeight
      if (!width || !height) return
      drawnWidth = width
      drawnHeight = height
      const room = planRoom(view.model.room.name ?? '', tiles, view.model.onPlan)
      const caption = planCaptionOf(room.measured === true, tiles.shape?.areaM2 ?? null)
      if (planCaption.textContent !== caption) planCaption.textContent = caption
      const { svg, info } = drawFootprint(doc, room, { preset: 'plan', width, height, view: zoom.view })
      zoom.drawn(info.tile)
      const drawing = plan.querySelector<HTMLElement>(':scope > .fp-footprint')
      if (drawing) {
        drawing.replaceChildren(svg)
        return
      }
      const made = h(doc, 'div', 'fp-footprint is-plan', {}, [svg])
      plan.replaceChildren(made)
      zoom.attach(made, drawPlan)
      return
    }
    const message = readingPlan ? ROOM_COPY.planReading : tilesOf === null ? ROOM_COPY.planWaiting : ROOM_COPY.planNone
    if (planStatus.textContent !== message) planStatus.textContent = message
    if (placeholder.parentElement !== plan) plan.replaceChildren(placeholder)
  }
  const win = doc.defaultView
  const resize = win && 'ResizeObserver' in win ? new win.ResizeObserver(() => {
    // Loading the tiles changes the frame height. Don't cancel a pinch that
    // began after the first draw while the size notification was queued.
    if (!tiles || (drawnWidth === plan.clientWidth && drawnHeight === plan.clientHeight)) return
    zoom.reset()
    drawPlan()
  }) : null
  resize?.observe(plan)
  const readTiles = (scan: RoomScan | null): void => {
    // The plan is of a walk. A video, photos or a tripod gives a shape with no floor walked (0014).
    const filename = scan?.built && scan.upload === null ? scan.filename : null
    if (tilesOf === filename) return
    if (view.offline && filename !== null) return
    tilesOf = filename
    tiles = null
    zoom.reset()
    readingPlan = filename !== null
    if (filename === null) return
    void (handlers.roomTiles?.(filename) ?? Promise.resolve(null)).catch(() => null).then((read) => {
      if (tilesOf !== filename || !page.open) return
      readingPlan = false
      tiles = read && stoodSquare([read])[0]!
      drawPlan()
    })
  }
  const content = h(doc, 'div', 'fp-room-body')
  // A room whose size isn't measured has its photo where the plan goes (A28, 0014): the newest scan's first picture.
  const photoImage = h(doc, 'img', '', { alt: '', hidden: '' }) as HTMLImageElement
  const photo = h(doc, 'figure', 'fp-room-photo', { id: 'room-page-photo' }, [photoImage])
  let photoFor: string | null = null
  let photoUrl: string | null = null
  const dropPhoto = (): void => {
    if (photoUrl) URL.revokeObjectURL(photoUrl)
    photoUrl = null
    photoImage.hidden = true
    photoImage.removeAttribute('src')
  }
  const drawPhoto = (scanId: string): void => {
    photoImage.alt = photoOf(view.model.room.name)
    if (photoFor === scanId) return
    photoFor = scanId
    dropPhoto()
    photo.hidden = false
    void (handlers.roomPhoto?.(scanId) ?? Promise.resolve(null)).then((url) => {
      if (photoFor !== scanId || !page.open) {
        if (url) URL.revokeObjectURL(url)
        return
      }
      photoUrl = url
      // With no picture to show, the line under it says what the room has.
      photo.hidden = url === null
      photoImage.hidden = url === null
      if (url) photoImage.src = url
    })
  }
  let moreButton: HTMLElement | null = null
  const page = openPage(doc, {
    heading,
    back: { label: view.placeName },
    actions: [
      { icon: 'share-2', label: SHARE_COPY.share, onClick: () => handlers.share() },
      { icon: 'ellipsis', label: ROOM_COPY.more, menu: true, onClick: () => openMore() },
    ],
    className: 'fp-room-page',
    body: [heading, content],
    pinned: [h(doc, 'span', '')],
    onClose: () => {
      resize?.disconnect()
      checkRows.dispose()
      photoFor = null
      dropPhoto()
      handlers.closed?.()
    },
  }, stack)
  page.element.id = 'room-page'
  const pinned = page.element.querySelector('.fp-pinned') as HTMLElement
  moreButton = page.element.querySelector<HTMLElement>('.fp-topbar [aria-haspopup="menu"]')
  if (moreButton) moreButton.id = 'room-page-more'
  const shareButton = moreButton?.previousElementSibling
  if (shareButton) {
    shareButton.id = 'room-page-share'
    shareButton.setAttribute('aria-haspopup', 'dialog')
  }

  const openMore = (): void => {
    if (!moreButton) return
    const lead = view.model.lead
    const editable = view.canEdit && view.model.room.id !== NO_ROOM_ID
    const items = [
      ...(editable ? [{ label: ROOM_COPY.rename, icon: 'pencil' as const, run: () => { openRenameSheet() } }] : []),
      ...(lead?.file ? [{ label: ROOM_COPY.download, icon: 'download' as const, run: () => handlers.download(lead) }] : []),
      ...(editable ? [{ label: ROOM_COPY.removeRoom, icon: 'trash-2' as const, danger: true, separated: true, run: () => { void askRemoveRoom() } }] : []),
    ]
    if (items.length) openMenu(doc, moreButton, items)
  }

  const askRemoveRoom = async (): Promise<void> => {
    const { id, name } = view.model.room
    if (id === NO_ROOM_ID || !name) return
    const yes = await confirmSheet(doc, {
      title: removeRoomTitle(name),
      body: removeRoomBody(view.placeName),
      action: ROOM_COPY.removeRoom,
      keep: ROOM_COPY.keepIt,
    })
    if (yes && page.open) await handlers.removeRoom(id, name)
  }

  const openRenameSheet = (): SheetHandle => openTextSheet(doc, {
    title: ROOM_COPY.rename,
    label: ROOM_COPY.roomName,
    value: view.model.room.name ?? HOME_COPY.noRoom,
    action: ROOM_COPY.save,
    missing: ROOM_COPY.noName,
    id: 'room-page-rename',
    save: handlers.rename,
  })


  const run = async (key: string, work: () => Promise<string | null>): Promise<void> => {
    if (busy.has(key)) return
    busy.add(key)
    draw()
    const words = await work()
    busy.delete(key)
    if (words) handlers.problem(words)
    if (page.open) draw()
  }
  const checkRows = makeThingRows(doc, {
    loadPhoto: (photo) => handlers.loadPhoto(photo),
    answer: (thing, answer) => handlers.answer(thing, answer),
    placeIt: (thing) => handlers.placeIt(thing),
    canEdit: () => view.canEdit,
    canPlace: () => view.model.lead !== null,
    // Place it opens the 3D view, which reads the room from the server: offline or signed out it is left out, as Add a
    // thing is.
    hidePlace: () => view.offline !== false,
    run,
    busy,
    redraw: () => draw(),
    isOpen: () => page.open,
  })
  const photoThumb = checkRows.thumb
  const unsureRow = checkRows.unsureRow
  const notFoundRow = checkRows.notFoundRow

  const head = (): HTMLElement[] => {
    const { model } = view
    const parts: HTMLElement[] = []
    // A room made from pictures has no things to count and nothing to line it up by until its size is known.
    const meta = roomMeta(model.room.scannedAt, model.fromPictures && !model.room.things ? null : model.room.things, view.now)
    // A room that isn't lined up says so in its notice, beside the button that settles it.
    const pill = view.offline || model.shapeOnly ? null : model.lineUp === 'lined-up'
      ? fpPill(doc, { label: ROOM_COPY.linedUp, kind: 'success' })
      : model.lineUp === 'by-hand'
        ? fpPill(doc, { label: ROOM_COPY.placedByHand, kind: 'info' })
        : null
    if (pill) pill.id = 'room-page-pill'
    parts.push(h(doc, 'div', 'fp-room-meta', {}, [
      meta ? h(doc, 'p', 'fp-t-secondary fp-room-meta-line', { id: 'room-page-meta' }, [meta]) : null,
      pill,
    ]))
    const news: HTMLElement[] = []
    if (model.room.building) news.push(h(doc, 'span', '', {}, [model.buildingShape ? buildingShape(view.serverName) : buildingNews(view.serverName)]))
    if (model.room.waiting > 0) news.push(h(doc, 'span', '', {}, [waitingNews(view.serverName)]))
    if (view.offline === true) news.push(h(doc, 'span', '', {}, [cantRead(view.serverName, model.things !== null)]))
    if (news.length) {
      parts.push(h(doc, 'p', 'fp-room-news', { id: 'room-page-news', role: 'status' }, [
        iconEl(doc, 'info'),
        h(doc, 'span', 'fp-room-news-lines', {}, news),
        view.offline === true && view.canTryAgain ? tryAgain() : null,
      ]))
    }
    /** A warning with the button that settles it, or only the words while that button can't work. */
    const warn = (id: string, words: string, button: { id: string, label: string, run: () => void } | null): void => {
      let act: HTMLElement | null = null
      if (button) {
        act = keyed(smallButton(doc, button.label, button.run), button.id)
        act.id = `room-page-${button.id}`
      }
      parts.push(h(doc, 'div', 'fp-room-news is-warn', { id: `room-page-${id}` }, [
        iconEl(doc, 'triangle-alert'),
        h(doc, 'span', 'fp-room-news-lines', {}, [h(doc, 'span', '', {}, [words])]),
        ...(act ? [act] : []),
      ]))
    }
    if (view.offline === 'sign-in') {
      warn('signed-out', signInToRead(view.serverName, model.things !== null), { id: 'sign-in', label: SERVER_PROBLEM_COPY.signIn, run: () => handlers.signIn() })
    }
    if (model.lineUpNews && !model.shapeOnly) {
      // Line up is the 3D view's Edit tab: offline or signed out the line stays and the button waits for the room.
      warn('not-lined-up', notLinedUpNews(view.placeName),
        view.offline ? null : { id: 'line-up', label: ROOM_COPY.lineUp, run: () => handlers.lineUp() })
    }
    if (model.shapeOnly && model.lead) {
      drawPhoto(model.lead.scanId)
      parts.push(photo, h(doc, 'p', 'fp-room-photo-caption', { id: 'room-page-shape-only' }, [ROOM_COPY.shapeOnly]))
    } else parts.push(plan, planCaption)
    const look = keyed(fpButton(doc, { label: ROOM_COPY.lookAround, icon: 'orbit', kind: 'primary', block: true, onClick: () => handlers.lookAround() }), 'look')
    look.id = 'room-page-look'
    if (!model.lead) look.disabled = true
    // Scan again is at the foot of a room made from pictures: a walk is what names its things. Offline there is no Look
    // around in 3D, as on Home: the 3D view reads the room from the server.
    const acts = [...(hasShape() && !view.offline ? [look] : []), ...(view.canEdit && !model.fromPictures ? [scanAgain('secondary')] : [])]
    if (acts.length) parts.push(h(doc, 'div', 'fp-room-acts', {}, acts))
    return parts
  }

  const scanAgain = (kind: 'primary' | 'secondary'): HTMLElement => {
    const again = keyed(fpButton(doc, { label: ROOM_COPY.scanAgain, kind, icon: 'footprints', block: true, onClick: () => handlers.scanAgain() }), 'again')
    again.id = 'room-page-scan-again'
    return again
  }
  /** The can't-reach line's Try again: Home's, so the ways into the 3D view come back once the server answers. */
  const tryAgain = (): HTMLButtonElement => {
    const button = keyed(smallButton(doc, SERVER_PROBLEM_COPY.tryAgain, () => {
      void run('try-again', async () => {
        // A read that throws leaves the page as it was, with Try again to press again.
        await handlers.tryAgain().catch((error: unknown) => { console.warn('[room-page] Try again failed', error) })
        return null
      })
    }), 'try-again')
    button.id = 'room-page-try-again'
    if (busy.has('try-again')) setButtonBusy(doc, button, SERVER_PROBLEM_COPY.trying)
    return button
  }
  /** Whether the room has something to look at in 3D: one made from pictures has nothing until its shape is built. */
  const hasShape = (): boolean => !view.model.fromPictures || view.model.lead?.built === true

  const thingRows = (): HTMLElement[] => {
    const things = view.model.things
    if (!things) {
      if (!view.thingsLoading || view.offline) return []
      return [section(doc, ROOM_COPY.things), h(doc, 'p', 'fp-t-secondary fp-room-loading', { id: 'room-page-things-loading' }, [ROOM_COPY.thingsLoading])]
    }
    const parts: HTMLElement[] = []
    if (view.model.fromPictures && !things.sure.length && !things.unsure.length && !things.notFound.length) {
      return [section(doc, ROOM_COPY.things), h(doc, 'div', 'fp-empty', { id: 'room-page-no-things' }, [
        h(doc, 'p', 'fp-empty-what', {}, [ROOM_COPY.noThings]),
        h(doc, 'p', 'fp-empty-nudge', {}, [ROOM_COPY.onlyNamedLive]),
      ])]
    }
    // Add a thing ends the list, so a room with nothing found yet still has the way to add one. It opens the 3D view, so
    // not offline.
    const canAdd = view.canEdit && view.model.lead !== null && !view.offline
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




  /** Rows whose Details is open: kept, because the page is drawn again while a job runs. */
  const detailsOpen = new Set<MakeKind>()

  /** A job that didn't build (A33c): the state beside the name, why and what to do, then the tool's message in Details. */
  const failedRow = (row: MakeRow, title: string): HTMLElement => {
    // Scan again is for a walk: what came from a video or photos has none to do over.
    const reason = needsNewWalk(row.problem?.reason) && view.model.fromPictures ? 'failed' : row.problem?.reason ?? 'failed'
    const message = row.problem?.message ?? null
    const acts: HTMLElement[] = []
    if (view.canEdit) {
      if (needsNewWalk(reason)) {
        const again = fpButton(doc, { label: JOB_PROBLEM_COPY.scanAgain, kind: 'secondary', icon: 'footprints', onClick: () => handlers.scanAgain() })
        again.classList.add('is-small')
        acts.push(keyed(again, `make:${row.kind}:again`))
      } else acts.push(keyed(smallButton(doc, JOB_PROBLEM_COPY.tryAgain, () => { void run(`make:${row.kind}`, () => handlers.make(row)) }), `make:${row.kind}:again`))
    }
    const said = message === null ? null : h(doc, 'p', 'fp-room-tool', { id: `room-page-tool-${row.kind}` }, [message])
    if (said) {
      said.hidden = !detailsOpen.has(row.kind)
      const details = fpButton(doc, { label: JOB_PROBLEM_COPY.details, kind: 'text' })
      details.classList.add('fp-error-details')
      details.append(iconEl(doc, 'chevron-down', 18))
      details.setAttribute('aria-controls', said.id)
      details.setAttribute('aria-expanded', String(!said.hidden))
      details.addEventListener('click', () => {
        said.hidden = !said.hidden
        details.setAttribute('aria-expanded', String(!said.hidden))
        if (said.hidden) detailsOpen.delete(row.kind)
        else detailsOpen.add(row.kind)
      })
      acts.push(keyed(details, `make:${row.kind}:details`))
    }
    return h(doc, 'div', 'fp-row no-lead fp-room-make is-top is-failed', { 'data-make': row.kind, id: `room-page-make-${row.kind}` }, [
      h(doc, 'div', 'fp-row-main', {}, [
        h(doc, 'div', 'fp-room-failed-head', {}, [
          h(doc, 'span', 'fp-row-title', {}, [title]),
          fpPill(doc, { label: JOB_PROBLEM_COPY.didntBuild, kind: 'danger', icon: 'circle-x' }),
        ]),
        h(doc, 'p', 'fp-room-why', {}, [jobProblemText(row.kind, reason, view.serverName)]),
        acts.length ? h(doc, 'div', 'fp-error-actions', {}, acts) : null,
        said,
      ]),
    ])
  }

  /** The walk sent no photos for 3D, so the 3D model and photo-real 3D wait for one that does. */
  const noPhotosLine = (): HTMLElement => {
    const words = h(doc, 'span', 'fp-room-news-lines', {}, [view.photosOn ? ROOM_COPY.noPhotosButOn : ROOM_COPY.noPhotos])
    const turnOn = view.photosOn ? null : keyed(smallButton(doc, ROOM_COPY.turnOn, () => { void run('photos', () => handlers.turnOnPhotos()) }), 'photos')
    if (turnOn) turnOn.id = 'room-page-turn-on-photos'
    return h(doc, 'div', 'fp-room-news is-warn', { id: 'room-page-no-photos', role: 'status' }, [iconEl(doc, 'triangle-alert'), words, turnOn])
  }

  const makeRows = (): HTMLElement[] => {
    const make = view.model.make
    if (!make || view.offline || !hasShape()) return []
    const rows = make.map((row) => {
      const words = MAKE_COPY[row.kind]
      const key = `make:${row.kind}`
      let trailing: HTMLElement | null = null
      let reason: { icon: LucideName, text: string } | null = null
      if (row.state === 'failed' && !busy.has(key)) return failedRow(row, words.title)
      if (row.state === 'building' || busy.has(key)) trailing = fpPill(doc, { label: ROOM_COPY.building, kind: 'info' })
      else if (row.state === 'ready') {
        trailing = h(doc, 'span', 'fp-room-made', {}, [
          fpPill(doc, { label: ROOM_COPY.ready, kind: 'success' }),
          smallButton(doc, ROOM_COPY.open, () => handlers.openMade(row)),
        ])
      } else if (row.state === 'make' && view.canEdit) {
        trailing = smallButton(doc, row.soon ? ROOM_COPY.makeNow : ROOM_COPY.makeIt, () => { void run(key, () => handlers.make(row)) })
      } else if (row.state === 'needs-model') reason = { icon: 'clock', text: ROOM_COPY.needsModel }
      else if (row.state === 'not-here') reason = { icon: 'circle-slash', text: notOnServer(view.serverName) }
      const element = h(doc, 'div', `fp-row no-lead fp-room-make${reason || row.state === 'needs-photos' ? ' is-unavailable' : ''}`, { 'data-make': row.kind, id: `room-page-make-${row.kind}` }, [
        h(doc, 'span', 'fp-row-main', {}, [
          h(doc, 'span', 'fp-row-title', {}, [words.title]),
          h(doc, 'span', 'fp-row-meta', {}, [row.soon ? ROOM_COPY.makesItself : words.meta]),
          reason ? h(doc, 'span', 'fp-row-reason fp-room-reason', {}, [iconEl(doc, reason.icon, 16), reason.text]) : null,
        ]),
        trailing,
      ])
      return element
    })
    const list = fpList(doc, rows, ROOM_COPY.makeMore)
    list.id = 'room-page-make'
    return [section(doc, ROOM_COPY.makeMore), ...(view.model.noPhotos && view.canEdit ? [noPhotosLine()] : []), list]
  }

  const scanRows = (): HTMLElement[] => {
    const scans = view.model.scans
    if (!scans.length) return []
    const rows = scans.map((scan) => {
      const when = scan.capturedAt === null ? null : scanWhen(scan.capturedAt, view.now)
      const more = h(doc, 'button', 'fp-bar-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `More for the scan ${scan.name ?? when ?? ''}`.trim() }, [
        iconEl(doc, 'ellipsis'),
        h(doc, 'span', 'fp-walk-more-word', { 'aria-hidden': 'true' }, [ROOM_COPY.more]),
      ])
      const items = [
        ...(scan.file ? [{ label: ROOM_COPY.download, icon: 'download' as const, run: () => handlers.download(scan) }] : []),
        ...(view.canEdit ? [{ label: ROOM_COPY.deleteScan, icon: 'trash-2' as const, danger: true, separated: true, run: () => { void askDeleteScan(scan) } }] : []),
      ]
      // Someone who can only look has nothing in it until the scan has a file to download, as the room's More.
      more.hidden = items.length === 0
      more.addEventListener('click', () => {
        if (items.length) openMenu(doc, more, items)
      })
      const open = h(doc, 'button', 'fp-btn is-text', { type: 'button' }, [h(doc, 'span', 'fp-btn-label', {}, [ROOM_COPY.open])])
      open.addEventListener('click', () => handlers.openScan(scan.scanId))
      const lines = scan.upload ? uploadLines(scan.upload.from, scan.upload.pictures, scan.upload.droppedBlurry) : [scanLine(scan.things)].filter(Boolean)
      // A scan with a name of its own goes by it, with when it was made in front of its first line, as the editor's Scans list has it.
      if (scan.name && when) lines[0] = lines[0] ? `${when}. ${lines[0]}` : `${when}.`
      const row = fpRow(doc, {
        title: scan.name ?? when ?? ROOM_COPY.scans,
        ...(lines[0] ? { secondary: lines[0] } : {}),
        // Open is the 3D view on the scan, which reads it from the server.
        trailing: { kind: 'control', element: h(doc, 'span', 'fp-room-scan-acts', {}, [...(scan.built && !view.offline ? [open] : []), more]) },
      })
      for (const line of lines.slice(1)) row.querySelector('.fp-row-main')?.append(h(doc, 'span', 'fp-row-meta', {}, [line]))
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
      body: deleteScanBody(scan.filename, scan.things, view.serverName),
      action: ROOM_COPY.deleteScan,
      keep: ROOM_COPY.keepIt,
    })
    if (yes && page.open) await run(`scan:${scan.scanId}`, () => handlers.deleteScan(scan))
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
    heading.textContent = view.model.room.name ?? HOME_COPY.noRoom
    if (moreButton) moreButton.hidden = !(view.canEdit && view.model.room.id !== NO_ROOM_ID) && !view.model.lead?.file
    redrawKeepingFocus(doc, content, [...head(), ...thingRows(), ...makeRows(), ...scanRows(), ...noteRows()])
    if (!view.model.shapeOnly) {
      readTiles(view.model.lead)
      drawPlan()
    }
    const foot = view.model.fromPictures && view.canEdit ? [scanAgain('primary')] : []
    pinned.hidden = foot.length === 0
    redrawKeepingFocus(doc, pinned, foot)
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
