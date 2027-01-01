/**
 * Home (A06, A07; docs/factory/29-footprint-redesign/0004): one place at a time. The top bar, whose icon opens Places
 * (./places.ts), with Settings, the No server yet banner, the place's name, which opens Places too, and what it holds,
 * then its tabs: Details (./place-details.ts), everything the place says of itself, Rooms, its plan with a marker for each
 * thing and its rooms, and Things (A23, 0013), the search and the things by room. One bar is pinned at the foot: Scan a
 * room, More ways to scan, See in 3D, Ask AI and Edit. So scanning, looking, asking and changing are each one press from
 * anywhere on the page. With places to open and none chosen, the page is Places itself.
 *
 * It is drawn in `#start-screen`, which keeps its id: the walk removes it when AR starts, as it removed the start
 * screen. `#start-ar-btn` is the bar's Scan a room and keeps its id and its boot state (`disabled aria-busy` in
 * index.html until the boot wires it). Home is a root page: no layer on the back stack but More ways to scan's while it
 * is open.
 *
 * A tap on a marker names the thing in a card under the plan, whose row opens it. A phone and a tablet have the same
 * buttons in the bar. On a computer the editor is the 3D view as well, so there See in 3D reads View and edit and Edit is
 * left out (app.css).
 *
 * The plan of the lined-up rooms and the rooms' 48 px footprints are drawn by the footprint (0006) from the floors
 * src/project/home-plan.ts reads out of the walks' models (0009). They come after the rest of Home, so `drawFloors` puts
 * them in without drawing the rows again under a finger. Two fingers zoom the plan (./plan-zoom.ts) and a tap on a room
 * opens its page, as its row does: the rows are the way in for a keyboard or a screen reader.
 *
 * The search answers as you type from the things Home holds (the server's, or the phone's copy offline, A23d). While
 * something is typed Things shows the field and the answers: `is-searching` on the container sets the rest aside in CSS, so
 * what each part's own `hidden` says is kept for when the search is cleared.
 *
 * The ways to scan are built once, so a button another module wires keeps its listener: Photo-real on this iPhone is
 * `#start-splat-card`, which src/ar/splat-solve.ts shows and wires on an iPhone that can. Each other way calls
 * `handlers.way`, and `update()` only orders them and sets apart the ones that can't run here.
 *
 * Under the server's card, `notice()` puts a card for each warning the phone has for Home (src/ui/seen-notice.ts): the
 * storage nearly full, a walk kept after the app closed, a waiting scan the server refused or the phone gave up on.
 */
import { watchDrafts } from './observation-store.ts'
import { showToast } from './toast.ts'
import { simulationLink } from './simulation-link.ts'
import { phoneCodeButton } from '../pair-entry.ts'
import { headsetGuidance, isComputerBrowser } from '../platform-advice.ts'
import { pendingCode } from '../../shared/portal-device-sign-in.ts'
import { androidMode, isDesktopShell } from '../../shared/api-base.ts'
import { STATION_MIN } from '../../capture/station-capture.ts'
import { SPLAT_CARD_ID, SPLAT_NOTE_ID } from '../../ar/splat-solve.ts'
import type { HomeModel, HomeRoom } from '../../project/home-model.ts'
import { NO_ROOM_ID } from '../../project/home-model.ts'
import { HOME_PLAN_PAD, homePlanHeight, roomAt, type HomeFloors } from '../../project/home-plan.ts'
import { searchThings, searchWords, thingsByRoom, typedWords, type HomeThing } from '../../project/home-things.ts'
import type { RoomPhoto } from '../../project/room-model.ts'
import type { ServerProblem } from '../../project/server-problem.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { drawFootprint, drawPlacePlan, fpEmptyPlan } from './footprint.ts'
import { namingDevice } from './device-word.ts'
import { h, iconEl } from './dom.ts'
import { lucideBody, type LucideName } from '../icons.ts'
import { backStack, type LayerHandle } from './back-stack.ts'
import { newPlaceButton, placesPane, type PlacesHandlers, type PlacesPane, type PlacesView } from './places.ts'
import { placeDetails, type PlaceDetails, type PlaceDetailsHandlers, type PlaceDetailsView } from './place-details.ts'
import { thingIcon } from './thing-icon.ts'
import {
  cantRebuildLine,
  checkTheseCount,
  EDIT_IN_VR,
  mapHint,
  emptyPlanLabel,
  findThingIn,
  HOME_COPY,
  HOME_NOTICE_COPY,
  nothingCalled,
  placeMeta,
  PLACES_COPY,
  roomMeta,
  scannedWhen,
  seenIn,
  seenInScans,
  THINGS_COPY,
  thingsCalled,
  WAYS,
  type Way,
  type WayId,
} from './home-copy.ts'
import { PlanZoom } from './plan-zoom.ts'
import { fpDetailsCard, fpErrorCard, type ErrorTone } from './notices.ts'
import { fpPill } from './pill.ts'
import { notAnsweringDetails, SERVER_PROBLEM_COPY, serverProblemText } from './problem-copy.ts'
import { fpList, fpRow } from './row.ts'
import { TRIPOD_COPY, tripodRow } from './tripod-copy.ts'
import { fpSegments } from './segmented.ts'
import { thingThumbs } from './thing-rows.ts'
import { fpBarButton, fpTopBar, setTopBarOffline, setTopBarScrolled } from './topbar.ts'
import { SHARE_COPY } from './share-copy.ts'
import { thingTitle } from './walk-copy.ts'

export interface HomeHandlers {
  sharedRoom?(): void
  settings(): void
  /** The banner's Connect: the first run's Welcome and connect. */
  connect(): void
  /** On a headset, offer the browser and practice room instead of pinning a phone tripod. */
  picoOptions?: () => void
  /** How to set one up, on a site without a server: the page that says how to get one. */
  setUpServer(): void
  /**
   * The server's other cards (A33): Sign in, Try again (which resolves once the server was asked) and Send now.
   * `redirected` is the problem's own (src/project/server-problem.ts).
   */
  signIn(redirected?: boolean): void
  tryServer(): Promise<void>
  sendNow(): Promise<void>
  /** The app's icon and the place's name: Places. */
  switchPlace(): void
  lookAround(): void
  /** Edit: the place in the editor. */
  edit?(): void
  /** Ask AI: the assistant, over Home. */
  askAi?(): void
  /** What a place in Places does, and New place, while Home is that list. Undefined until the stores are open. */
  places?(): PlacesHandlers | undefined
  newPlace?(): void
  /** The places show on Home or go: what each holds is read for them. */
  placesShown?(shown: boolean): void
  /** What the Details tab does. Undefined until the stores are open. */
  details?(): PlaceDetailsHandlers | undefined
  openRoom(room: HomeRoom): void
  lineUp(room: HomeRoom): void
  /** A way to scan. Scan a room is `#start-ar-btn`'s own handler. */
  way(id: WayId): void
  /** Share Home (A29). */
  share(): void
  /** A thing on Things or in the search's answers (A23): its sheet in its room's 3D view, or its room's page. */
  openThing(thing: HomeThing): void
  /** Things > Check these. */
  checkThese(): void
  /** An object URL for a thing's photo, or null when it can't be loaded. */
  thingPhoto(photo: RoomPhoto): Promise<string | null>
}

/** The place's things as Home knows them (A23). */
export interface HomeThingsState {
  things: HomeThing[]
  /** The phone's copy: offline, or before the server's inventory has answered. */
  fromPhone: boolean
}

export interface HomeState {
  /** The place's name: Home before the first save creates it. */
  placeName: string
  /** What the place holds; null while it is read. */
  model: HomeModel | null
  offline: boolean
  noServer: boolean
  /** What Home's card says of the server (A33); null with nothing to say. */
  problem: ServerProblem | null
  /** The server's address, for Not answering's Details. */
  serverAddress: string
  /** False when a scan made now, with no answer from the server, could not be sent later. */
  sendsLater?: boolean
  /** This phone can scan as you walk (a live method can run). */
  live: boolean
  /** The server builds rooms from Tripod, Video and Photos: 'no' adds the line saying it can't. */
  rebuilds: 'yes' | 'no' | 'unknown'
  /** The server's short name (beta-red). */
  serverName: string
  /** The place is on the server. Not so the Home a first save will create. */
  placeActions?: boolean
  /** Share is offered: the place can be changed, or has something to download. */
  canShare?: boolean
  /** The assistant can be asked about the place: someone who can change it, as the server requires. */
  canAsk?: boolean
  /** The place can be changed. */
  canEdit?: boolean
  /** Every place, for Home while none is chosen. Absent with none to list. */
  places?: PlacesView
  /** What the Details tab says; null or absent for the Home a first save will create, which has no such tab. */
  details?: PlaceDetailsView | null
  /** On a headset's browser, the address of the place's headset editor (Edit this place in VR); null or absent elsewhere. */
  vrEditor?: string | null
  /** The place's things; null or absent while neither the server nor the phone's copy has them. */
  things?: HomeThingsState | null
  /** The rooms' floors, for the plan and the 48 px footprints; null or absent with none to draw. */
  floors?: HomeFloors | null
  /** The spots of a tripod capture kept on this phone (A27f): its Carry on row shows while there are any. */
  tripodKept?: number
  now?: number
}

/**
 * A warning for Home (src/ui/seen-notice.ts): what the phone kept or couldn't send, which `#status-text` alone never
 * showed (CI-Engineering#614).
 */
export interface HomeNotice {
  /** What it is about: a newer notice with the same id takes the place of its card. */
  id: string
  message: string
  note?: string
  tone: ErrorTone
  /** Its one action, which closes the card as it runs. */
  action?: { label: string, run: () => void }
}

export interface Home {
  readonly element: HTMLElement
  /** Where the start screen's controls that have no place on Home yet are kept, under the ways to scan. */
  readonly extras: HTMLElement
  update(state: HomeState): void
  /** The rooms' floors as they are read: the plan and the footprints alone, with the rows left as they are. */
  drawFloors(floors: HomeFloors | null): void
  /** Places on Home, as the places' rooms and plans are read. */
  drawPlaces(places: PlacesView): void
  /** Opens More ways to scan, for a page that sends the person to them. */
  openWays(): void
  /** Shows one of the tabs. */
  showList(list: HomeList): void
  /** Types this in the search. */
  search(words: string): void
  /** A card under the server's, until its action or Not now closes it. */
  notice(notice: HomeNotice): void
}

/** A place's tabs. */
export type HomeList = 'details' | 'rooms' | 'things'
const LISTS: readonly HomeList[] = ['details', 'rooms', 'things']

/** A finger this near a marker is on it. */
const MARKER_TAP_PX = 22

/** The ways that need a phone that scans as you walk. */
const LIVE_WAYS: ReadonlySet<WayId> = new Set<WayId>(['whole-home', 'object'])
/** The ways in More ways to scan; the others are rows on the page. */
const GRID_WAYS: ReadonlySet<WayId> = new Set<WayId>(['whole-home', 'object', 'tripod', 'photos', 'video'])

/** A way with a row of its own, as a button with an id the specs and src/ar/splat-solve.ts find it by. */
function wayRow(doc: Document, way: Way, onClick: () => void): HTMLButtonElement {
  const row = fpRow(doc, { title: way.title, secondary: way.line, icon: way.icon, onClick }) as HTMLButtonElement
  row.classList.add('is-top')
  row.id = way.id === 'iphone' ? SPLAT_CARD_ID : `home-way-${way.id}`
  row.dataset.way = way.id
  if (way.id === 'iphone') {
    // Shown only by mountSplatSolveCard, on an iPhone that can solve splats. Its error goes on the line under it.
    row.hidden = true
    const main = row.querySelector('.fp-row-main')
    main?.append(h(doc, 'span', 'fp-field-error fp-way-note', { id: SPLAT_NOTE_ID, role: 'alert', hidden: '' }))
  }
  return row
}

/** A button in More ways to scan. */
function menuButton(doc: Document, id: string, what: Pick<Way, 'icon' | 'title' | 'line'>, onClick: () => void): HTMLButtonElement {
  const button = h(doc, 'button', 'fp-way', { type: 'button', id }, [
    iconEl(doc, what.icon),
    h(doc, 'span', 'fp-way-main', {}, [
      h(doc, 'span', 'fp-way-title', {}, [what.title]),
      what.line ? h(doc, 'span', 'fp-way-line', {}, [what.line]) : null,
    ]),
  ])
  button.addEventListener('click', onClick)
  return button
}

/** A way's button there. */
function wayButton(doc: Document, way: Way, onClick: () => void): HTMLButtonElement {
  const button = menuButton(doc, `home-way-${way.id}`, way, onClick)
  button.dataset.way = way.id
  return button
}

/** One of the bar's places to go, its icon over its word. */
function goButton(doc: Document, id: string, icon: LucideName, label: readonly (HTMLElement | string)[], onClick: () => void): HTMLButtonElement {
  const button = h(doc, 'button', 'fp-go', { type: 'button', id }, [iconEl(doc, icon), h(doc, 'span', 'fp-go-label', {}, [...label])])
  button.addEventListener('click', onClick)
  return button
}

/** Marks a way as one that can't run here: Muted, no second line, not pressable. */
function setWayOff(row: HTMLElement, off: boolean): void {
  row.classList.toggle('is-unavailable', off)
  if (off) row.setAttribute('aria-disabled', 'true')
  else row.removeAttribute('aria-disabled')
}

/** Home's card for one problem of the server (A33): the fact, then its one action. Amber for what only waits. */
function serverCard(doc: Document, problem: ServerProblem, state: HomeState, handlers: HomeHandlers): HTMLElement {
  const action = (id: string, label: string, run: () => void): HTMLButtonElement => {
    const made = fpButton(doc, { label, kind: 'secondary', onClick: run })
    made.id = id
    return made
  }
  if (problem.kind === 'no-server') {
    if (androidMode() === 'local') {
      return fpErrorCard(doc, {
        message: namingDevice('Local mode · Maps and photos stay on this phone.'),
        actions: [action('home-open-settings', 'Scan mode', () => handlers.settings())],
        icon: 'info', banner: true, tone: 'neutral',
      })
    }
    const mode = androidMode()
    if (mode) {
      return fpErrorCard(doc, {
        message: (mode === 'hybrid' ? 'Hybrid' : 'Server') + ' mode needs a server. Connect or switch to Local.',
        actions: [action('home-connect', HOME_COPY.connect, () => handlers.connect()),
          action('home-open-settings', 'Scan mode', () => handlers.settings())],
        icon: 'info', banner: true, tone: 'neutral',
      })
    }
    const headset = headsetGuidance(doc)
    const actions = [action('home-connect', HOME_COPY.connect, () => handlers.connect())]
    // Open Welcome beneath the code dialog so a grant returns to the first-room prompt.
    // An outstanding Portal approval already resumes on Connect.
    const code = headset && !pendingCode() && phoneCodeButton(doc, () => handlers.connect())
    if (code) actions.push(code)
    const message = code ? 'No server yet. Code sign-in needs no camera.'
      : headset ? 'No server yet. Connect to use object labels and 3D reconstruction.' : namingDevice(HOME_COPY.noServer)
    return fpErrorCard(doc, { message, actions, icon: 'info', banner: true, tone: 'neutral' })
  }
  const message = serverProblemText(problem, state.serverName, headsetGuidance(doc) ? 'headset' : 'phone', state.sendsLater !== false)
  switch (problem.kind) {
    case 'site-without-server':
      return fpErrorCard(doc, { message, actions: [action('home-set-up-server', SERVER_PROBLEM_COPY.setUpServer, () => handlers.setUpServer())], icon: 'info', banner: true, tone: 'neutral' })
    case 'sign-in':
      return fpErrorCard(doc, { message, actions: [action('home-sign-in', SERVER_PROBLEM_COPY.signIn, () => handlers.signIn(problem.redirected))], banner: true })
    case 'wrong-server':
      return fpErrorCard(doc, { message, actions: [action('home-open-settings', SERVER_PROBLEM_COPY.openSettings, () => handlers.settings())], banner: true })
    case 'offline':
      return fpErrorCard(doc, { message, icon: 'cloud-off', banner: true, tone: 'neutral' })
    case 'waiting': {
      const send = action('home-send-now', SERVER_PROBLEM_COPY.sendNow, () => { void busyWhile(doc, send, SERVER_PROBLEM_COPY.sending, () => handlers.sendNow()) })
      return fpErrorCard(doc, { message, actions: [send], banner: true, tone: 'warn' })
    }
    case 'not-answering': {
      const card = fpDetailsCard(doc, {
        message,
        details: notAnsweringDetails(problem, state.serverAddress),
        words: SERVER_PROBLEM_COPY,
        tryAgain: () => { if (card.tryAgain) void busyWhile(doc, card.tryAgain, SERVER_PROBLEM_COPY.trying, () => handlers.tryServer()) },
        banner: true,
      })
      card.tryAgain?.setAttribute('id', 'home-try-again')
      card.details.id = 'home-server-details'
      return card.element
    }
  }
}

/**
 * A notice's card: the warning, then its action and Not now. Its own slot under the server's card, because what it says
 * happened once and the server's card says how things are (A33's one card at a time is about the server).
 */
function noticeCard(doc: Document, notice: HomeNotice, close: () => void): HTMLElement {
  const button = (part: string, label: string, kind: 'secondary' | 'text', run: () => void): HTMLButtonElement => {
    const made = fpButton(doc, { label, kind, onClick: () => { close(); run() } })
    made.id = `home-notice-${notice.id}-${part}`
    return made
  }
  const actions = notice.action ? [button('action', notice.action.label, 'secondary', notice.action.run)] : []
  actions.push(button('close', HOME_NOTICE_COPY.notNow, 'text', () => {}))
  const card = fpErrorCard(doc, { message: notice.message, ...(notice.note ? { note: notice.note } : {}), actions, tone: notice.tone })
  card.id = `home-notice-${notice.id}`
  card.dataset.notice = notice.id
  return card
}

/** Shows a button as busy for as long as `run` takes. */
async function busyWhile(doc: Document, button: HTMLButtonElement, label: string, run: () => Promise<void>): Promise<void> {
  setButtonBusy(doc, button, label)
  try {
    await run()
  } finally {
    setButtonBusy(doc, button, null)
  }
}

export function mountHome(doc: Document, container: HTMLElement, startButton: HTMLButtonElement, handlers: HomeHandlers): Home {
  container.classList.add('fp-page', 'fp-home')
  let lastState: HomeState | null = null
  container.setAttribute('aria-labelledby', 'home-place-name')

  // With no place chosen, Home is Places, and its bar says so.
  const placesTitle = h(doc, 'h1', 'fp-bar-title', { id: 'home-places-title', hidden: '' }, [PLACES_COPY.title])
  const topbar = fpTopBar(doc, { kind: 'home', brand: { label: PLACES_COPY.allPlaces, onClick: () => handlers.switchPlace() }, title: placesTitle, actions: [{ icon: 'settings', label: HOME_COPY.settings, iconOnly: true, onClick: () => handlers.settings() }] })
  topbar.id = 'home-topbar'

  // ── The place ──
  const banner = h(doc, 'div', 'fp-home-banner')
  const notices = h(doc, 'div', 'fp-home-notices', { id: 'home-notices', hidden: '' })
  const switchButton = h(doc, 'button', 'fp-place-switch', { type: 'button', 'aria-haspopup': 'dialog' })
  const placeName = h(doc, 'span', 'fp-place-name', { id: 'home-place-name' })
  switchButton.append(placeName, iconEl(doc, 'chevron-down'))
  switchButton.addEventListener('click', () => handlers.switchPlace())
  const share = fpBarButton(doc, { icon: 'share-2', label: SHARE_COPY.share, onClick: () => handlers.share() })
  share.id = 'home-share'
  share.setAttribute('aria-haspopup', 'dialog')
  share.hidden = true
  const placeHead = h(doc, 'div', 'fp-place-head', {}, [
    h(doc, 'h1', 'fp-place-title', {}, [switchButton]),
    h(doc, 'span', 'fp-spacer'),
    share,
  ])
  const meta = h(doc, 'p', 'fp-page-meta', { id: 'home-place-meta' })

  const plan = h(doc, 'div', 'fp-plan is-empty', { role: 'img', id: 'home-plan', hidden: '' })
  const planDots = h(doc, 'div', 'fp-plan-dots')
  const planSay = h(doc, 'p', 'fp-plan-say', {}, [HOME_COPY.emptyPlan])
  const planDrawing = h(doc, 'div', 'fp-footprint is-place', { hidden: '' })
  plan.append(planDots, planSay, planDrawing)
  // Both drawings are laid out for the frame's size, as the kit lays them out, so they are drawn again when its width
  // changes.
  let dotsDrawn = ''
  const drawDots = (): void => {
    const width = planDots.clientWidth
    const height = planDots.clientHeight
    if (plan.hidden || planDots.hidden || !width || !height || dotsDrawn === `${width}x${height}`) return
    dotsDrawn = `${width}x${height}`
    planDots.replaceChildren(fpEmptyPlan(doc, { width, height }))
  }
  const zoom = new PlanZoom()
  /** The rooms as last drawn, for a tap: where the plan's corner is in the drawing and how big a tile is. */
  let drawn: Pick<ReturnType<typeof drawPlacePlan>, 'tile' | 'offX' | 'offY' | 'markers'> | null = null
  /** The thing whose marker was tapped. */
  let picked: string | null = null
  let drawnFor = ''
  let drawnWidth = 0
  const drawRoomsPlan = (): void => {
    const state = lastState
    const rooms = state?.floors?.plan ?? []
    const width = plan.clientWidth
    drawnWidth = width
    if (!state || planDrawing.hidden || rooms.length === 0 || !width) return
    const height = homePlanHeight(rooms, width, doc.defaultView?.innerHeight)
    // Another place, another room on the plan or a turned phone is another drawing, looked at whole.
    const of = [state.model?.projectId, width, height, ...rooms.map((placed) => `${placed.room.id} ${placed.x} ${placed.y}`)].join('|')
    if (of !== drawnFor) {
      zoom.reset()
      picked = null
    }
    drawnFor = of
    const { svg, ...at } = drawPlacePlan(doc, rooms, { place: state.placeName, width, height, pad: HOME_PLAN_PAD, pins: (thing) => lucideBody(thingIcon(thing.name)), picked, view: zoom.view })
    drawn = at
    planDrawing.replaceChildren(svg)
    zoom.drawn(at.tile)
    zoom.attach(planDrawing, drawRoomsPlan)
    drawPicked(state)
  }
  /** What it is, which room it is in where there are several, and that a press opens it. */
  const pickedRow = (state: HomeState, thing: HomeThing): HTMLElement => {
    const row = thingRow(thing, thing.description ?? undefined, (state.model?.rooms.length ?? 0) > 1 ? roomName(state, thing.roomId) : undefined)
    row.append(h(doc, 'span', 'fp-row-trail', {}, [iconEl(doc, 'chevron-right')]))
    return row
  }
  // The picked thing's row under the plan, or what a marker is for and how many things have none.
  const pickedCard = h(doc, 'div', 'fp-plan-thing', { id: 'home-plan-thing', role: 'status', hidden: '' })
  const drawPicked = (state: HomeState): void => {
    const things = state.things?.things ?? []
    const thing = picked === null ? undefined : things.find((one) => one.id === picked)
    const marked = drawn?.markers.length ?? 0
    pickedCard.hidden = planDrawing.hidden || marked === 0
    const say = thing ? `thing ${thing.id}` : mapHint(marked, things.length)
    if (pickedCard.hidden || pickedCard.dataset['says'] === say) return
    pickedCard.dataset['says'] = say
    pickedCard.replaceChildren(thing
      ? pickedRow(state, thing)
      : h(doc, 'p', 'fp-plan-hint', {}, [say]))
  }
  planDrawing.addEventListener('click', (event) => {
    const at = drawn
    if (!at || !(at.tile > 0)) return
    const { clientX: x, clientY: y } = event
    const box = planDrawing.getBoundingClientRect()
    const near = at.markers
      .map((marker) => ({ id: marker.id, far: Math.hypot(marker.x - (x - box.left), marker.y - (y - box.top)) }))
      .sort((a, b) => a.far - b.far)[0]
    if (near && near.far <= MARKER_TAP_PX) {
      picked = near.id
      drawRoomsPlan()
      return
    }
    // A tap beside the markers puts the picked one down first.
    if (picked !== null) {
      picked = null
      drawRoomsPlan()
      return
    }
    // A name is its own room's, wherever it was put to keep clear of the dots.
    const named = Array.from(planDrawing.querySelectorAll<SVGGElement>('.fp-labels > [data-room]')).find((name) => {
      const plate = name.getBoundingClientRect()
      return x >= plate.left && x <= plate.right && y >= plate.top && y <= plate.bottom
    })
    const id = named?.dataset['room'] ?? roomAt(lastState?.floors?.plan ?? [], (x - box.left - at.offX) / at.tile, (y - box.top - at.offY) / at.tile)
    const room = lastState?.model?.rooms.find((candidate) => candidate.id === id)
    if (room) handlers.openRoom(room)
  })
  /**
   * The plan: the empty one's dots and sentence for a place with no rooms, the dots alone while its rooms' floors are
   * read and then the rooms. With rooms and no floor to draw it gives way to them, as while the place itself is read.
   */
  const drawPlan = (state: HomeState): void => {
    const empty = state.model !== null && state.model.rooms.length === 0
    const rooms = !empty && (state.floors?.plan.length ?? 0) > 0
    const reading = !empty && !rooms && (state.floors?.reading ?? false)
    plan.hidden = !empty && !rooms && !reading
    if (!rooms) pickedCard.hidden = true
    plan.classList.toggle('is-empty', !rooms)
    planDots.hidden = rooms
    planSay.hidden = !empty
    planDrawing.hidden = !rooms
    if (!rooms) drawnFor = ''
    // The drawing of the rooms names itself.
    if (empty) {
      plan.setAttribute('role', 'img')
      plan.setAttribute('aria-label', emptyPlanLabel(state.placeName))
    } else {
      plan.removeAttribute('role')
      plan.removeAttribute('aria-label')
    }
    drawDots()
    drawRoomsPlan()
  }
  const view = doc.defaultView
  if (view && 'ResizeObserver' in view) {
    new view.ResizeObserver(() => {
      drawDots()
      // Its height is the drawing's own, so only a new width is drawn again.
      if (plan.clientWidth !== drawnWidth) drawRoomsPlan()
    }).observe(plan)
  }

  const look = goButton(doc, 'home-look-around', 'orbit', [
    h(doc, 'span', 'is-narrow', {}, [HOME_COPY.see3d]), h(doc, 'span', 'is-wide', {}, [HOME_COPY.viewAndEdit]),
  ], () => handlers.lookAround())
  const ask = goButton(doc, 'home-ask-ai', 'message-circle-question', [HOME_COPY.askAi], () => handlers.askAi?.())
  const edit = goButton(doc, 'home-edit', 'pencil', [HOME_COPY.edit], () => handlers.edit?.())
  // On a headset's browser, the place's headset editor under the plan. A link: the editor is a page of its own.
  const vr = h(doc, 'a', 'fp-btn is-secondary is-block fp-home-look', { id: 'home-vr-editor', hidden: '' }, [
    iconEl(doc, 'rectangle-goggles'),
    h(doc, 'span', 'fp-btn-label', {}, [EDIT_IN_VR]),
  ])

  // A tripod capture kept on this phone (A27f): one row under the plan, Carry on opening Tripod.
  const paused = h(doc, 'div', 'fp-list fp-home-paused', { id: 'home-tripod-kept', hidden: '' })
  const drawPaused = (spots: number): void => {
    paused.hidden = spots <= 0
    if (spots <= 0) {
      paused.replaceChildren()
      return
    }
    const carryOn = fpButton(doc, { label: TRIPOD_COPY.carryOn, kind: 'secondary', onClick: () => handlers.way('tripod') })
    carryOn.id = 'home-carry-on'
    carryOn.classList.add('is-small')
    const tile = h(doc, 'span', 'fp-home-paused-tile', { 'aria-hidden': 'true' }, [iconEl(doc, 'rotate-3d', 22)])
    paused.replaceChildren(fpRow(doc, { title: tripodRow(spots, STATION_MIN), thumb: tile, trailing: { kind: 'control', element: carryOn } }))
  }

  const roomsList = h(doc, 'div', 'fp-home-rooms', { id: 'home-rooms' })

  // ── Things in Home (A23) ──
  const searchInput = h(doc, 'input', 'fp-input-el fp-search-input', {
    id: 'home-search-input',
    type: 'search',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
  })
  const clearSearch = h(doc, 'button', 'fp-search-clear', { type: 'button', id: 'home-search-clear', hidden: '' }, [THINGS_COPY.clear])
  const search = h(doc, 'div', 'fp-search', { role: 'search', id: 'home-search', hidden: '' }, [iconEl(doc, 'search'), searchInput, clearSearch])
  // Rooms until the person picks another: the plan is what a scan makes.
  let chosen: HomeList | null = null
  let showing: HomeList = 'rooms'
  const segments = fpSegments(doc, {
    label: `${THINGS_COPY.details}, ${THINGS_COPY.rooms} or ${THINGS_COPY.things}`,
    options: [{ label: THINGS_COPY.details, icon: 'info' }, { label: THINGS_COPY.rooms, icon: 'room-outline' }, { label: THINGS_COPY.things, icon: 'box' }],
    selected: 1,
    onChange: (index) => {
      chosen = LISTS[index] ?? 'rooms'
      if (lastState) drawLists(lastState)
      drawAnswers()
    },
  })
  const placesList = h(doc, 'div', 'fp-home-places', { id: 'home-places', hidden: '' })
  let placesShownPane: PlacesPane | null = null
  /** The place last drawn. */
  let drawnPlace: string | null = null
  const detailsTab = h(doc, 'div', 'fp-home-tab', { id: 'home-tab-details', hidden: '' })
  let details: PlaceDetails | null = null
  const switcher = segments.element
  switcher.id = 'home-switch'
  switcher.classList.add('fp-home-switch')
  switcher.hidden = true
  const thingsList = h(doc, 'div', 'fp-home-things', { id: 'home-things', hidden: '' })
  const answersOffline = h(doc, 'p', 'fp-home-offline', { id: 'home-search-offline', hidden: '' }, [iconEl(doc, 'cloud-off', 16), h(doc, 'span', '', {}, [THINGS_COPY.offline])])
  const answersSay = h(doc, 'p', 'fp-home-found', { id: 'home-search-say', role: 'status', 'aria-live': 'polite' })
  const answersList = h(doc, 'div', 'fp-home-answers-list', { id: 'home-search-list' })
  const answers = h(doc, 'div', 'fp-home-answers', { id: 'home-search-answers', hidden: '' }, [answersOffline, answersSay, answersList])
  const thumbs = thingThumbs(doc, (photo) => handlers.thingPhoto(photo))

  // ── The ways to scan ──
  const waysHeading = h(doc, 'h2', 'fp-sr-only', { id: 'home-ways-heading' }, [HOME_COPY.ways])
  const ways = new Map<WayId, HTMLButtonElement>()
  for (const way of WAYS) {
    if (handlers.picoOptions && way.id === 'tripod') continue
    const press = (): void => {
      if (ways.get(way.id)?.getAttribute('aria-disabled') === 'true') return
      // Photo-real on this iPhone is wired by its own module.
      if (way.id === 'iphone') return
      closeWays()
      handlers.way(way.id)
    }
    // A headset imports what another device recorded: it has no camera of its own to open here.
    const display = !handlers.picoOptions ? way
      : way.id === 'video' ? { ...way, title: 'Import video' }
      : way.id === 'photos' ? { ...way, title: 'Import photos' }
      : way
    ways.set(way.id, GRID_WAYS.has(way.id) ? wayButton(doc, display, press) : wayRow(doc, display, press))
  }
  const waysOn = h(doc, 'ul', 'fp-ways', { 'aria-labelledby': 'home-ways-heading', id: 'home-ways' })
  const offReason = h(doc, 'p', 'fp-ways-note', { id: 'home-ways-off-why', hidden: '' })
  const waysOffList = h(doc, 'ul', 'fp-ways')
  const waysOff = h(doc, 'div', 'fp-ways-off', { role: 'group', 'aria-describedby': 'home-ways-off-why', id: 'home-ways-off', hidden: '' }, [waysOffList])
  const rebuildNote = h(doc, 'p', 'fp-ways-note', { id: 'home-ways-rebuild', hidden: '' })
  // What is not a way to scan this room: a note with a photo, and one map made by two devices.
  let quickOpening = false
  const quick = menuButton(doc, 'home-quick-capture', { icon: 'camera', title: HOME_COPY.quick, line: HOME_COPY.quickLine }, () => {
    const state = lastState
    if (!state || quickOpening) return
    closeWays()
    quickOpening = true
    void import('./quick-capture.ts')
      .then(async ({ openQuickCapture }) => {
        if (container.isConnected && !container.hidden) await openQuickCapture(doc, state)
      })
      .catch(() => showToast(doc, { kind: 'err', message: 'Could not open Quick capture. Check sign-in, connection and local storage.' }))
      .finally(() => { quickOpening = false })
  })
  const { sharedRoom } = handlers
  const waysAlso = h(doc, 'ul', 'fp-ways fp-ways-also', { id: 'home-ways-also', 'aria-label': HOME_COPY.also }, [
    h(doc, 'li', '', {}, [quick]),
    sharedRoom ? h(doc, 'li', '', {}, [menuButton(doc, 'home-shared-room', { icon: 'smartphone', title: HOME_COPY.sharedRoom, line: HOME_COPY.sharedRoomLine }, () => {
      closeWays()
      sharedRoom()
    })]) : null,
  ])
  const waysPanel = h(doc, 'div', 'fp-ways-panel', { id: 'home-ways-panel', hidden: '' }, [waysHeading, waysOn, rebuildNote, waysOff, waysAlso])
  const waysMore = h(doc, 'button', 'fp-ways-more ci-icon-button', {
    type: 'button', id: 'home-ways-more', 'aria-label': HOME_COPY.moreWays, title: HOME_COPY.moreWays, 'aria-expanded': 'false', 'aria-controls': 'home-ways-panel',
  }, [iconEl(doc, 'chevron-down')])
  // Open, it is a layer: Back, Escape, a press outside it and a way chosen each close it.
  let waysLayer: LayerHandle | null = null
  const closeWays = (): void => waysLayer?.dismiss()
  const openWays = (): void => {
    if (waysLayer?.open) return
    waysPanel.hidden = false
    waysMore.setAttribute('aria-expanded', 'true')
    waysLayer = backStack().push({
      close: () => {
        waysPanel.hidden = true
        waysMore.setAttribute('aria-expanded', 'false')
        waysLayer = null
      },
    })
  }
  waysMore.addEventListener('click', () => {
    if (waysLayer?.open) closeWays()
    else openWays()
  })
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !waysLayer?.open) return
    event.preventDefault()
    closeWays()
    waysMore.focus()
  })
  container.addEventListener('pointerdown', (event) => {
    if (waysLayer?.open && !pinned.contains(event.target as Node)) closeWays()
  })
  // The ways outside that list are rows of the page.
  const rowWays = [...ways].filter(([id]) => !GRID_WAYS.has(id)).map(([, row]) => row)
  const moreWays = h(doc, 'ul', 'fp-list fp-home-more-ways', { id: 'home-more-ways', 'aria-labelledby': 'home-ways-heading' },
    rowWays.map((row) => h(doc, 'li', 'fp-list-item', {}, [row])))

  const extras = h(doc, 'div', 'fp-home-extras', { id: 'home-extras' })

  // For someone with nothing scanned yet: a home with rooms has its own to look around in.
  const simulate = simulationLink(doc, 'start-simulation')

  const roomsTab = h(doc, 'div', 'fp-home-tab', { id: 'home-tab-rooms' }, [plan, pickedCard, vr, paused, roomsList, moreWays, simulate])
  const thingsTab = h(doc, 'div', 'fp-home-tab', { id: 'home-tab-things', hidden: '' }, [search, answers, thingsList])
  const body = h(doc, 'div', 'fp-page-body', { id: 'home-body' }, [
    banner,
    notices,
    placeHead,
    meta,
    switcher,
    detailsTab,
    roomsTab,
    thingsTab,
    placesList,
    extras,
  ])
  body.addEventListener('scroll', () => setTopBarScrolled(topbar, body.scrollTop > 0), { passive: true })

  // The bar: what to scan with, then the three ways on from a scanned place.
  const pico = handlers.picoOptions
    ? fpButton(doc, { label: 'Other ways to scan', kind: 'primary', onClick: handlers.picoOptions })
    : null
  if (pico) {
    pico.id = 'home-pico-options'
    pico.hidden = true
  }
  startButton.classList.remove('is-block')
  const scan = h(doc, 'div', 'fp-home-scan', {}, [startButton, pico, waysMore])
  const goes = h(doc, 'div', 'fp-home-goes', { role: 'group', 'aria-label': HOME_COPY.thisPlace, hidden: '' }, [look, ask, edit])
  const pinned = h(doc, 'div', 'fp-pinned fp-home-actions', {}, [waysPanel, offReason, h(doc, 'div', 'fp-home-bar', {}, [scan, goes])])
  if (doc.defaultView) watchDrafts(doc.defaultView)
  // Fetch the lazy UI on the first connected Home visit so the service worker
  // can keep its hashed assets before the first field capture.
  if (doc.defaultView?.navigator?.onLine) void import('./quick-capture.ts').catch(() => {})

  container.replaceChildren(topbar, body, pinned)

  let lastLive: boolean | null = null

  const roomName = (state: HomeState, id: string): string =>
    state.model?.rooms.find((room) => room.id === id)?.name ?? unnamedRoom(state)

  /** A room nobody named: the place's own name while it is the only one. */
  const unnamedRoom = (state: HomeState): string => (state.model?.rooms.length === 1 ? state.placeName : HOME_COPY.noRoom)

  /** A thing's row on Things or in the answers: its photo, its name and `line`, opening its sheet. */
  const thingRow = (thing: HomeThing, line: string | undefined, more?: string): HTMLElement => {
    const row = fpRow(doc, {
      title: thingTitle(thing.label),
      ...(line ? { secondary: line } : {}),
      thumb: thumbs.thumb(thing),
      onClick: () => handlers.openThing(thing),
    })
    row.dataset.thing = thing.id
    if (more) row.querySelector('.fp-row-main')?.append(h(doc, 'span', 'fp-row-meta', {}, [more]))
    return row
  }

  /** The search's answers, drawn as each letter is typed (A23b to A23d). */
  const drawAnswers = (): void => {
    const state = lastState
    const typed = searchInput.value
    const searching = showing === 'things' && searchWords(typed).length > 0
    container.classList.toggle('is-searching', searching)
    clearSearch.hidden = typed.length === 0
    answers.hidden = !searching
    if (!searching || !state) {
      answersSay.textContent = ''
      answersList.replaceChildren()
      return
    }
    const known = state.things ?? null
    answersOffline.hidden = !known?.fromPhone
    if (!known) {
      answersSay.textContent = ''
      answersList.replaceChildren()
      return
    }
    const words = typedWords(typed)
    const found = searchThings(known.things, typed)
    answersSay.classList.toggle('is-none', found.length === 0)
    answersSay.textContent = found.length ? thingsCalled(found.length, words) : nothingCalled(words, state.placeName)
    const now = state.now ?? Date.now()
    answersList.replaceChildren(...(found.length ? [fpList(doc, found.map((thing) => thingRow(thing, seenIn(roomName(state, thing.roomId), thing.seenAt, now))))] : []))
  }

  const drawPlacesList = (view: PlacesView | undefined): void => {
    if (placesList.hidden || !view) return
    const places = placesShownPane ? undefined : handlers.places?.()
    if (places) {
      placesShownPane = placesPane(doc, places)
      placesList.replaceChildren(
        ...(handlers.newPlace ? [newPlaceButton(doc, 'home-new-place', () => handlers.newPlace?.())] : []),
        placesShownPane.element,
      )
    }
    placesShownPane?.update(view)
  }

  /** A room's things as they are read through: by name. */
  const byName = (things: readonly HomeThing[]): HomeThing[] =>
    [...things].sort((a, b) => thingTitle(a.label).localeCompare(thingTitle(b.label)))

  let placesWere = false
  /** The tab that shows: Details, Rooms or Things (A07, A23). With no place chosen, the places to choose from. */
  const drawLists = (state: HomeState): void => {
    const rooms = state.model?.rooms ?? []
    const hasRooms = rooms.length > 0
    const about = state.details ?? null
    showing = chosen ?? 'rooms'
    if ((showing === 'details' && !about) || (showing === 'things' && !hasRooms && !about)) showing = 'rooms'
    segments.select(LISTS.indexOf(showing))
    // The Home a first save will create has nothing to say of itself yet.
    const [aboutTab] = Array.from(switcher.children) as HTMLElement[]
    if (aboutTab) aboutTab.hidden = !about
    switcher.hidden = !hasRooms && !about
    placesList.hidden = !(state.model === null && state.places?.current === null && state.places.cards.length > 0)
    drawPlacesList(state.places)
    if (placesWere === placesList.hidden) {
      placesWere = !placesList.hidden
      if (!placesWere) {
        // The map goes with the list.
        placesShownPane?.dispose()
        placesShownPane = null
        placesList.replaceChildren()
      }
      handlers.placesShown?.(placesWere)
    }
    detailsTab.hidden = showing !== 'details'
    roomsTab.hidden = showing !== 'rooms'
    thingsTab.hidden = showing !== 'things'
    if (about && !detailsTab.hidden) {
      const does = details ? undefined : handlers.details?.()
      if (does) {
        details = placeDetails(doc, does)
        detailsTab.replaceChildren(details.element)
      }
      details?.update(about)
    }
    search.hidden = !hasRooms
    if (!hasRooms && searchInput.value) searchInput.value = ''
    roomsList.hidden = !hasRooms
    thingsList.hidden = false
    thingsList.replaceChildren()
    const known = state.things ?? null
    if (thingsTab.hidden || (hasRooms && !known)) return
    if (!known || known.things.length === 0) {
      thingsList.append(h(doc, 'p', 'fp-t-secondary fp-home-things-empty', { id: 'home-things-empty' }, [THINGS_COPY.empty]))
      return
    }
    const now = state.now ?? Date.now()
    const grouped = thingsByRoom(known.things, rooms.map((room) => room.id))
    if (grouped.check.length) {
      const check = fpRow(doc, { title: checkTheseCount(grouped.check.length), icon: 'circle-help', trailing: { kind: 'chevron' }, onClick: () => handlers.checkThese() })
      check.id = 'home-things-check'
      thingsList.append(fpList(doc, [check]))
    }
    // One room's things need no room's name over them.
    const oneRoom = rooms.length === 1
    for (const group of grouped.rooms) {
      const name = roomName(state, group.roomId)
      const count = group.things.length
      thingsList.append(
        ...(oneRoom ? [] : [h(doc, 'div', 'fp-things-head', { 'data-room': group.roomId }, [
          h(doc, 'h3', 'fp-things-room', {}, [name]),
          h(doc, 'span', 'fp-things-count', { 'aria-label': `${count} ${count === 1 ? 'thing' : 'things'}` }, [String(count)]),
        ])]),
        fpList(doc, byName(group.things).map((thing) => thingRow(
          thing,
          thing.description ?? undefined,
          thing.scanIds.length >= 2 ? seenInScans(thing.scanIds.length, thing.seenAt, now) : undefined,
        )), name),
      )
    }
  }

  searchInput.addEventListener('input', () => drawAnswers())
  clearSearch.addEventListener('click', () => {
    searchInput.value = ''
    drawAnswers()
    searchInput.focus()
  })

  /** The rows' footprints, filled in as the floors are read. */
  let roomThumbs: Array<{ room: HomeRoom, tile: HTMLElement }> = []
  const roomThumb = (room: HomeRoom): HTMLElement => {
    const tile = h(doc, 'span', 'fp-thumb-room', { 'aria-hidden': 'true' })
    roomThumbs.push({ room, tile })
    return tile
  }
  const drawThumbs = (floors: HomeFloors | null | undefined): void => {
    for (const { room, tile } of roomThumbs) {
      const floor = floors?.rooms.get(room.id)
      tile.replaceChildren(floor
        ? drawFootprint(doc, floor, { preset: 'thumb', state: room.linedUp ? 'finished' : 'notLinedUp' }).svg
        : iconEl(doc, 'house', 22))
    }
  }

  const drawRooms = (state: HomeState): void => {
    roomThumbs = []
    const model = state.model
    const rooms = model?.rooms ?? []
    const now = state.now ?? Date.now()
    const name = (room: HomeRoom): string => room.name ?? unnamedRoom(state)
    const pillsOf = (room: HomeRoom): HTMLElement[] => {
      const pills: HTMLElement[] = []
      // A scan of the room being sent now reads Sending (info); one still waiting, Waiting to send (warning).
      if (room.sending > 0) pills.push(fpPill(doc, { label: HOME_COPY.sending, kind: 'info' }))
      if (room.waiting > room.sending) pills.push(fpPill(doc, { label: HOME_COPY.waiting, kind: 'warning' }))
      if (room.building) pills.push(fpPill(doc, { label: HOME_COPY.building, kind: 'info' }))
      return pills
    }

    const rowOf = (room: HomeRoom, apart: boolean): HTMLElement => {
      // A room still building says so with its pill in place of when it was scanned (A07: Kitchen / 13 things.).
      const when = room.scannedAt === null || room.building ? null : scannedWhen(room.scannedAt, now)
      // The heading over the rooms that sit apart says it for each of them. A place's only room has none to line up with.
      const line = roomMeta(room.things, when, room.linedUp || apart || rooms.length < 2)
      const row = fpRow(doc, {
        title: name(room),
        secondary: line || undefined,
        thumb: roomThumb(room),
        pills: pillsOf(room),
        ...(apart ? {} : { trailing: { kind: 'chevron' as const } }),
        onClick: () => handlers.openRoom(room),
      })
      row.dataset.room = room.id === NO_ROOM_ID ? NO_ROOM_ID : room.id
      return row
    }

    // Each room is listed once. Those not lined up yet come last, with what that means said once over them and Line up
    // beside each: only with two rooms or more (the model leaves the tray empty otherwise).
    const apart = model?.tray ?? []
    const placed = rooms.filter((room) => !apart.includes(room))
    roomsList.replaceChildren(
      ...(placed.length ? [fpList(doc, placed.map((room) => rowOf(room, false)), HOME_COPY.rooms)] : []),
      ...(apart.length ? [h(doc, 'section', 'fp-home-tray', { 'aria-labelledby': 'home-tray-heading' }, [
        h(doc, 'h2', 'fp-t-heading fp-h-section', { id: 'home-tray-heading' }, [HOME_COPY.trayHeading]),
        h(doc, 'p', 'fp-page-meta', { id: 'home-tray-line' }, [HOME_COPY.trayLine]),
        h(doc, 'ul', 'fp-list', {}, apart.map((room) => {
          const lineUp = fpButton(doc, { label: HOME_COPY.lineUp, kind: 'secondary', onClick: () => handlers.lineUp(room) })
          lineUp.classList.add('is-small')
          lineUp.setAttribute('aria-label', `${HOME_COPY.lineUp}, ${name(room)}`)
          return h(doc, 'li', 'fp-list-item fp-home-apart', {}, [rowOf(room, true), lineUp])
        })),
      ])] : []),
    )
    drawThumbs(state.floors)
  }

  const drawWays = (state: HomeState): void => {
    const live = state.live
    if (lastLive !== live) {
      // With no live scanning, Tripod control is what the bar scans with and the ways that need it are set apart.
      const tripod = ways.get('tripod')
      const listed = [...ways].filter(([id]) => GRID_WAYS.has(id) && (live || id !== 'tripod'))
      const items = (which: (id: WayId) => boolean): HTMLElement[] =>
        listed.filter(([id]) => which(id)).map(([, button]) => h(doc, 'li', '', {}, [button]))
      waysOn.replaceChildren(...items((id) => live || !LIVE_WAYS.has(id)))
      waysOffList.replaceChildren(...(live ? [] : items((id) => LIVE_WAYS.has(id))))
      for (const [id, button] of ways) setWayOff(button, !live && LIVE_WAYS.has(id))
      tripod?.classList.toggle('is-lead', !live)
      if (tripod && !live) startButton.after(tripod)
      startButton.hidden = !live
      if (pico) pico.hidden = live
      lastLive = live
    }
    // What tripod photos can't do here is said where Tripod control leads.
    if (live) waysOn.after(rebuildNote)
    else offReason.after(rebuildNote)
    waysOff.hidden = live
    offReason.hidden = live
    // Over a plain http link nothing can scan as you walk, whatever the device: the link is why, as the boot found
    // (src/main.ts). The desktop app keeps its own words, as it does there. A computer is no phone, in a browser or in
    // the desktop app.
    const insecure = doc.defaultView?.isSecureContext === false && !isDesktopShell()
    offReason.textContent = live ? ''
      : insecure ? HOME_COPY.needsHttps
      : headsetGuidance(doc) ? 'Live tracking unavailable'
      : isDesktopShell() || isComputerBrowser(doc) ? HOME_COPY.noLiveHere
      : namingDevice(HOME_COPY.noLiveScanning)
    // A server that can't build rooms from Tripod control, Photos and Video says so under them.
    rebuildNote.hidden = state.rebuilds !== 'no'
    rebuildNote.textContent = rebuildNote.hidden ? '' : cantRebuildLine(state.serverName)
  }

  // One card at a time at the top of Home, which it pushes down (A33). It is drawn again only when what it says changes,
  // so its open Details and the focus on its button outlive Home's other redraws.
  let bannerSaid = ''
  const drawBanner = (state: HomeState): void => {
    const problem = state.problem
    const said = problem ? JSON.stringify([problem, state.serverName, state.serverAddress, state.sendsLater !== false]) : ''
    if (said === bannerSaid) return
    bannerSaid = said
    banner.replaceChildren(...(problem ? [serverCard(doc, problem, state, handlers)] : []))
    banner.hidden = !problem
  }

  const update = (state: HomeState): void => {
    drawBanner(state)
    // The card says which of the two it is; the top bar's Offline is the phone's own.
    setTopBarOffline(doc, topbar, state.problem ? state.problem.kind === 'offline' : state.offline)

    placeName.textContent = state.placeName
    // With none chosen the places are on the page: there is no name to show, and nothing to unfold.
    const choosing = state.places?.current === null && state.model === null && state.places.cards.length > 0
    placesTitle.hidden = !choosing
    placeHead.hidden = choosing
    container.setAttribute('aria-labelledby', choosing ? 'home-places-title' : 'home-place-name')
    share.hidden = !(state.placeActions && state.canShare)
    const model = state.model
    const rooms = model?.rooms.length ?? 0
    meta.textContent = model ? placeMeta(rooms, model.things) : ''
    meta.hidden = !model

    // The privacy policy and the simulated room are for a home that is still empty. Settings has the policy too.
    container.classList.toggle('has-rooms', rooms > 0)
    simulate.hidden = !model || rooms > 0

    // Another place opens on its rooms.
    const place = state.places?.current ?? model?.projectId ?? null
    if (place !== null) {
      if (chosen === 'details' && drawnPlace !== null && drawnPlace !== place) chosen = null
      drawnPlace = place
    }
    lastState = state
    drawPlan(state)
    look.hidden = rooms === 0 || state.offline || state.noServer
    ask.hidden = look.hidden || !state.canAsk || !state.placeActions
    edit.hidden = look.hidden || !state.canEdit
    goes.hidden = look.hidden
    vr.hidden = look.hidden || !state.vrEditor
    if (state.vrEditor) vr.setAttribute('href', state.vrEditor)
    else vr.removeAttribute('href')
    drawPaused(state.noServer || handlers.picoOptions ? 0 : state.tripodKept ?? 0)

    drawRooms(state)
    drawWays(state)
    searchInput.placeholder = findThingIn(state.placeName)
    searchInput.setAttribute('aria-label', findThingIn(state.placeName))
    drawLists(state)
    drawAnswers()
  }

  const drawFloors = (floors: HomeFloors | null): void => {
    if (!lastState) return
    lastState = { ...lastState, floors }
    drawPlan(lastState)
    drawThumbs(floors)
  }

  const drawPlaces = (places: PlacesView): void => {
    if (!lastState) return
    lastState = { ...lastState, places }
    drawPlacesList(places)
  }

  const showList = (list: HomeList): void => {
    chosen = list
    if (lastState) drawLists(lastState)
    drawAnswers()
    body.scrollTop = 0
  }

  // Newest first, under the server's card. Home's redraws leave them alone: only a card's own buttons close it.
  const notice = (next: HomeNotice): void => {
    const card = noticeCard(doc, next, () => {
      card.remove()
      notices.hidden = notices.children.length === 0
    })
    for (const older of [...notices.children]) {
      if ((older as HTMLElement).dataset.notice === next.id) older.remove()
    }
    notices.prepend(card)
    notices.hidden = false
  }

  return {
    element: container, extras, update, drawFloors, drawPlaces, openWays, showList, notice,
    search: (words) => {
      searchInput.value = words
      showList('things')
    },
  }
}
