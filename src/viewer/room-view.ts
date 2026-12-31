/**
 * The phone's 3D view of one room (wave 29's 0012, the design's A19 to A22): a top bar back to the room, four tools
 * (Plan, Measure, Show, Recenter), the compass and the scale bar, Show's sheet, Measure's plate, Plan's drawing and a
 * thing's sheet. It draws only the chrome. What is drawn in 3D, measured and saved is the editor's
 * (`src/viewer/viewer.ts`), which hands it a {@link RoomViewHost} of closures. Ticket 0012
 * (docs/factory/29-footprint-redesign/0012-3d-view.md) pins what each part does.
 */
import { backStack, type BackStack, type LayerHandle } from '../ui/fp/back-stack.ts'
import { fpButton } from '../ui/fp/button.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { drawFootprint, drawPlacePlan as placePlanSvg, type FootprintRoom, type PlacedRoom } from '../ui/fp/footprint.ts'
import { PlanZoom } from '../ui/fp/plan-zoom.ts'
import { photoOf, ROOM_COPY } from '../ui/fp/room-copy.ts'
import { fpSegmented } from '../ui/fp/segmented.ts'
import { openSheet, type SheetHandle } from '../ui/fp/sheet.ts'
import { fpSwitch } from '../ui/fp/switch.ts'
import { SHARE_COPY } from '../ui/fp/share-copy.ts'
import { showToast, type ToastClock } from '../ui/fp/toast.ts'
import { fpBarButton } from '../ui/fp/topbar.ts'
import { SERVER_PROBLEM_COPY } from '../ui/fp/problem-copy.ts'
import { askThingName } from '../ui/fp/walk-sheets.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import {
  compassAndScale,
  HOME_VIEW_COPY,
  notShown,
  openingPlace,
  openingRoom,
  openRoom,
  placeIn3d,
  roomThings,
  roomDidntOpen,
  thingAdded,
  thingMoved,
  thingRemoved,
  thingsHere,
  thingWhere,
  thisWall,
  VIEW_COPY,
  wallsFrom,
} from '../ui/fp/view-copy.ts'
import type { LucideName } from '../ui/icons.ts'
import type { PhotoCrop } from '../project/room-model.ts'
import { chipWords, STILL_OPENING_MS, thingQuestion, thingRows, viewThingUnsure, type ViewThing } from './room-view-model.ts'

export type ViewMode = 'dots' | 'model' | 'photoReal'
export type ShowLayer = 'things' | 'names' | 'floorTiles' | 'path' | 'photos' | 'surfaces' | 'lidar' | 'floorGrid' | 'map' | 'marks'
type Tool = 'plan' | 'measure' | null

export interface MeasureView {
  kind: 'distance' | 'area'
  points: number
  /** The result in the design's words, once there is one. */
  result: string | null
  missed: boolean
  closed: boolean
}

export interface PlanView {
  room: FootprintRoom
  /** Each wall's length in metres, in `room.walls`' order. Empty when no floor plan is built. */
  wallLengths: readonly number[]
  /** The arrow's degrees clockwise from up and whether it points north or the way the walk started. */
  compass: { deg: number, north: boolean }
  floorPlan: 'ready' | 'none' | 'needs-model'
  /** The room as a map, stood square on the page: what Rough draws, with what it is drawn from under it. */
  map: { room: FootprintRoom, compassDeg: number, caption: string }
}

export interface ThingDetails {
  named: string
  found: string
  position: string | null
  id: string
}

/** A room of Home in 3D (A24): drawn when it is lined up. */
export interface HomeViewRoom {
  id: string
  name: string
  things: number | null
}

/** What Home in 3D (A24, 0013) adds to the view: the place's rooms, a tapped room's card and the room not lined up. */
export interface HomeViewHost {
  /** The lined-up rooms, in Home's order. */
  rooms(): readonly HomeViewRoom[]
  /** Every thing in the place, or null when not known. */
  things(): number | null
  /** The first room not lined up, in Home's order, or null. */
  notLinedUp(): HomeViewRoom | null
  /** No room is lined up, so they are drawn side by side. */
  apart(): boolean
  /** The room's own 3D view. */
  openRoom(id: string): void
  /** Line up by hand (A26). */
  lineUp(id: string): void
  roomShown(id: string): boolean
  showRoom(id: string, on: boolean): void
  /** The place plan: the lined-up rooms' tiles at one scale. */
  plan(): { rooms: PlacedRoom[] } | null
}

export interface RoomViewHost {
  /** The room's name; Home in 3D's is the place's. */
  roomName(): string
  placeName(): string | null
  serverName(): string
  /** Whether this link may change the place: without it a thing's sheet only says what is known. */
  canEdit(): boolean
  /** Back to the Room page. */
  back(): void
  /** Share (A29, 0015), on this room or, in Home in 3D, on the place. */
  share(): void
  retry(): void
  recenter(): void
  /** Turns the view to north up, or start up. */
  turnUp(): void
  modes(): { model: boolean, photoReal: boolean }
  setMode(mode: ViewMode): void
  layer(key: ShowLayer): boolean
  setLayer(key: ShowLayer, on: boolean): void
  hasLidar(): boolean
  scans(): ReadonlyArray<{ id: string, when: string }>
  shownScan(): string | null
  showScan(id: string | null): void
  measure: {
    start(kind: 'distance' | 'area'): void
    stop(): void
    undo(): void
    clear(): void
    view(): MeasureView
  }
  plan(): PlanView | null
  /**
   * A room whose size isn't measured (A21's no true size, 0014) has its photo where the plan goes: what loads it, as an
   * object URL or null. Null for a room with its true size.
   */
  shapeOnly?(): (() => Promise<string | null>) | null
  makeFloorPlan(): Promise<boolean>
  thing: {
    photo(thing: ViewThing): Promise<string | null>
    details(thing: ViewThing): ThingDetails
    yes(thing: ViewThing): Promise<boolean>
    rename(thing: ViewThing, name: string): Promise<boolean>
    hide(thing: ViewThing): void
    show(thing: ViewThing): void
    remove(thing: ViewThing): void
    undo(): void
    focus(thing: ViewThing): void
    move(thing: ViewThing): void
    moveDone(): Promise<boolean>
    moveCancel(): void
    notes(thing: ViewThing): string
    saveNotes(thing: ViewThing, text: string): Promise<boolean>
  }
  /** Placing a thing whose spot wasn't found, or a new one: the next tap on the room places it. */
  place: {
    begin(): void
    cancel(): void
  }
  /** Home in 3D: the view is of the whole place. */
  home?: HomeViewHost
}

/** A thing's photo for the plate: an object URL and where it sits in the plate's square. */
export interface PlacingPhoto {
  url: string
  crop: PhotoCrop
}

export interface PlacingIntent {
  name: string | null
  /** Place it: the thing's photo, still loading; null for Add a thing. */
  photo: Promise<PlacingPhoto | null> | null
}

export interface RoomView {
  readonly element: HTMLElement
  /** The world and the room's scans are loading. */
  loading(on: boolean): void
  /** The place has been read, so the room's name is known: Back, the opening line and the failure say it. */
  named(): void
  /**
   * Nothing of the room could be drawn: today's sentence for why goes under Details. Where the server asks for a sign-in,
   * the sentence says so, and it is shown with `signIn` as the one thing to do.
   */
  failed(detail: string, signIn?: () => void): void
  /** The room is drawn. */
  ready(): void
  /** How far down from the top the bar reaches, and up from the bottom the cards and tools do, in CSS pixels. */
  cover(): { top: number, bottom: number }
  openThing(thing: ViewThing): void
  /** A count bubble was tapped: its things in a list, each opening as its own dot would. */
  openThings(things: ReadonlyArray<{ thing: ViewThing, open: () => void }>): void
  /** A measure tap landed (or missed). */
  measured(): void
  /** The camera moved: the compass needle's angle, whether north is known and the scale bar's words. */
  frame(needleRad: number, northKnown: boolean, scale: string): void
  /** The person dragged or pinched: the first-time hint goes. */
  touched(): void
  /** Starts placing: the plate over the tool bar until a tap or Cancel. */
  placing(intent: PlacingIntent): void
  /** The tap placed it (or the What is it? sheet was closed). */
  placed(name: string | null): void
  /** Whether a placing plate is up, so a tap goes to the Add tool. */
  readonly isPlacing: boolean
  /** Whether a thing is being moved: a tap then opens nothing else. */
  readonly isMoving: boolean
  readonly mode: ViewMode
  /** Home in 3D: the layer the rooms' name plates are drawn in, over the stage. */
  readonly roomsLayer: HTMLElement
  /** Home in 3D: a room was tapped (on its plate or its dots), or null for none. */
  picked(id: string | null): void
}

export interface RoomViewOptions {
  hintSeen: () => boolean
  markHintSeen: () => void
  now?: () => number
  stack?: BackStack
  /** The Undo toasts' clock; a test's stand-in. */
  toastClock?: ToastClock
}

const TOOLS: ReadonlyArray<{ key: 'plan' | 'measure' | 'show' | 'recenter', icon: LucideName, label: string }> = [
  { key: 'plan', icon: 'map', label: VIEW_COPY.plan },
  { key: 'measure', icon: 'ruler', label: VIEW_COPY.measure },
  { key: 'show', icon: 'layers', label: VIEW_COPY.show },
  { key: 'recenter', icon: 'locate-fixed', label: VIEW_COPY.recenter },
]

const MODE_WORD: Record<ViewMode, string> = { dots: VIEW_COPY.dots, model: VIEW_COPY.model, photoReal: VIEW_COPY.photoReal }

/** The index of the floor plan wall nearest a tap, within `slack` px on screen, or null. */
function nearestWall(drawing: Element, x: number, y: number, slack: number): number | null {
  let best: number | null = null
  let bestGap = slack
  drawing.querySelectorAll('line[data-wall]').forEach((line) => {
    const index = Number(line.getAttribute('data-wall'))
    const svg = (line as SVGLineElement).ownerSVGElement
    const matrix = (line as SVGGraphicsElement).getScreenCTM?.()
    if (!svg || !matrix || !(index >= 0)) return
    const end = (ax: string, ay: string): { x: number, y: number } => {
      const point = svg.createSVGPoint()
      point.x = Number(line.getAttribute(ax))
      point.y = Number(line.getAttribute(ay))
      const screen = point.matrixTransform(matrix)
      return { x: screen.x, y: screen.y }
    }
    const a = end('x1', 'y1')
    const b = end('x2', 'y2')
    const dx = b.x - a.x
    const dy = b.y - a.y
    const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)))
    const gap = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy))
    if (gap <= bestGap) {
      bestGap = gap
      best = index
    }
  })
  return best
}

/** Mounts the view over the editor's stage. */
export function mountRoomView(doc: Document, host: RoomViewHost, options: RoomViewOptions): RoomView {
  const stack = options.stack ?? backStack()
  const now = options.now ?? (() => Date.now())
  let mode: ViewMode = 'dots'
  let tool: Tool = null
  let isReady = false
  let placingIntent: PlacingIntent | null = null
  // The document's own window, so a test's stand-in clock runs the still-opening line.
  const timers: Pick<Window, 'setTimeout' | 'clearTimeout'> = doc.defaultView ?? (globalThis as unknown as Window)
  let stillTimer: number | null = null
  let showSheet: SheetHandle | null = null
  let thingSheet: SheetHandle | null = null

  const root = h(doc, 'div', 'room-view is-opening', { id: 'room-view' })

  // ── Top bar ────────────────────────────────────────────────────────────────
  const backLabel = h(doc, 'span', 'fp-bar-label', { id: 'room-view-back-label' }, [host.roomName() || VIEW_COPY.back])
  const backButton = h(doc, 'button', 'fp-bar-btn is-back', { type: 'button', id: 'room-view-back' }, [iconEl(doc, 'chevron-left'), backLabel])
  backButton.addEventListener('click', () => host.back())
  const modeLabel = h(doc, 'span', 'fp-pill-label', {}, [MODE_WORD[mode]])
  const modePill = h(doc, 'button', 'room-view-mode is-glass', { type: 'button', id: 'room-view-mode', 'aria-haspopup': 'dialog' }, [iconEl(doc, 'layers', 16), modeLabel])
  modePill.addEventListener('click', () => openShow())
  const home = host.home ?? null
  // Home in 3D's bar has its title in the middle (A24); a room's has the pill naming what is drawn (A19).
  const title = h(doc, 'h1', 'room-view-title', { id: 'room-view-title' }, [placeIn3d(host.roomName())])
  const shareButton = fpBarButton(doc, { icon: 'share-2', label: SHARE_COPY.share, onClick: () => host.share() })
  shareButton.id = 'room-view-share'
  shareButton.setAttribute('aria-haspopup', 'dialog')
  const bar = h(doc, 'header', 'room-view-bar', {}, [backButton, h(doc, 'span', 'room-view-spacer'), home ? title : modePill, h(doc, 'span', 'room-view-spacer'), shareButton])
  if (home) root.classList.add('is-home')

  // ── Opening and didn't open ────────────────────────────────────────────────
  const openingText = (): string => (home ? openingPlace(host.roomName(), home.rooms().length, home.things()) : openingRoom(host.roomName()))
  const openingWords = h(doc, 'span', '', {}, [openingText()])
  const openingLine = h(doc, 'p', 'room-view-opening-line', {}, [h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }), openingWords])
  const stillLine = h(doc, 'p', 'room-view-still', { hidden: '' }, [VIEW_COPY.stillOpening])
  const opening = h(doc, 'div', 'room-view-opening', { id: 'room-view-opening', role: 'status', 'aria-live': 'polite' }, [openingLine, stillLine])

  const failDetail = h(doc, 'p', 'room-view-fail-detail', { id: 'room-view-fail-detail', hidden: '' })
  const failedTitle = h(doc, 'p', 'room-view-failed-title', {}, [roomDidntOpen(host.roomName())])
  const detailsButton = h(doc, 'button', 'fp-btn is-text room-view-fail-details', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'room-view-fail-detail' }, [
    h(doc, 'span', 'fp-btn-label', {}, [VIEW_COPY.details]), iconEl(doc, 'chevron-down', 18),
  ])
  detailsButton.addEventListener('click', () => {
    const open = failDetail.hidden
    failDetail.hidden = !open
    detailsButton.setAttribute('aria-expanded', String(open))
  })
  const tryAgain = fpButton(doc, { label: VIEW_COPY.tryAgain, kind: 'primary', onClick: () => {
    failed.hidden = true
    host.retry()
  } })
  let signIn: (() => void) | undefined
  const signInButton = fpButton(doc, { label: SERVER_PROBLEM_COPY.signIn, icon: 'log-in', kind: 'primary', onClick: () => signIn?.() })
  const failedHint = h(doc, 'p', 'room-view-failed-hint', {}, [VIEW_COPY.failedHint])
  const failed = h(doc, 'div', 'room-view-failed is-glass', { id: 'room-view-failed', role: 'alert', hidden: '' }, [
    iconEl(doc, 'circle-alert'),
    h(doc, 'div', 'room-view-failed-text', {}, [
      failedTitle,
      failedHint,
      h(doc, 'div', 'room-view-failed-actions', {}, [tryAgain, signInButton, detailsButton]),
      failDetail,
    ]),
  ])

  // ── The foot: hint, plates, compass and scale, tool bar ────────────────────
  const hint = h(doc, 'div', 'room-view-hint is-glass', { id: 'room-view-hint', role: 'note', hidden: '' }, [h(doc, 'p', '', {}, [VIEW_COPY.hint])])
  const compassNeedle = h(doc, 'span', 'room-view-needle', { 'aria-hidden': 'true' })
  const compassWord = h(doc, 'span', 'room-view-compass-word', { 'aria-hidden': 'true' }, [VIEW_COPY.start])
  const compass = h(doc, 'button', 'room-view-compass is-glass', { type: 'button', id: 'room-view-compass' }, [compassNeedle, compassWord])
  compass.addEventListener('click', () => host.turnUp())
  const scaleBar = h(doc, 'span', 'room-view-scale-bar', { 'aria-hidden': 'true' })
  const scaleWord = h(doc, 'span', 'room-view-scale-word', { id: 'room-view-scale-word', 'aria-hidden': 'true' }, [''])
  const scale = h(doc, 'div', 'room-view-scale is-glass', { id: 'room-view-scale' }, [scaleBar, scaleWord])
  const orient = h(doc, 'div', 'room-view-orient', { id: 'room-view-orient', role: 'img', 'aria-label': '' }, [compass, scale])

  const plate = h(doc, 'div', 'room-view-plate', { id: 'room-view-plate', hidden: '' })
  const live = h(doc, 'div', 'room-view-live', { role: 'status', 'aria-live': 'polite', id: 'room-view-live' })

  // ── Home in 3D's cards (A24): the room not lined up, and the tapped room ────
  const notShownWords = h(doc, 'p', 'room-view-card-text', {}, [''])
  let notShownRoom: HomeViewRoom | null = null
  const lineUpButton = fpButton(doc, { label: HOME_VIEW_COPY.lineUp, kind: 'secondary', onClick: () => { if (notShownRoom) home?.lineUp(notShownRoom.id) } })
  lineUpButton.classList.add('is-small')
  lineUpButton.id = 'room-view-line-up'
  // Left out by the body's `data-may` (public/styles/app.css), which the share route's answer can change after ready().
  lineUpButton.dataset['edit'] = ''
  const notShownCard = h(doc, 'div', 'room-view-card room-view-not-shown is-glass', { id: 'room-view-not-shown', role: 'note', hidden: '' }, [notShownWords, lineUpButton])
  const roomCardWords = h(doc, 'p', 'room-view-card-text', { id: 'room-view-room-words' }, [''])
  let pickedRoom: HomeViewRoom | null = null
  const openRoomButton = fpButton(doc, { label: '', kind: 'primary', block: true, onClick: () => { if (pickedRoom) home?.openRoom(pickedRoom.id) } })
  openRoomButton.id = 'room-view-open-room'
  const roomCard = h(doc, 'div', 'room-view-card room-view-room-card is-glass', { id: 'room-view-room-card', role: 'status', 'aria-live': 'polite', hidden: '' }, [roomCardWords, openRoomButton])
  const roomsLayer = h(doc, 'div', 'room-view-rooms', { id: 'room-view-rooms' })
  const foot = h(doc, 'div', 'room-view-foot', {}, [orient, hint, notShownCard, roomCard, plate])

  const toolButtons = new Map<string, HTMLButtonElement>()
  const tools = h(doc, 'nav', 'room-view-tools is-glass', { 'aria-label': 'Tools', id: 'room-view-tools' }, TOOLS.map((item) => {
    const button = h(doc, 'button', 'room-view-tool', { type: 'button', id: `room-view-tool-${item.key}` }, [iconEl(doc, item.icon), h(doc, 'span', '', {}, [item.label])])
    if (item.key === 'show') button.setAttribute('aria-haspopup', 'dialog')
    if (item.key === 'plan' || item.key === 'measure') button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => pressTool(item.key))
    toolButtons.set(item.key, button)
    return button
  }))

  // ── Measure's switch at the top; Plan's stage ──────────────────────────────
  const top = h(doc, 'div', 'room-view-top', { id: 'room-view-top', hidden: '' })
  const planStage = h(doc, 'section', 'room-view-plan', { id: 'room-view-plan', hidden: '', 'aria-label': VIEW_COPY.plan })

  root.append(roomsLayer, bar, top, planStage, opening, failed, foot, tools, live)
  doc.body.classList.add('room-view-on')

  // The view is the bottom layer: with nothing open, Back goes to the room's page.
  const base: LayerHandle = stack.push({ close: () => host.back() })
  void base

  // ── Tools ──────────────────────────────────────────────────────────────────
  function pressTool(key: 'plan' | 'measure' | 'show' | 'recenter'): void {
    if (!isReady) return
    if (key === 'recenter') {
      host.recenter()
      return
    }
    if (key === 'show') {
      openShow()
      return
    }
    setTool(tool === key ? null : key)
  }

  /** The gestures, until the first drag. A card with something to do has the foot to itself. */
  function offerHint(): void {
    if (!options.hintSeen() && !placingIntent && notShownRoom === null) hint.hidden = false
  }

  function setTool(next: Tool): void {
    if (tool === 'measure' && next !== 'measure') host.measure.stop()
    if (placingIntent && next !== null) cancelPlacing()
    if (next !== null) moving?.dismiss()
    tool = next
    for (const key of ['plan', 'measure'] as const) {
      const button = toolButtons.get(key)!
      button.classList.toggle('is-on', tool === key)
      button.setAttribute('aria-pressed', String(tool === key))
    }
    // A tool takes the foot: the first-time hint gives way to it. It comes back with nothing open until the first drag.
    if (tool !== null) hint.hidden = true
    else if (isReady) offerHint()
    top.hidden = tool !== 'measure' && tool !== 'plan'
    planStage.hidden = tool !== 'plan'
    root.classList.toggle('is-planning', tool === 'plan')
    if (tool === 'measure') startMeasure('distance')
    else if (tool === 'plan') drawPlan('rough')
    else {
      top.replaceChildren()
      if (!placingIntent) clearPlate()
    }
  }

  // ── Measure (A20) ──────────────────────────────────────────────────────────
  let measureKind: 'distance' | 'area' = 'distance'
  function startMeasure(kind: 'distance' | 'area'): void {
    measureKind = kind
    host.measure.start(kind)
    top.replaceChildren(fpSegmented(doc, {
      label: VIEW_COPY.measure,
      options: [{ label: VIEW_COPY.distance }, { label: VIEW_COPY.area }],
      selected: kind === 'distance' ? 0 : 1,
      onChange: (index) => {
        host.measure.stop()
        startMeasure(index === 0 ? 'distance' : 'area')
      },
    }))
    renderMeasure()
  }

  function renderMeasure(): void {
    if (tool !== 'measure') return
    const view = host.measure.view()
    const prompt = view.result === null
      ? measureKind === 'distance' ? (view.points === 1 ? VIEW_COPY.tapSecond : VIEW_COPY.tapTwo) : VIEW_COPY.tapCorners
      : null
    const title = h(doc, 'p', 'room-view-plate-title', { id: 'room-view-measure-title' }, [view.missed ? VIEW_COPY.miss : prompt ?? view.result ?? ''])
    const lines: HTMLElement[] = [title]
    if (view.result !== null && !view.missed) {
      lines.push(h(doc, 'p', 'room-view-plate-sub', {}, [mode === 'model' ? VIEW_COPY.onModel : VIEW_COPY.onDots]))
    }
    const undo = fpButton(doc, { label: VIEW_COPY.undoPoint, onClick: () => { host.measure.undo(); renderMeasure() } })
    const clear = fpButton(doc, { label: VIEW_COPY.clear, onClick: () => { host.measure.clear(); renderMeasure() } })
    undo.id = 'room-view-measure-undo'
    clear.id = 'room-view-measure-clear'
    undo.disabled = view.points === 0
    clear.disabled = view.points === 0
    showPlate([...lines, h(doc, 'div', 'room-view-plate-actions', {}, [undo, clear])], 'is-measure')
    if (view.result !== null && !view.missed) live.textContent = view.result
    else if (view.missed) live.textContent = VIEW_COPY.miss
  }

  function showPlate(children: readonly Node[], kind: string): void {
    plate.className = `room-view-plate ${kind}`
    plate.replaceChildren(...children)
    plate.hidden = false
    hint.hidden = true
  }

  function clearPlate(): void {
    plate.hidden = true
    plate.replaceChildren()
  }

  // ── Plan (A21) ─────────────────────────────────────────────────────────────
  const planZoom = new PlanZoom()

  /** A plan that zooms under two fingers: `draw` makes it again for what is looked at. */
  function zoomedPlan(kind: 'plan' | 'place', draw: () => { svg: SVGSVGElement, tile: number }): HTMLElement {
    const drawing = h(doc, 'div', `fp-footprint is-${kind}`)
    const redraw = (): void => {
      const { svg, tile } = draw()
      drawing.replaceChildren(svg)
      planZoom.drawn(tile)
    }
    redraw()
    planZoom.attach(drawing, redraw)
    return drawing
  }

  function drawPlan(which: 'rough' | 'floor', tapped?: number): void {
    if (home) {
      drawPlacePlan()
      return
    }
    const loadPhoto = host.shapeOnly?.() ?? null
    if (loadPhoto) {
      drawRoomPhoto(loadPhoto)
      return
    }
    const view = host.plan()
    top.replaceChildren(fpSegmented(doc, {
      label: VIEW_COPY.plan,
      options: [{ label: VIEW_COPY.roughPlan }, { label: VIEW_COPY.floorPlan }],
      selected: which === 'rough' ? 0 : 1,
      onChange: (index) => drawPlan(index === 0 ? 'rough' : 'floor'),
    }))
    planStage.replaceChildren()
    // A tapped wall is drawn where the plan was being looked at. Anything else starts from the whole plan.
    if (tapped === undefined) planZoom.reset()
    if (!view) {
      planStage.append(h(doc, 'p', 'room-view-plan-caption', {}, [VIEW_COPY.planNotBuilt]))
      return
    }
    const width = Math.max(200, Math.min(planStage.clientWidth || doc.documentElement.clientWidth || 411, 520) - 32)
    if (which === 'rough') {
      planStage.append(
        h(doc, 'div', 'room-view-plan-drawing', { id: 'room-view-plan-rough' }, [zoomedPlan('plan', () => {
          const { svg, info } = drawFootprint(doc, view.map.room, {
            preset: 'plan', state: 'ready', width, height: Math.round(width * 0.9), names: 8, scale: true, scaleAt: 'bottom',
            compass: view.map.compassDeg, compassStart: !view.compass.north, view: planZoom.view,
          })
          return { svg, tile: info.tile }
        })]),
        h(doc, 'p', 'room-view-plan-caption', {}, [view.map.caption]),
      )
      return
    }
    if (view.floorPlan !== 'ready' || !view.room.walls?.length) {
      const make = fpButton(doc, { label: VIEW_COPY.makeFloorPlan, onClick: () => {
        make.disabled = true
        void host.makeFloorPlan().then((ok) => { if (!ok) make.disabled = false })
      } })
      make.id = 'room-view-make-floor-plan'
      planStage.append(h(doc, 'div', 'room-view-plan-empty', { id: 'room-view-plan-none' }, [
        h(doc, 'p', 'room-view-plan-title', {}, [VIEW_COPY.planNotBuilt]),
        view.floorPlan === 'needs-model' || !host.canEdit() ? null : make,
      ]))
      return
    }
    const drawing = zoomedPlan('plan', () => {
      const { svg, info } = drawFootprint(doc, view.room, {
        preset: 'plan', state: 'ready', width, height: Math.round(width * 0.9), names: false, walls: true, tileOpacity: 0.25,
        ...(tapped === undefined ? {} : { wallTap: tapped }), view: planZoom.view,
      })
      return { svg, tile: info.tile }
    })
    // A wall is a 3 px line: a tap picks the nearest one within 24 px.
    drawing.addEventListener('click', (event) => {
      const picked = nearestWall(drawing, (event as MouseEvent).clientX, (event as MouseEvent).clientY, 24)
      if (picked !== null) drawPlan('floor', picked)
    })
    const lines: HTMLElement[] = []
    if (tapped !== undefined && view.wallLengths[tapped] !== undefined) lines.push(h(doc, 'p', 'room-view-plan-title', { id: 'room-view-wall' }, [thisWall(view.wallLengths[tapped])]))
    lines.push(h(doc, 'p', 'room-view-plan-caption', {}, [wallsFrom(host.serverName())]))
    planStage.append(h(doc, 'div', 'room-view-plan-drawing', { id: 'room-view-plan-floor' }, [drawing]), ...lines)
  }

  /** Plan for a room whose size isn't measured: no plan and no Rough | Floor switch, the room's photo instead (A21). */
  function drawRoomPhoto(load: () => Promise<string | null>): void {
    top.replaceChildren()
    top.hidden = true
    const image = h(doc, 'img', '', { alt: photoOf(host.roomName()), hidden: '' }) as HTMLImageElement
    const photo = h(doc, 'figure', 'room-view-plan-photo', { id: 'room-view-plan-photo' }, [image])
    planStage.replaceChildren(photo, h(doc, 'p', 'room-view-plan-caption', { id: 'room-view-shape-only' }, [ROOM_COPY.shapeOnly]))
    void load().then((url) => {
      photo.hidden = url === null
      image.hidden = url === null
      if (url) image.src = url
    })
  }

  /** Home in 3D's Plan: the lined-up rooms at one scale, names inside each room, no Rough | Floor switch (A24). */
  function drawPlacePlan(): void {
    top.replaceChildren()
    top.hidden = true
    planStage.replaceChildren()
    const view = home?.plan() ?? null
    if (!view || view.rooms.length === 0) {
      planStage.append(h(doc, 'p', 'room-view-plan-caption', {}, [VIEW_COPY.planNotBuilt]))
      return
    }
    const width = Math.max(200, Math.min(planStage.clientWidth || doc.documentElement.clientWidth || 411, 520) - 32)
    planZoom.reset()
    planStage.append(
      h(doc, 'div', 'room-view-plan-drawing', { id: 'room-view-plan-place' }, [
        zoomedPlan('place', () => placePlanSvg(doc, view.rooms, { place: host.roomName(), width, height: Math.round(width * 1.1), view: planZoom.view })),
      ]),
      h(doc, 'p', 'room-view-plan-caption', {}, [VIEW_COPY.roughCaption]),
    )
  }

  // ── Show (A19c) ────────────────────────────────────────────────────────────
  function openShow(): void {
    if (!isReady || showSheet?.open) return
    const modes = host.modes()
    const options = [
      { label: VIEW_COPY.dots },
      { label: VIEW_COPY.model, unavailable: !modes.model },
      { label: VIEW_COPY.photoReal, unavailable: !modes.photoReal },
    ]
    const order: ViewMode[] = ['dots', 'model', 'photoReal']
    const seg = fpSegmented(doc, { label: VIEW_COPY.show, options, selected: order.indexOf(mode), onChange: (index) => setMode(order[index]) })
    seg.id = 'room-view-modes'
    const notBuilt = options.map((option) => h(doc, 'span', option.unavailable ? 'room-view-not-built' : 'room-view-not-built is-empty', {}, [option.unavailable ? VIEW_COPY.notBuilt : '']))
    const switchRow = (key: ShowLayer, label: string): HTMLElement => {
      const toggle = fpSwitch(doc, { label, on: host.layer(key), onChange: (on) => host.setLayer(key, on) })
      toggle.id = `room-view-layer-${key}`
      return h(doc, 'div', 'fp-row room-view-show-row', {}, [h(doc, 'span', 'fp-row-title', {}, [label]), toggle])
    }
    const rows: Array<HTMLElement | null> = [
      switchRow('things', VIEW_COPY.things),
      switchRow('names', VIEW_COPY.names),
      switchRow('floorTiles', VIEW_COPY.floorTiles),
      switchRow('path', VIEW_COPY.path),
      switchRow('photos', VIEW_COPY.photos),
      switchRow('surfaces', VIEW_COPY.surfaces),
      host.hasLidar() ? switchRow('lidar', VIEW_COPY.lidar) : null,
    ]
    const scans = host.scans()
    const shown = host.shownScan()
    const scanValue = h(doc, 'span', 'fp-row-value', { id: 'room-view-scans-value' }, [shown ? scans.find((scan) => scan.id === shown)?.when ?? VIEW_COPY.allScans : VIEW_COPY.allScans])
    const scanRow = h(doc, 'button', 'fp-row is-tap room-view-show-row', { type: 'button', id: 'room-view-scans' }, [
      h(doc, 'span', 'fp-row-title', {}, [VIEW_COPY.scans]), scanValue, iconEl(doc, 'chevron-right'),
    ])
    scanRow.addEventListener('click', () => pickScan(scans, (id) => {
      host.showScan(id)
      scanValue.textContent = id ? scans.find((scan) => scan.id === id)?.when ?? VIEW_COPY.allScans : VIEW_COPY.allScans
    }))
    const moreRow = h(doc, 'button', 'fp-row is-tap room-view-show-row', { type: 'button', id: 'room-view-more-layers' }, [
      h(doc, 'span', 'fp-row-title', {}, [VIEW_COPY.moreLayers]), iconEl(doc, 'chevron-right'),
    ])
    moreRow.addEventListener('click', () => {
      openSheet(doc, {
        title: VIEW_COPY.moreLayers,
        body: [switchRow('floorGrid', VIEW_COPY.floorGrid), switchRow('map', VIEW_COPY.mapUnderneath), switchRow('marks', VIEW_COPY.lineUpMarks)],
        className: 'room-view-sheet',
      }, stack)
    })
    // Home in 3D: a Rooms group, one switch per lined-up room, in place of the room's Scans (A24).
    const roomRows: HTMLElement[] = home ? [
      h(doc, 'h3', 'room-view-show-group', {}, [HOME_VIEW_COPY.rooms]),
      ...home.rooms().map((room) => {
        const toggle = fpSwitch(doc, { label: room.name, on: home.roomShown(room.id), onChange: (on) => home.showRoom(room.id, on) })
        toggle.id = `room-view-room-${room.id}`
        return h(doc, 'div', 'fp-row room-view-show-row', {}, [h(doc, 'span', 'fp-row-title', {}, [room.name]), toggle])
      }),
    ] : []
    showSheet = openSheet(doc, {
      title: VIEW_COPY.show,
      body: [seg, h(doc, 'div', 'room-view-not-built-row', {}, notBuilt), ...rows, ...(home ? roomRows : [scanRow]), moreRow],
      className: 'room-view-sheet room-view-show',
      onClose: () => { showSheet = null },
    }, stack)
    showSheet.element.id = 'room-view-show'
  }

  function pickScan(scans: ReadonlyArray<{ id: string, when: string }>, chosen: (id: string | null) => void): void {
    const pick = (id: string | null): void => {
      chosen(id)
      sheet.close()
    }
    const row = (id: string | null, label: string): HTMLElement => {
      const button = h(doc, 'button', 'fp-row is-tap', { type: 'button', 'aria-pressed': String(host.shownScan() === id) }, [h(doc, 'span', 'fp-row-title', {}, [label])])
      button.addEventListener('click', () => pick(id))
      return button
    }
    const sheet = openSheet(doc, {
      title: VIEW_COPY.scans,
      body: [row(null, VIEW_COPY.allScans), ...scans.map((scan) => row(scan.id, scan.when))],
      className: 'room-view-sheet',
    }, stack)
  }

  function setMode(next: ViewMode): void {
    mode = next
    modeLabel.textContent = MODE_WORD[mode]
    host.setMode(mode)
    renderMeasure()
  }

  // ── A thing (A22) ──────────────────────────────────────────────────────────
  function openThing(thing: ViewThing): void {
    if (placingIntent) return
    thingSheet?.close()
    const photo = h(doc, 'div', 'room-view-thing-photo', { 'aria-hidden': 'true' })
    void host.thing.photo(thing).then((url) => {
      if (url) photo.style.backgroundImage = `url("${url}")`
    })
    const where = h(doc, 'p', 'room-view-thing-where', {}, [thingWhere(host.roomName(), host.placeName())])
    const body: Array<HTMLElement | null> = []
    if (thing.hidden && host.canEdit()) {
      const showIt = fpButton(doc, { label: VIEW_COPY.showIt, onClick: () => {
        host.thing.show(thing)
        sheet.close()
      } })
      body.push(h(doc, 'div', 'room-view-thing-note', {}, [iconEl(doc, 'eye-off'), h(doc, 'p', '', {}, [VIEW_COPY.hidden])]), showIt)
    }
    const rows = thingRows(thing, now())
    const list = h(doc, 'dl', 'room-view-thing-rows', { id: 'room-view-thing-rows' })
    for (const row of rows) {
      const value = h(doc, 'dd', '', {}, [row.value, row.note ? h(doc, 'span', 'room-view-thing-note-word', {}, [` ${row.note}`]) : null])
      const item = h(doc, 'div', `room-view-thing-row is-${row.key}`, {}, [h(doc, 'dt', '', {}, [row.label]), value])
      list.append(item)
      const question = row.key === 'sure' && host.canEdit() ? thingQuestion(thing) : null
      if (question) {
        const yes = fpButton(doc, { label: VIEW_COPY.yes, onClick: () => {
          yes.disabled = true
          void host.thing.yes(thing).then((ok) => { if (ok) sheet.close(); else yes.disabled = false })
        } })
        const rename = fpButton(doc, { label: VIEW_COPY.rename, onClick: () => void renameThing(thing) })
        value.append(h(doc, 'p', 'room-view-thing-question', {}, [question]), h(doc, 'div', 'room-view-thing-answers', {}, [yes, rename]))
      }
    }
    const notes = host.thing.notes(thing)
    const notesRow = h(doc, 'button', 'room-view-thing-row is-notes', { type: 'button', id: 'room-view-thing-notes' }, [
      h(doc, 'span', 'room-view-thing-label', {}, [VIEW_COPY.notes]),
      h(doc, 'span', 'room-view-thing-link', {}, [notes || VIEW_COPY.addNote]),
      iconEl(doc, 'chevron-right'),
    ])
    notesRow.addEventListener('click', () => void editNotes(thing))
    if (host.canEdit()) list.append(notesRow)
    else if (notes) list.append(h(doc, 'div', 'room-view-thing-row', {}, [h(doc, 'dt', '', {}, [VIEW_COPY.notes]), h(doc, 'dd', '', {}, [notes])]))
    body.push(list)

    const action = (label: string, icon: LucideName, id: string, run: () => void): HTMLButtonElement => {
      const button = fpButton(doc, { label, icon, onClick: run })
      button.classList.add('is-small')
      button.id = `room-view-thing-${id}`
      return button
    }
    const actions = h(doc, 'div', 'room-view-thing-actions', {}, [
      action(VIEW_COPY.showIn3d, 'rotate-3d', 'focus', () => {
        sheet.close()
        host.thing.focus(thing)
      }),
      host.canEdit() ? action(VIEW_COPY.rename, 'pencil', 'rename', () => void renameThing(thing)) : null,
      host.canEdit() ? action(VIEW_COPY.move, 'move', 'move', () => {
        sheet.close()
        startMoving(thing)
      }) : null,
      thing.hidden || !host.canEdit() ? null : action(VIEW_COPY.hide, 'eye-off', 'hide', () => {
        sheet.close()
        host.thing.hide(thing)
      }),
    ])
    body.push(actions)

    const details = host.thing.details(thing)
    const detailsBody = h(doc, 'div', 'room-view-thing-details', { id: 'room-view-thing-details', hidden: '' }, [
      details.named, details.found, details.position, details.id,
    ].filter((line): line is string => Boolean(line)).map((line) => h(doc, 'p', '', {}, [line])))
    const detailsToggle = h(doc, 'button', 'fp-btn is-text room-view-thing-details-toggle', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'room-view-thing-details' }, [
      h(doc, 'span', 'fp-btn-label', {}, [VIEW_COPY.details]), iconEl(doc, 'chevron-down', 18),
    ])
    detailsToggle.addEventListener('click', () => {
      const open = detailsBody.hidden
      detailsBody.hidden = !open
      detailsToggle.setAttribute('aria-expanded', String(open))
    })
    const remove = fpButton(doc, { label: VIEW_COPY.remove, kind: 'danger-text', onClick: () => {
      sheet.close()
      host.thing.remove(thing)
      showToast(doc, { message: thingRemoved(thing.name), kind: 'plain', icon: 'circle-check', action: { label: VIEW_COPY.undo, run: () => host.thing.undo() }, above: tools }, options.toastClock)
    } })
    remove.id = 'room-view-thing-remove'
    body.push(h(doc, 'div', 'room-view-thing-foot', {}, [detailsToggle, detailsBody, host.canEdit() ? remove : null]))

    const sheet = openSheet(doc, {
      title: thing.name,
      body,
      className: 'room-view-sheet room-view-thing',
      onClose: () => { if (thingSheet === sheet) thingSheet = null },
    }, stack)
    sheet.element.id = 'room-view-thing'
    // A22's head: the photo, then the name over where it is, then Close.
    const sheetHead = sheet.element.querySelector('.fp-sheet-head')
    const title = sheetHead?.querySelector('.fp-sheet-title')
    if (sheetHead && title) sheetHead.prepend(photo, h(doc, 'div', 'room-view-thing-names', {}, [title, where]))
    thingSheet = sheet
  }

  function openThings(things: ReadonlyArray<{ thing: ViewThing, open: () => void }>): void {
    if (placingIntent) return
    const sheet = openSheet(doc, {
      title: thingsHere(things.length),
      body: things.map(({ thing, open }) => {
        const photo = h(doc, 'span', 'fp-row-thumb room-view-things-photo', { 'aria-hidden': 'true' })
        void host.thing.photo(thing).then((url) => {
          if (url) photo.style.backgroundImage = `url("${url}")`
        })
        const row = h(doc, 'button', 'fp-row has-thumb is-tap', { type: 'button' }, [
          photo,
          h(doc, 'span', 'fp-row-title', {}, [chipWords(thing.name, viewThingUnsure(thing))]),
          iconEl(doc, 'chevron-right'),
        ])
        row.addEventListener('click', () => {
          sheet.close()
          open()
        })
        return row
      }),
      className: 'room-view-sheet room-view-things',
    }, stack)
    sheet.element.id = 'room-view-things'
  }

  async function renameThing(thing: ViewThing): Promise<void> {
    const name = await askThingName(doc, { value: thing.name, action: VIEW_COPY.save }, stack)
    if (!name || name === thing.name) return
    if (await host.thing.rename(thing, name)) {
      thingSheet?.close()
      openThing({ ...thing, name, named: true })
    }
  }

  async function editNotes(thing: ViewThing): Promise<void> {
    const field = h(doc, 'textarea', 'fp-input-el room-view-notes-field', { rows: '4', 'aria-label': VIEW_COPY.notes, id: 'room-view-notes-field' })
    field.value = host.thing.notes(thing)
    const save = fpButton(doc, { label: VIEW_COPY.save, kind: 'primary', block: true, onClick: () => {
      save.disabled = true
      void host.thing.saveNotes(thing, field.value.trim()).then((ok) => {
        if (!ok) { save.disabled = false; return }
        sheet.close()
        thingSheet?.close()
        openThing(thing)
      })
    } })
    save.id = 'room-view-notes-save'
    const sheet = openSheet(doc, { title: VIEW_COPY.notes, body: [h(doc, 'div', 'fp-input', {}, [field])], actions: [save], className: 'room-view-sheet', initialFocus: field }, stack)
  }

  // ── Moving (A22) ───────────────────────────────────────────────────────────
  let moving: LayerHandle | null = null
  function startMoving(thing: ViewThing): void {
    setTool(null)
    host.thing.move(thing)
    // Back is Cancel and so is opening a tool: the plate and the thing's arrows never stay under something else.
    let saved = false
    const layer = stack.push({ close: () => {
      if (moving === layer) moving = null
      clearPlate()
      if (!saved) host.thing.moveCancel()
    } })
    moving = layer
    const done = fpButton(doc, { label: VIEW_COPY.done, kind: 'primary', onClick: () => {
      done.disabled = true
      void host.thing.moveDone().then((ok) => {
        saved = true
        layer.dismiss()
        if (ok) showToast(doc, { message: thingMoved(thing.name), kind: 'plain', icon: 'circle-check', action: { label: VIEW_COPY.undo, run: () => host.thing.undo() }, above: tools }, options.toastClock)
      })
    } })
    done.id = 'room-view-move-done'
    const cancel = fpButton(doc, { label: VIEW_COPY.cancel, onClick: () => layer.dismiss() })
    showPlate([
      h(doc, 'p', 'room-view-plate-context', {}, [thing.name]),
      h(doc, 'p', 'room-view-plate-title', {}, [VIEW_COPY.moving]),
      h(doc, 'div', 'room-view-plate-actions', {}, [done, cancel]),
    ], 'is-move')
  }

  // ── Placing (A22b) ─────────────────────────────────────────────────────────
  function cancelPlacing(): void {
    placingIntent = null
    host.place.cancel()
    clearPlate()
  }

  // ── The view's state ───────────────────────────────────────────────────────
  return {
    element: root,
    get isPlacing() { return placingIntent !== null },
    get isMoving() { return moving !== null },
    get mode() { return mode },
    roomsLayer,
    named() {
      const name = host.roomName()
      backLabel.textContent = name || VIEW_COPY.back
      title.textContent = placeIn3d(name)
      openingWords.textContent = openingText()
      failedTitle.textContent = roomDidntOpen(name)
    },
    picked(id) {
      pickedRoom = id ? home?.rooms().find((room) => room.id === id) ?? null : null
      roomCard.hidden = pickedRoom === null
      if (!pickedRoom) return
      roomCardWords.textContent = roomThings(pickedRoom.name, pickedRoom.things)
      const label = openRoomButton.querySelector('.fp-btn-label')
      if (label) label.textContent = openRoom(pickedRoom.name)
      else openRoomButton.textContent = openRoom(pickedRoom.name)
    },
    loading(on) {
      root.classList.toggle('is-opening', on)
      opening.hidden = !on
      if (stillTimer !== null) timers.clearTimeout(stillTimer)
      stillTimer = null
      stillLine.hidden = true
      if (on) {
        failed.hidden = true
        stillTimer = timers.setTimeout(() => { stillLine.hidden = false }, STILL_OPENING_MS)
      }
    },
    failed(detail, asked) {
      this.loading(false)
      isReady = false
      root.classList.add('is-failed')
      signIn = asked
      failedHint.textContent = asked ? detail : VIEW_COPY.failedHint
      tryAgain.hidden = detailsButton.hidden = asked !== undefined
      signInButton.hidden = asked === undefined
      failDetail.textContent = detail
      failDetail.hidden = true
      detailsButton.setAttribute('aria-expanded', 'false')
      failed.hidden = false
    },
    ready() {
      this.loading(false)
      root.classList.remove('is-failed')
      failed.hidden = true
      isReady = true
      root.classList.add('is-ready')
      if (home) {
        notShownRoom = home.notLinedUp()
        notShownCard.hidden = notShownRoom === null
        if (notShownRoom) notShownWords.textContent = home.apart() ? HOME_VIEW_COPY.apart : notShown(notShownRoom.name)
      }
      offerHint()
    },
    cover() {
      const whole = root.getBoundingClientRect()
      return { top: bar.getBoundingClientRect().bottom - whole.top, bottom: whole.bottom - foot.getBoundingClientRect().top }
    },
    openThing,
    openThings,
    measured: renderMeasure,
    frame(needleRad, northKnown, scaleText) {
      compass.style.setProperty('--needle', `${needleRad}rad`)
      compass.classList.toggle('is-start', !northKnown)
      const word = northKnown ? VIEW_COPY.north : VIEW_COPY.start
      const action = northKnown ? 'Turn north up' : 'Turn start up'
      const reading = compassAndScale(needleRad, northKnown, scaleText)
      if (compassWord.textContent !== word) compassWord.textContent = word
      if (compass.getAttribute('aria-label') !== action) compass.setAttribute('aria-label', action)
      if (scaleText && scaleWord.textContent !== scaleText) scaleWord.textContent = scaleText
      if (orient.getAttribute('aria-label') !== reading) orient.setAttribute('aria-label', reading)
    },
    touched() {
      // A drag under a tool counts too: the hint is for the first one, wherever it happens.
      hint.hidden = true
      if (!options.hintSeen()) options.markHintSeen()
    },
    placing(intent) {
      setTool(null)
      placingIntent = intent
      const photo = h(doc, 'div', 'room-view-thing-photo is-small', { 'aria-hidden': 'true' })
      void intent.photo?.then((loaded) => {
        if (!loaded) {
          photo.classList.add('is-none')
          photo.replaceChildren(iconEl(doc, 'box'))
          return
        }
        const img = h(doc, 'img', 'fp-room-crop', { alt: '', src: loaded.url })
        img.style.width = `${loaded.crop.width.toFixed(1)}px`
        img.style.height = `${loaded.crop.height.toFixed(1)}px`
        img.style.left = `${loaded.crop.left.toFixed(1)}px`
        img.style.top = `${loaded.crop.top.toFixed(1)}px`
        photo.replaceChildren(img)
      })
      const cancel = fpButton(doc, { label: VIEW_COPY.cancel, onClick: () => cancelPlacing() })
      cancel.id = 'room-view-place-cancel'
      showPlate([
        h(doc, 'div', 'room-view-place', {}, [
          intent.photo ? photo : null,
          h(doc, 'div', 'room-view-place-text', {}, [
            intent.name ? h(doc, 'p', 'room-view-plate-context', {}, [intent.name]) : null,
            h(doc, 'p', 'room-view-plate-title', { id: 'room-view-place-title' }, [VIEW_COPY.tapWhere]),
          ]),
          cancel,
        ].filter((child): child is HTMLButtonElement | HTMLDivElement => child !== null)),
      ], 'is-place')
      host.place.begin()
    },
    placed(name) {
      placingIntent = null
      clearPlate()
      if (name) showToast(doc, { message: thingAdded(thingTitle(name)), kind: 'plain', icon: 'circle-check', action: { label: VIEW_COPY.undo, run: () => host.thing.undo() }, above: tools }, options.toastClock)
    },
  }
}
