/**
 * The camera during a walk (A09 to A12). The fitted camera leaves space below or to the right
 * for status, coaching, the live footprint and actions. Only the scene and aim use camera coordinates.
 * Older providers can still supply a centred or full-screen image (tests/mock-native-ar.spec.ts).
 *
 * This module draws and says; it decides nothing. src/main.ts feeds it the coach's line (src/capture/coach.ts), the
 * verdict, the counts and the footprint each tick. Things (`#things-btn`) opens the Things sheet and More
 * (`#scan-more-btn`) the More sheet (A13, A14: ./walk-sheets.ts); Finish is `#stop-scan-btn` and the shutter `#capture-btn`.
 * A tap on a dot or its name, or on a count bubble, is handed to src/main.ts by its keys (A12).
 *
 * Add a thing (A13) is a mode of this HUD: the coach plate says "Point at the thing and tap it." under the label Add a
 * thing, a crosshair marks the middle of the view and the well holds one Cancel. The tap itself goes to the camera.
 */
import type { CoachLine, CoachVerdict, SendingState } from '../../capture/coach.ts'
import { arcLabel, viewProgress, viewSummary, type PhotoGuide } from '../../capture/room-photo-views.ts'
import type { RoomCoverage } from '../../capture/room-coverage.ts'
import type { MissingSweep } from '../../capture/room-sweep.ts'
import type { WorldDetection } from '../../spatial/resolver.ts'
import { thingIsUnsure } from '../detection-facts.ts'
import type { LucideName } from '../icons.ts'
import { followCamera } from './camera-bounds.ts'
import { CAMERA_COPY, thingsLabel, timerLabel, timerText } from './camera-copy.ts'
import { WALK_COPY } from './walk-copy.ts'
import { h, iconEl } from './dom.ts'
import {
  FOOTPRINT_LEGEND,
  FootprintView,
  fpFootprintLegend,
  type FootprintInfo,
  type FootprintOptions,
  type FootprintRoom,
  type FootprintThing,
} from './footprint.ts'
import { PlanZoom } from './plan-zoom.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import { showToast, type ToastKind } from './toast.ts'

export interface CameraState {
  /** From the Scan a room tap until the AR session has started (A09b): no timer and no Sending pill. */
  loading: boolean
  /** The Recording timer, in ms. */
  walkMs: number
  sending: SendingState
  coach: CoachLine
  /** The re-anchor flow's held line, under the sentence (the kit's marks-mode line), or null. */
  hint: string | null
  /** Outstanding alignment, independent of photo inference events and the upload indicator. */
  frameNotice?: string | null
  /** New room in Home. */
  context: string
  things: number
  verdict: CoachVerdict
  sweep?: MissingSweep | null
  photos?: PhotoGuide | null
  coverage?: RoomCoverage
  /** Present only during a usable, actively recording room frame. */
  recordingEpoch?: number
  /** Points in the walk's cloud, for tests: `data-points`, set from the first update after the camera is ready. */
  points: number
  /** Auto photos is off in Developer tools, so the shutter shows (decision 6). */
  shutter: boolean
}

export interface CameraHandlers {
  /** The Sending pill: the Sending sheet, or, where it says No 3D photos, turning them on. */
  sending(): void
  /** Things: the Things sheet. */
  things(): void
  /** More: the More sheet. */
  more(): void
  /** A tap on a dot or its name: the thing's card. */
  thing(key: string): void
  /** A tap on a count bubble: the Things sheet on the things it stands for. */
  bubble(keys: readonly string[]): void
  /** Cancel, while Add a thing waits for its tap. */
  cancelAdding(): void
}

export interface CameraHud {
  readonly element: HTMLElement
  /** The footprint panel's button: a toast sits 12 px above it. */
  readonly panel: HTMLButtonElement
  /** Shows the HUD over whatever is behind it. */
  show(): void
  hide(): void
  update(state: CameraState): void
  /** Draws the live footprint in the panel, and in the map sheet while it is open. */
  drawFootprint(room: FootprintRoom, options: Omit<FootprintOptions, 'preset'>, nowMs: number): FootprintInfo
  /** One event line, as a toast above the footprint panel. */
  say(text: string, kind?: ToastKind): void
  /** Opens the map sheet (A10b) over the running camera. */
  openMap(): void
  roomActions?: () => HTMLElement | undefined
  /** The Photos paused pill along the top, while Pause photos is on. */
  setPhotosPaused(paused: boolean): void
  /** Add a thing's mode with the plate's line (the instruction, or the miss), or null to leave it. */
  setAdding(line: string | null, title?: string): void
  /** A25b2: the success pill under the coach for 4 s, Lined up with Home, as a later room's walk begins. */
  linedUp(text: string): void
}

/** How long Lined up with Home stays under the coach. */
export const LINED_UP_MS = 4_000

/** The crosshair of Add a thing, as the kit draws it: sage on a Night casing, like the dots. */
const AIM_SVG = '<svg width="64" height="64" viewBox="-32 -32 64 64" aria-hidden="true" focusable="false">'
  + '<g class="fp-aim-case"><circle r="19"/><path d="M0 -29V-11M0 11V29M-29 0H-11M11 0H29"/></g>'
  + '<g class="fp-aim-line"><circle r="19"/><path d="M0 -29V-11M0 11V29M-29 0H-11M11 0H29"/></g>'
  + '<circle class="fp-aim-pip" r="3.5"/></svg>'

const COACH_ICONS: Partial<Record<CoachLine['icon'] & string, LucideName>> = {
  moon: 'moon',
  'locate-off': 'locate-off',
  'circle-check': 'circle-check',
}

/** Builds the HUD into `host` (`#ar-overlay`), hidden until `show()`. */
export function mountCamera(doc: Document, host: Element, handlers: CameraHandlers): CameraHud {
  // Keep elapsed time available on demand to screen readers without an on-screen recording badge.
  const timer = h(doc, 'span', 'fp-sr-only fp-cam-timer', { role: 'timer', 'aria-label': timerLabel(0) }, [
    h(doc, 'span', 'fp-pill-label', {}, [timerText(0)]),
  ])
  const sendingIcon = h(doc, 'span', 'fp-cam-sending-icon')
  const sendingWord = h(doc, 'span', 'fp-pill-label', {}, [CAMERA_COPY.sending])
  const sending = h(doc, 'button', 'fp-pill is-neutral is-glass has-icon is-tap fp-cam-sending', { type: 'button' }, [sendingIcon, sendingWord])
  sending.setAttribute('aria-haspopup', 'dialog')
  const pausedPill = h(doc, 'span', 'fp-pill is-neutral is-glass has-icon fp-cam-paused', {}, [
    iconEl(doc, 'pause', 16),
    h(doc, 'span', 'fp-pill-label', {}, [WALK_COPY.photosPaused]),
  ])
  pausedPill.hidden = true
  const more = h(doc, 'button', 'fp-cam-btn is-glass', {
    id: 'scan-more-btn',
    type: 'button',
    'aria-haspopup': 'dialog',
  }, [iconEl(doc, 'ellipsis'), h(doc, 'span', 'fp-cam-more-word', {}, [CAMERA_COPY.more])])

  const context = h(doc, 'div', 'fp-coach-ctx')
  const sentence = h(doc, 'div', 'fp-coach-line')
  const hint = h(doc, 'div', 'fp-coach-hint')
  hint.hidden = true
  const arcProgress = h(doc, 'div', 'fp-room-planes', { id: 'room-arc-progress', 'aria-live': 'off' })
  arcProgress.hidden = true
  const surfaces = h(doc, 'span', 'fp-room-planes', { id: 'room-plane-counts', 'aria-live': 'off' })
  surfaces.hidden = true
  const mapCounts = h(doc, 'div', 'fp-room-planes')
  const mapNext = h(doc, 'div', 'fp-room-next')
  const mapPhotos = h(doc, 'div', 'fp-room-photos')
  const mapViews = h(doc, 'div', 'fp-room-photos fp-room-angles')
  const mapSignal = h(doc, 'div', 'fp-room-coverage', {}, [mapCounts, mapNext, mapPhotos, mapViews])
  mapSignal.hidden = true
  const coach = h(doc, 'div', 'fp-coach is-glass', { 'aria-live': 'polite' }, [context, sentence, hint, arcProgress])

  const panelView = new FootprintView(doc, 'panel')
  const scale = h(doc, 'span', 'fp-radar-scale')
  const legend = h(doc, 'span', 'fp-cam-legend', {}, [surfaces, scale])
  const panel = h(doc, 'button', 'fp-cam-panel is-glass', {
    type: 'button', 'aria-label': CAMERA_COPY.mapButton,
  }, [panelView.el, legend])
  const metric = (name: string, value: number) => h(doc, 'span', 'fp-radar-metric', { 'data-observed': String(value > 0) }, [
    h(doc, 'span', 'fp-sr-only', {}, [name === 'Floor' ? 'Planes · ' : ' · ']),
    name + ' ', h(doc, 'strong', '', {}, [String(value)]),
  ])

  // Today's shutter, for a tester who turned Auto photos off in Developer tools (decision 6). Its look is today's.
  const shutter = h(doc, 'button', 'fp-cam-shutter', { id: 'capture-btn', type: 'button', 'aria-label': 'Capture' })
  shutter.append(iconEl(doc, 'camera', 28), h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }))
  shutter.hidden = true
  // The experimental live feed's badge (WEBRTC_LIVE_ENABLED): shown while it streams, a tap stops it.
  const live = h(doc, 'button', 'fp-pill is-success is-glass is-tap fp-cam-live', { id: 'rtc-stream-btn', type: 'button', 'aria-label': CAMERA_COPY.liveLabel }, [
    h(doc, 'span', 'fp-pill-dot', { 'aria-hidden': 'true' }),
    h(doc, 'span', 'fp-pill-label', {}, [CAMERA_COPY.live]),
  ])
  // A photo's result when the shutter took it, or a server action's (src/main.ts showInferDialog, showProcessingResult).
  // The photo's says it closes on a tap, in its header, where no scrolling list or toast can hide the words.
  const resultHint = h(doc, 'span', 'scan-signal-hint', { id: 'infer-dialog-hint' }, [CAMERA_COPY.tapToDismiss])
  resultHint.hidden = true
  const result = h(doc, 'div', 'fp-cam-result is-glass', { id: 'infer-dialog' }, [
    h(doc, 'div', '', { id: 'infer-dialog-header' }, [
      h(doc, 'span', '', { id: 'infer-dialog-title' }, ['Latest scan']),
      resultHint,
      h(doc, 'button', '', { id: 'infer-dialog-close', type: 'button', 'aria-label': 'Close' }, ['✕']),
    ]),
    h(doc, 'div', '', { id: 'infer-dialog-body' }),
  ])
  // Event lines are written here (src/ui/status-line.ts holds them) and shown as a toast; the element itself is not shown.
  const status = h(doc, 'span', 'fp-cam-status', { id: 'status-text' })
  status.hidden = true
  // ?debug=pose's readout of the camera's pose, as before.
  const pose = h(doc, 'div', '', { id: 'pose-readout', 'aria-hidden': 'true' })
  const badges = h(doc, 'div', 'fp-cam-badges', {}, [sending, pausedPill, live])
  const top = h(doc, 'div', 'fp-cam-top', {}, [timer, badges, h(doc, 'span', 'fp-cam-spacer'), more])

  const count = h(doc, 'span', 'fp-cam-count', {}, ['0'])
  const things = h(doc, 'button', 'fp-cam-things', { id: 'things-btn', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': thingsLabel(0) }, [
    iconEl(doc, 'box'),
    h(doc, 'span', 'fp-cam-things-word', { 'aria-hidden': 'true' }, [CAMERA_COPY.things]),
    count,
  ])
  count.setAttribute('aria-hidden', 'true')
  const finishIcon = h(doc, 'span', 'fp-cam-finish-icon')
  const finish = h(doc, 'button', 'fp-cam-finish', { id: 'stop-scan-btn', type: 'button' }, [
    finishIcon,
    h(doc, 'span', 'fp-cam-finish-label', {}, [CAMERA_COPY.finish]),
  ])
  // WebKit can leave focus on the previous control after a pointer click.
  // Give openSheet the right return target before any of these handlers run.
  for (const button of [sending, more, panel, things, finish]) {
    button.addEventListener('click', () => button.focus({ preventScroll: true }))
  }
  sending.addEventListener('click', () => handlers.sending())
  more.addEventListener('click', () => handlers.more())
  things.addEventListener('click', () => handlers.things())
  // Add a thing's way out, in the well's place while the mode is on.
  const cancel = h(doc, 'button', 'fp-btn is-secondary is-camera is-block fp-cam-cancel', { type: 'button' }, [
    h(doc, 'span', 'fp-btn-label', {}, [WALK_COPY.cancel]),
  ])
  cancel.hidden = true
  cancel.addEventListener('click', () => handlers.cancelAdding())
  const well = h(doc, 'div', 'fp-cam-well is-glass', {}, [things, finish, cancel])
  const aim = h(doc, 'div', 'fp-cam-aim')
  aim.innerHTML = AIM_SVG
  aim.hidden = true

  // Names and dots (src/ui/overlay.ts) are drawn here, under the glass, so they take the stage's Night colours.
  const marks = h(doc, 'div', 'fp-cam-marks')
  // A dot, its name and a bubble take taps; the rest of the layer lets them through to the camera.
  marks.addEventListener('click', (event) => {
    const mark = (event.target as Element | null)?.closest?.('.fp-ar') as HTMLElement | null
    if (!mark) return
    const keys = mark.dataset['keys']
    if (keys) handlers.bubble(keys.split('\n'))
    else if (mark.dataset['key']) handlers.thing(mark.dataset['key'])
  })
  // A25b2's pill, under the coach while it shows.
  const lined = h(doc, 'div', 'fp-cam-lined', { role: 'status' })
  let linedTimer: ReturnType<typeof setTimeout> | null = null
  const head = h(doc, 'div', 'fp-cam-head', {}, [top, coach, lined])
  const dock = h(doc, 'div', 'fp-cam-dock', {}, [panel, shutter, well])
  const controls = h(doc, 'div', 'fp-cam-controls', {}, [h(doc, 'div', 'fp-cam-grid', {}, [head, result, dock])])
  let stopObserving: (() => void) | undefined
  let detach: (() => void) | undefined
  const element = h(doc, 'div', 'fp-stage fp-camera', { id: 'camera-hud', 'data-verdict': 'needs-rescan' }, [
    marks, pose, aim, controls, status,
  ])
  element.hidden = true
  host.append(element)

  let shownCoach = ''
  let shownHint: string | null = null
  let shownSending: SendingState | null = null
  let ready = false
  let paused = false
  let mapSheet: SheetHandle | null = null
  let mapView: FootprintView | null = null
  /** Add a thing's line while the mode is on. */
  let adding: string | null = null
  let addingTitle: string = WALK_COPY.addThing
  let lastState: CameraState | null = null
  let lastRoom: { room: FootprintRoom, options: Omit<FootprintOptions, 'preset'> } | null = null

  const setSending = (state: SendingState, loading: boolean): void => {
    const key = loading ? 'none' : state
    if (key === shownSending) return
    shownSending = key
    sending.hidden = key === 'none'
    const warns = key === 'not-sending' || key === 'off'
    sending.classList.toggle('is-warning', warns)
    sending.classList.toggle('is-neutral', !warns)
    const icon = key === 'offline' || key === 'off' ? 'cloud-off' : key === 'not-sending' ? 'triangle-alert' : 'cloud-upload'
    sendingIcon.replaceChildren(iconEl(doc, icon, 16))
    const description = key === 'off' ? CAMERA_COPY.photosOff : key === 'offline' ? CAMERA_COPY.offline : key === 'not-sending' ? CAMERA_COPY.notSending : CAMERA_COPY.sending
    sending.title = description
    sendingWord.textContent = description
  }

  // Keep the shared instruction slot mutually exclusive, including the frame
  // in which tracking recovers and an alignment confirmation arrives.
  const showAlignment = (): void => {
    const available = !coach.classList.contains('is-block') && hint.hidden && adding === null
    lined.hidden = !available
    coach.classList.toggle('is-confirming', available && linedTimer !== null)
  }

  const setCoach = (state: CameraState): void => {
    // Add a thing takes the plate: its label, and its instruction or the miss.
    const line: CoachLine = adding === null ? state.coach : { id: 'adding', text: adding, kind: 'start', icon: null }
    const blocking = line.kind === 'block'
    const coverage = state.coverage
    const showArc = state.photos?.arc && (line.id === 'sweep-photo-arc' || state.photos.object)
    const hideArc = !showArc || adding !== null || blocking || !!state.hint || state.loading
    if (arcProgress.hidden !== hideArc) arcProgress.hidden = hideArc
    if (!arcProgress.hidden && state.photos?.arc) {
      const text = arcLabel(state.photos.arc)
      if (arcProgress.textContent !== text) arcProgress.textContent = text
    }
    // A hint can change at every pose. Keep the map and its scale stable as the coach changes.
    const hideLegend = !coverage || state.loading
    if (surfaces.hidden !== hideLegend) {
      surfaces.hidden = hideLegend
      if (hideLegend) panel.removeAttribute('aria-describedby')
      else panel.setAttribute('aria-describedby', 'room-plane-counts')
    }
    mapSignal.hidden = !coverage
    if (coverage) {
      if (mapCounts.textContent !== coverage.summary) {
        const counts = coverage.counts
        surfaces.classList.toggle('has-counts', !!counts)
        if (counts) surfaces.replaceChildren(
          metric('Floor', counts.floors), metric('Walls', counts.walls), metric('Ceiling', counts.ceilings),
        )
        else surfaces.textContent = coverage.summary
        mapCounts.textContent = coverage.summary
      }
      if (mapNext.textContent !== coverage.next) mapNext.textContent = coverage.next
      if (mapPhotos.textContent !== coverage.photos) mapPhotos.textContent = coverage.photos
      mapViews.hidden = !state.photos
      const views = state.photos ? viewSummary(state.photos) : ''
      if (mapViews.textContent !== views) mapViews.textContent = views
    }
    // The headset's card draws this as a bar (src/ar/xr-walk-hud.ts). The map's own lines are on the page only while it is open.
    const progress = state.photos ? viewProgress(state.photos) : null
    const done = progress ? `${progress.done}/${progress.total}` : ''
    if ((panel.dataset.views ?? '') !== done) panel.dataset.views = done
    const note = !blocking && !state.hint && adding === null ? state.frameNotice : null
    const label = note ?? (adding === null ? state.context : addingTitle)
    const key = `${line.id}|${line.text}|${blocking ? '' : label}|${!!note}`
    const changed = key !== shownCoach || state.hint !== shownHint
    if (key !== shownCoach) {
      shownCoach = key
      coach.classList.toggle('is-block', blocking)
      coach.classList.toggle('is-ready', line.kind === 'ready')
      // A blocking line is announced at once, with no context label; the rest politely, and only when it changes.
      if (blocking) {
        coach.setAttribute('role', 'alert')
        coach.setAttribute('aria-live', 'assertive')
      } else {
        coach.removeAttribute('role')
        coach.setAttribute('aria-live', 'polite')
      }
      context.classList.toggle('is-unsynced', !!note)
      context.hidden = blocking
      context.textContent = label
      const icon = line.icon === 'spinner'
        ? h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' })
        : line.icon && COACH_ICONS[line.icon] ? iconEl(doc, COACH_ICONS[line.icon]!, 20) : null
      // The immersive panel reads this same instruction from the live coach.
      if (line.id.startsWith('sweep-')) sentence.id = 'room-sweep-hint'
      else sentence.removeAttribute('id')
      sentence.replaceChildren(...(icon ? [icon] : []), line.text)
    }
    if (state.hint !== shownHint) {
      shownHint = state.hint
      hint.hidden = !state.hint
      hint.textContent = state.hint ?? ''
    }
    if (changed && linedTimer !== null) showAlignment()
  }

  // Cue a newly observed type once per tracking segment. Plane IDs and counts
  // can flicker, so require two active samples and never count an angle alone.
  let lastEpoch: number | undefined
  let previous = 0
  let announced = 0
  let lastPulse = -Infinity
  const pulse = (duration: number, now: number): void => {
    if (doc.hidden || element.hidden || now - lastPulse < 1200) return
    lastPulse = now
    try { doc.defaultView?.navigator?.vibrate?.(duration) } catch { /* Haptics are optional. */ }
  }
  const surfaceFeedback = (state: CameraState): void => {
    const epoch = state.recordingEpoch
    const counts = state.coverage?.counts
    if (epoch === undefined || !counts || state.loading || state.coach.kind === 'block' ||
        doc.hidden || element.hidden || !pausedPill.hidden || mapSheet?.open || adding !== null) {
      previous = 0
      return
    }
    if (epoch !== lastEpoch) {
      previous = announced = 0
      lastEpoch = epoch
    }
    const seen = Number(counts.floors > 0) | (Number(counts.walls > 0) << 1) | (Number(counts.ceilings > 0) << 2)
    const fresh = seen & previous & ~announced
    previous = seen
    if (!fresh) return
    announced |= fresh
    pulse(14, state.walkMs)
  }
  const setReady = (on: boolean): void => {
    if (on === ready) return
    ready = on
    finish.classList.toggle('is-ready', on)
    finishIcon.replaceChildren(...(on ? [iconEl(doc, 'circle-check', 20)] : []))
    // One soft haptic as Finish fills, where the phone has one.
    if (on && lastState) pulse(10, lastState.walkMs)
  }

  let mapZoom = new PlanZoom()
  let mapSize: Pick<FootprintOptions, 'width' | 'height'> = {}
  const drawMapSheet = (nowMs: number): void => {
    if (!mapView || !lastRoom) return
    const { tile } = mapView.draw(lastRoom.room, { ...lastRoom.options, ...mapSize, view: mapZoom.view }, nowMs)
    mapZoom.drawn(tile)
  }

  const openMap = (): void => {
    if (mapSheet?.open) return
    mapView = new FootprintView(doc, 'map')
    mapZoom = new PlanZoom()
    mapZoom.attach(mapView.el, () => drawMapSheet(performance.now()))
    // Size to the sheet's content, including when the phone rotates while paused.
    // A layout read on every pose would stall the camera.
    const Observer = doc.defaultView?.ResizeObserver
    const resize = Observer && new Observer(([entry]) => {
      if (!entry || entry.target !== mapView?.el || entry.contentRect.width <= 0) return
      const width = Math.floor(entry.contentRect.width)
      const height = Math.floor(entry.contentRect.height)
      if (!height || (width === mapSize.width && height === mapSize.height)) return
      mapSize = { width, height }
      drawMapSheet(performance.now())
    })
    const legend = fpFootprintLegend(doc)
    const roomActions = hud.roomActions?.()
    mapSheet = openSheet(doc, {
      title: CAMERA_COPY.mapTitle,
      body: [mapSignal, ...(roomActions ? [roomActions] : []), mapView.el, legend],
      className: 'fp-cam-map',
      onClose: () => {
        resize?.disconnect()
        mapSheet = null
        mapView = null
      },
    })
    mapSize = mapView.el.clientWidth && mapView.el.clientHeight
      ? { width: mapView.el.clientWidth, height: mapView.el.clientHeight } : {}
    resize?.observe(mapView.el)
    drawMapSheet(performance.now())
  }
  panel.addEventListener('click', openMap)

  const hud: CameraHud = {
    element,
    panel,
    show() {
      element.hidden = false
      detach ??= followCamera(doc, element)
      stopObserving ??= panelView.observePanel(scale)
    },
    hide() {
      if (linedTimer !== null) {
        clearTimeout(linedTimer)
        linedTimer = null
        lined.replaceChildren()
        showAlignment()
      }
      stopObserving?.()
      stopObserving = undefined
      detach?.()
      detach = undefined
      element.hidden = true
      mapSheet?.close()
    },
    update(state) {
      lastState = state
      element.classList.toggle('is-loading', state.loading)
      element.dataset['verdict'] = state.verdict
      if (!state.loading) element.dataset['points'] = String(state.points)
      timer.hidden = state.loading
      const words = timerText(state.walkMs)
      const label = timer.querySelector('.fp-pill-label')
      if (label && label.textContent !== words) {
        label.textContent = words
        timer.setAttribute('aria-label', timerLabel(state.walkMs))
      }
      setSending(state.sending, state.loading)
      setCoach(state)
      const nowPaused = state.coach.kind === 'block'
      if (nowPaused !== paused) {
        paused = nowPaused
        panel.setAttribute('aria-label', paused ? CAMERA_COPY.mapButtonPaused : CAMERA_COPY.mapButton)
      }
      shutter.hidden = !state.shutter || state.loading
      const n = String(state.things)
      if (count.textContent !== n) {
        count.textContent = n
        things.setAttribute('aria-label', thingsLabel(state.things))
      }
      setReady(state.verdict === 'ready' && !state.sweep && !state.photos?.next && !state.loading)
      surfaceFeedback(state)
    },
    drawFootprint(room, options, nowMs) {
      lastRoom = { room, options }
      const info = panelView.draw(room, options, nowMs)
      drawMapSheet(nowMs)
      return info
    },
    say(text, kind = 'plain') {
      if (element.hidden) return
      showToast(doc, { message: text, kind, above: panel })
    },
    openMap,
    setPhotosPaused(on) {
      pausedPill.hidden = !on
    },
    linedUp(text) {
      if (linedTimer !== null) clearTimeout(linedTimer)
      lined.replaceChildren(h(doc, 'span', 'fp-pill is-success is-glass has-icon', {}, [
        iconEl(doc, 'circle-check', 16),
        h(doc, 'span', 'fp-pill-label', {}, [text]),
      ]))
      linedTimer = setTimeout(() => {
        lined.replaceChildren()
        linedTimer = null
        showAlignment()
      }, LINED_UP_MS)
      showAlignment()
    },
    setAdding(line, title) {
      addingTitle = title ?? WALK_COPY.addThing
      adding = line
      const on = line !== null
      element.classList.toggle('is-adding', on)
      aim.hidden = !on
      cancel.hidden = !on
      things.hidden = on
      finish.hidden = on
      if (lastState) setCoach(lastState)
    },
  }
  return hud
}

/** The map sheet's last line, for tests: Up is the way you faced when you started. */
export const MAP_NOTE = FOOTPRINT_LEGEND.up

/**
 * Whether a tap on the camera's result card (#infer-dialog) closes it. A photo's result says "tap to dismiss", so any
 * tap on it does; a scroll is no tap. A server action's result can be long, so a tap in its body is left for reading.
 */
export function resultTapCloses(result: Element, target: EventTarget | null): boolean {
  const hint = result.querySelector<HTMLElement>('#infer-dialog-hint')
  if (hint && !hint.hidden) return true
  const body = result.querySelector('#infer-dialog-body')
  return !!target && !(body?.contains(target as Node) ?? false)
}

/** A thing the walk placed, as the footprint draws it: where it stands on the walk's plan, how big and how sure. */
export interface WalkThingSource {
  label: string
  confidence: number
  bbox: readonly [number, number, number, number]
  worldPos: { x: number, z: number }
  placement?: string
  origin?: WorldDetection['origin']
  labelSource?: WorldDetection['labelSource']
}

/**
 * The walk's things on the panel: each placed thing at its spot on the walk's plan, in the snapshot's tiles. A thing
 * left at the fallback depth has no dot on any plan (the design's AR names and dots). Size ranks the names: the share
 * of the photo its box took.
 */
export function walkThings(
  detections: Iterable<[string, WalkThingSource]>,
  toTiles: (x: number, z: number) => readonly [number, number],
  lowConfidence: number,
): FootprintThing[] {
  const things: FootprintThing[] = []
  for (const [id, det] of detections) {
    if (det.placement === 'fallback') continue
    const [x, y] = toTiles(det.worldPos.x, det.worldPos.z)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const [x1, y1, x2, y2] = det.bbox
    const unsure = thingIsUnsure(det, lowConfidence)
    things.push({ id, name: det.label, x, y, size: Math.max(0, (x2 - x1) * (y2 - y1)), confidence: det.confidence, unsure })
  }
  return things
}

/**
 * One event line from the status line (src/ui/status-line.ts) as a toast: its mark (✕, ⚠, ✓) gives the toast's kind
 * and its lines join into one sentence. The words stay today's until A17 (0009) and A33 (0016) rewrite them.
 */
export function eventToast(text: string): { message: string, kind: ToastKind } {
  const lines = text.split('\n').map((line) => line.replace(/^\s*•\s*/, '').trim()).filter(Boolean)
  let kind: ToastKind = 'plain'
  const first = lines[0] ?? ''
  const mark = /^([✕⚠✓])\s*/u.exec(first)
  if (mark) {
    kind = mark[1] === '✕' ? 'err' : mark[1] === '⚠' ? 'warn' : 'ok'
    lines[0] = first.slice(mark[0].length)
  }
  const message = lines
    .map((line, i) => (i < lines.length - 1 && !/[.!?…:]$/u.test(line) ? `${line}.` : line))
    .join(' ')
  return { message, kind }
}
