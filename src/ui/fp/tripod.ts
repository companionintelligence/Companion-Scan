/**
 * Tripod (A27, docs/factory/29-footprint-redesign/0014): a room from 3 to 8 spots, one turn of the phone at each, as a
 * page over Home. It draws `station-capture.ts`'s capture: the phases, the counts, the one measured distance and the
 * limits are that module's, the photos are the sweep camera's (sweep-camera.ts, sweep-cadence.ts) and what is kept on
 * the phone is tripod-persistence.ts's. The page adds the design's words, the send step's room and place, and the send
 * itself with its bytes (../../capture/ingest-send.ts).
 *
 * The photos are kept by spot, beside the counts: `spotFiles[i]` is the photos behind `state.spots[i]` and `pending`
 * the turn under way, committed only where `endSweep` commits its count. They are written to the phone at every spot's
 * end and never during a turn, so a restore never banks a turn nobody watched finish. A write the phone refuses is tried
 * again with the next one. Until it has gone through the page says that the scan isn't saved, and leaving asks first.
 *
 * Every id it sets starts with `tripod-`.
 */
import {
  addPhotos,
  beginSweep,
  clearDistance,
  createStationCapture,
  dropSpot,
  endSweep,
  nextSpot,
  recordDistance,
  shouldAskDistance,
  skipDistance,
  STATION_MAX,
  STATION_MIN,
  STATION_RECOMMENDED,
  totalPhotos,
  type StationCaptureState,
} from '../../capture/station-capture.ts'
import { filesFor, knownDistancesFor, planStationFrames, stationsFor } from '../../capture/station-upload.ts'
import { readSpotDistance } from '../../capture/spot-distance.ts'
import { sweepMotionNotice } from '../../capture/sweep-cadence.ts'
import { newSpotKey, restoreTripodCapture, tripodMetaOf, type TripodSpotRecord } from '../../capture/tripod-persistence.ts'
import { ingestBytes, type IngestAnswer, type IngestProgress, type IngestRequest, type IngestSend, type SaveTarget } from '../../capture/ingest-send.ts'
import type { Project } from '../../world/types.ts'
import { loginAsks } from '../server-setting.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton, setButtonUnavailable } from './button.ts'
import { confirmSheet } from './confirm.ts'
import { h, iconEl } from './dom.ts'
import { signInCard } from './failure-text.ts'
import { fpField } from './field.ts'
import { openPage, type PageHandle } from './page.ts'
import { pickFiles } from './pick-files.ts'
import { fpDetailsCard } from './notices.ts'
import { fpRow } from './row.ts'
import { openSheet, type SheetHandle } from './sheet.ts'
import { showToast } from './toast.ts'
import {
  cantBuildTripod,
  discardSpotBody,
  discardSpotTitle,
  howItWorks,
  leaveUnsavedBody,
  measuredLine,
  megabytes,
  notAnswering,
  photosFromSpot,
  photosFromSpots,
  refusedSpots,
  seenFrom,
  sendingPhotos,
  sendTo,
  spotDoneMove,
  spotNotDone,
  spotOf,
  spotRow,
  spotsBeforeSend,
  spotsReady,
  startSpot,
  TRIPOD_COPY,
  unsavedScan,
} from './tripod-copy.ts'
import { busyServer, noAnswer, tooBig } from './upload-copy.ts'

/** The camera a turn takes its photos with: sweep-camera.ts's `SweepCamera`, or a fake in a test. */
export interface TripodCamera {
  /** Shows what the camera sees on the preview and takes nothing. Null, or why the camera would not open. */
  aim(preview: HTMLVideoElement): Promise<string | null>
  start(preview: HTMLVideoElement, spot: number): Promise<string | null>
  stop(): void
  readonly isRunning: boolean
  /** How long the view has not moved (ms): the cadence's stillness warning reads it. */
  readonly viewStillMs?: number
}

/** What the camera tells the page. */
export interface TripodCameraEvents {
  onFrame(file: File): void
  onEnded(notice: string | null): void
}

/** What is kept on the phone (src/scene/store.ts's `tripod` store). */
export interface TripodStore {
  load(): Promise<{ meta: unknown, banks: TripodSpotRecord[] } | null>
  save(meta: unknown, spot?: { id: string, files: File[] }): Promise<boolean>
  deleteSpot(id: string): Promise<void>
  clear(): Promise<void>
}

/** Where a capture was sent: its place and its room. */
export interface TripodSent extends SaveTarget {
  answer: Extract<IngestAnswer, { kind: 'sent' }>
}

export interface TripodHost {
  serverName(): string
  /** Whether the server builds rooms from a tripod: false when its report says no, null when not known. */
  canBuild(): boolean | null
  /** The place a capture saves into at first: Home's, or none yet. */
  place(): Project | null
  /** A place on this phone by its id: the one a kept capture was carried on for. */
  placeById?(projectId: string): Promise<Project | null>
  /** The place switcher over the page (0009's Change). Resolves with the place picked, or null. */
  pickPlace(current: Project | null): Promise<Project | null>
  /**
   * The room of that name in that place, made now if it has none (0009's save). Null when it couldn't be written, and
   * `other-account` when the account signed in now isn't the one that took the photos: the host has said so.
   */
  target(place: Project | null, roomName: string): Promise<SaveTarget | 'other-account' | null>
  camera(events: TripodCameraEvents): TripodCamera
  store: TripodStore
  /** One send of the photos. */
  send(request: IngestRequest, onProgress: IngestProgress): IngestSend
  /** Signs an app in again where a login in front of the server asks for it (`loginAsks`). `done` runs once it has. */
  signIn(done: () => void): void
  /** Keeps the screen on while the camera takes photos. */
  wakeLock?: { start(): void, stop(): void }
  /** A read-only page writes nothing to the phone. */
  readOnly?: boolean
  /** The page closed and the phone has stored every spot: Home says so and shows Carry on. */
  later(spots: number): void
  /** The page closed without what the phone has not stored: Home reads again what it does have. */
  lost?(): void
  /** Sent: the room's page opens. */
  sent(result: TripodSent): void
  /** Whether How this works has been read on this phone, and the mark that it has. */
  seen?: { get(): boolean, set(): void }
  /** Whether the phone is online now, and a way to hear when it comes back. */
  online?: { now(): boolean, on(listener: () => void): () => void }
}

export interface TripodPage {
  readonly element: HTMLElement
  readonly open: boolean
  /** Resolves once a kept capture has been read back (or none was there). */
  readonly restored: Promise<void>
  /** Draws again once the server's report has said what it builds. */
  redraw(): void
  /** Whether the phone has stored all of it, once it has answered. */
  kept(): Promise<boolean>
  /** Closes at once, without asking. */
  close(): void
}

type View = 'ready' | 'nothing' | 'turning' | 'move' | 'send' | 'done'

/** What the page draws for a capture. */
export function tripodView(state: StationCaptureState): View {
  if (state.phase === 'done') return 'done'
  if (state.phase === 'sweeping') return 'turning'
  if (state.phase === 'ready') return state.lastSweepEmpty ? 'nothing' : 'ready'
  return state.spots.length >= STATION_MIN ? 'send' : 'move'
}

/** The stepper's tiles: five until a fifth spot is done, then eight. */
export function stepperTiles(spotsDone: number): number {
  return spotsDone >= STATION_RECOMMENDED ? STATION_MAX : STATION_RECOMMENDED
}

/** The spot the page is on: the next one after the finished spots, or null on the send step. */
export function currentSpotNumber(state: StationCaptureState): number | null {
  return tripodView(state) === 'send' || state.phase === 'done' ? null : state.spots.length + 1
}

/** A typed distance as metres, or null: one field in metres, a comma read as a point (A27d1). */
export function readDistanceField(text: string): number | null {
  const reading = readSpotDistance(text.replace(',', '.'), '')
  return reading.ok ? reading.metres : null
}

/** The tile row: filled for done, outline for to do and a ring on the current one. */
function stepper(doc: Document, done: number, current: number | null): HTMLElement {
  const tiles = stepperTiles(done)
  const row = h(doc, 'div', 'fp-tripod-steps', { id: 'tripod-steps', 'aria-hidden': 'true' })
  for (let i = 0; i < tiles; i += 1) {
    const state = i < done ? 'is-done' : current !== null && i === current - 1 ? 'is-current' : ''
    row.append(h(doc, 'span', `fp-tripod-step ${state}`.trim()))
  }
  return row
}

/** How long leaving waits for the phone to store the scan. Storage that hasn't answered by then may never. */
const STORE_WAIT_MS = 10_000

/** How a send that did not go ended: what the server answered, that it did not answer, or that a login in front of it did. */
type SendEnding = Exclude<IngestAnswer['kind'], 'sent' | 'cancelled'> | 'sign-in'

export function openTripodPage(doc: Document, host: TripodHost, stack: BackStack = backStack()): TripodPage {
  const server = host.serverName()
  let state: StationCaptureState = createStationCapture()
  let spotFiles: File[][] = []
  let spotKeys: string[] = []
  let spotSeq = 0
  let pending: File[] = []
  let place: Project | null = host.place()
  let roomName = ''
  let sending: IngestSend | null = null
  let ending: SendEnding | null = null
  let endingDetails = ''
  let distanceSheet: SheetHandle | null = null
  let sentOff = false
  /** The phone hasn't stored all of it: it refused the last write, or a read-only page took the photos. */
  let unsaved = false
  /** Leaving that behind was asked about and chosen. */
  let leftBehind = false

  const title = h(doc, 'h1', 'fp-t-title fp-tripod-title', { id: 'tripod-title' }, [TRIPOD_COPY.title])
  const head = h(doc, 'div', 'fp-tripod-head', { id: 'tripod-head' })
  const unsavedLine = h(doc, 'p', 'fp-tripod-note is-warn', { id: 'tripod-unsaved', role: 'alert' })
  unsavedLine.hidden = true
  const content = h(doc, 'div', 'fp-tripod-content', { id: 'tripod-content' })
  const preview = h(doc, 'video', 'fp-tripod-preview', { id: 'tripod-preview', playsinline: '', muted: '', autoplay: '' }) as HTMLVideoElement
  preview.muted = true
  const frame = h(doc, 'div', 'fp-tripod-frame', { id: 'tripod-frame', role: 'img' }, [preview])
  const pinnedHost: HTMLElement[] = [h(doc, 'span', 'fp-tripod-pinned-seed')]

  const page: PageHandle = openPage(doc, {
    heading: title,
    body: [title, head, unsavedLine, content],
    pinned: pinnedHost,
    back: { label: TRIPOD_COPY.back },
    className: 'fp-tripod',
    ask: () => mayLeave(),
    onClose: () => closed(),
  }, stack)
  page.element.id = 'tripod'
  const pinned = page.element.querySelector('.fp-pinned') as HTMLElement

  // ── The camera ─────────────────────────────────────────────────────────────
  const camera = host.camera({
    onFrame: (file) => {
      if (state.phase !== 'sweeping') return
      pending = [...pending, file]
      state = addPhotos(state, 1)
      paintCount()
    },
    onEnded: (notice) => {
      stopTaking()
      aiming = false
      opened = false
      // The turn itself is not ended: the camera stopping is not someone deciding this spot is done.
      if (notice) showToast(doc, { message: notice, kind: 'warn' })
      render()
    },
  })
  // The stillness warning, once each time the view stops moving for long, read on a 1 s tick while the camera runs.
  let stillTicker: ReturnType<typeof setInterval> | null = null
  let stillSaid = false
  const watchStill = (): void => {
    stillSaid = false
    stillTicker = setInterval(() => {
      const notice = sweepMotionNotice(camera.viewStillMs ?? 0)
      if (notice && !stillSaid) showToast(doc, { message: notice, kind: 'warn' })
      stillSaid = notice !== null
    }, 1000)
  }
  const openCamera = (): void => {
    opened = true
    void camera.start(preview, state.spots.length + 1).then((refusal) => {
      if (refusal === null && camera.isRunning) {
        host.wakeLock?.start()
        watchStill()
      }
      if (refusal) showToast(doc, { message: refusal, kind: 'warn' })
      refused = refusal !== null
      render()
    })
  }
  /** A turn's own things off. The camera stays open for the next spot's preview. */
  const stopTaking = (): void => {
    if (stillTicker) clearInterval(stillTicker)
    stillTicker = null
    host.wakeLock?.stop()
  }
  const releaseCamera = (): void => {
    stopTaking()
    camera.stop()
    aiming = false
    opened = false
  }
  // The preview before a turn and while the tripod moves is how you aim it (A27b, A27c1, A27c2). It opens once what is
  // kept on the phone has been read, so a capture ready to send never asks for the camera. Refused, the steps go
  // without it: only Start turning asks again and says why.
  let aiming = false
  /** The camera is open, or was asked for: by the preview or by a turn. */
  let opened = false
  let refused = false
  let readBack = false
  const aims = (view: View): boolean => (view === 'ready' || view === 'nothing' || view === 'move') && host.canBuild() !== false
  const syncAim = (view: View): void => {
    if (view === 'turning' || !page.open) return
    if (!aims(view)) {
      if (opened) releaseCamera()
      return
    }
    if (aiming || refused || !readBack || doc.visibilityState === 'hidden') return
    aiming = true
    opened = true
    void camera.aim(preview).then((refusal) => {
      if (refusal === null) return
      aiming = false
      refused = true
      render()
    })
  }
  const onPageHide = (): void => releaseCamera()
  doc.defaultView?.addEventListener('pagehide', onPageHide)
  // Aiming stops while the app is in the background. A turn is the cadence's to pause.
  const onVisibility = (): void => {
    if (state.phase === 'sweeping' || !page.open) return
    if (doc.visibilityState === 'hidden') releaseCamera()
    else {
      syncAim(tripodView(state))
      // The phone may have been given more space meanwhile.
      if (unsaved) void persist()
    }
  }
  doc.addEventListener('visibilitychange', onVisibility)
  // A tab that closes or reloads takes what isn't stored with it. A turn's photos are stored when it ends.
  const onUnload = (event: BeforeUnloadEvent): void => {
    if (!unsaved && writing === 0 && pending.length === 0) return
    event.preventDefault()
    event.returnValue = ''
  }
  doc.defaultView?.addEventListener('beforeunload', onUnload)

  // ── Kept on the phone ──────────────────────────────────────────────────────
  /** The spots whose photos the phone has stored. Those of the others are only on this page. */
  const stored = new Set<string>()
  /** One write after another, so no spot's photos are written twice and nothing is written after a clear. */
  let writes: Promise<unknown> = Promise.resolve()
  let writing = 0
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = writes.then(work)
    writes = done.catch(() => undefined)
    return done
  }
  const save = (spot?: { id: string, files: File[] }): Promise<boolean> =>
    host.store.save(tripodMetaOf(state, spotKeys, Date.now(), { roomName: roomName.trim() || null, projectId: place?.projectId ?? null }), spot)
  const write = async (): Promise<boolean> => {
    if (sentOff) return true
    const missing = spotKeys.flatMap((id, i) => (stored.has(id) ? [] : [{ id, files: spotFiles[i] ?? [] }]))
    if (host.readOnly) return missing.length === 0
    if (missing.length === 0) return save()
    // The newest first: the phone may refuse an older one again. One it refuses keeps none of the others out.
    let all = true
    for (const spot of missing.reverse()) {
      if (await save(spot)) {
        stored.add(spot.id)
        continue
      }
      all = false
      // The room, the place and the distance are still written without it. Refused too, nothing else would go in.
      if (!await save()) return false
    }
    return all
  }
  /** Some of the spots are stored, so what is missing is a part. */
  const partStored = (): boolean => spotKeys.some((key) => stored.has(key))
  const sayUnsaved = (now: boolean): void => {
    const changed = now !== unsaved
    unsaved = now
    const line = now ? unsavedScan(partStored()) : ''
    if (unsavedLine.textContent !== line) unsavedLine.textContent = line
    unsavedLine.hidden = !now
    // The card for no answer says that scans save on this phone.
    if (changed && ending === 'not-answering' && page.open && !sending) render()
  }
  /** Writes what the phone doesn't have yet. Resolves whether it has all of it now. The page says so while it hasn't. */
  const persist = async (): Promise<boolean> => {
    if (state.spots.length === 0) return true
    writing += 1
    // A phone that doesn't answer has not stored it: the page says so before anyone tries to leave.
    const late = setTimeout(() => sayUnsaved(state.spots.length > 0 && !sentOff), STORE_WAIT_MS)
    const saved = await inTurn(write).catch(() => false)
    clearTimeout(late)
    writing -= 1
    // A line that is up stays while another write waits: that one has what this one didn't.
    sayUnsaved(state.spots.length > 0 && (!saved || (unsaved && writing > 0)))
    return saved
  }
  const forget = (): void => {
    stored.clear()
    sayUnsaved(false)
    if (!host.readOnly) void inTurn(() => host.store.clear())
  }
  /** Whether the phone has all of it, once it has answered. No answer counts as no. */
  const kept = async (): Promise<boolean> => {
    let late: ReturnType<typeof setTimeout> | undefined
    const noAnswerYet = new Promise<false>((resolve) => {
      late = setTimeout(() => {
        sayUnsaved(state.spots.length > 0 && !sentOff)
        resolve(false)
      }, STORE_WAIT_MS)
    })
    const saved = await Promise.race([persist(), noAnswerYet])
    clearTimeout(late)
    return saved
  }

  /** The turn under way ends as Spot done does: its photos become a spot, or it took none. */
  const endTurn = (): void => {
    stopTaking()
    aiming = false
    const before = state.spots.length
    state = endSweep(state)
    if (state.spots.length > before) {
      const key = newSpotKey(Date.now(), spotSeq++)
      spotFiles = [...spotFiles, pending]
      spotKeys = [...spotKeys, key]
      void persist()
      host.seen?.set()
    }
    pending = []
  }

  // ── Actions ────────────────────────────────────────────────────────────────
  const startTurn = (): void => {
    if (host.canBuild() === false) return
    ending = null
    state = beginSweep(state)
    openCamera()
    render()
  }
  const spotDone = (): void => {
    endTurn()
    render()
    if (shouldAskDistance(state)) askDistance()
  }
  /** Add another spot: the send step has no preview to aim by, so the next spot starts at Ready. */
  const nextOne = (): void => {
    state = nextSpot(state)
    render()
  }
  /** Start spot 3: the move step's preview has aimed it, so its turn starts now. */
  const startNext = (): void => {
    state = nextSpot(state)
    startTurn()
  }
  const addFromGallery = async (): Promise<void> => {
    const files = (await pickFiles(doc, 'image/*', true)).filter((file) => file.type.startsWith('image/'))
    if (files.length === 0 || !page.open) return
    // After a turn that took nothing, the photos chosen start that spot's turn again.
    if (tripodView(state) === 'nothing') startTurn()
    // The turn may have ended while the picker was open: those photos belong to no spot.
    if (state.phase !== 'sweeping') return
    pending = [...pending, ...files]
    state = addPhotos(state, files.length)
    render()
  }
  const discard = async (index: number): Promise<void> => {
    const photos = spotFiles[index]?.length ?? 0
    const yes = await confirmSheet(doc, {
      title: discardSpotTitle(index + 1),
      body: discardSpotBody(photos),
      action: TRIPOD_COPY.discardSpot,
      keep: TRIPOD_COPY.keep,
    }, stack)
    if (!yes) return
    const key = spotKeys[index]
    const before = state.spots.length
    state = dropSpot(state, index)
    if (state.spots.length === before) return
    // Dropping the newest spot goes back to turning it again (dropSpot). With enough left to send, the send step stays.
    if (state.phase === 'ready' && state.spots.length >= STATION_MIN) state = { ...state, phase: 'move' }
    spotFiles = spotFiles.filter((_, i) => i !== index)
    spotKeys = spotKeys.filter((_, i) => i !== index)
    if (key) stored.delete(key)
    if (key && !host.readOnly) void inTurn(() => host.store.deleteSpot(key))
    if (state.spots.length === 0) forget()
    else void persist()
    // Too big asks for fewer photos. A discarded spot is fewer, so the line no longer fits what Send would send.
    if (ending === 'too-big') ending = null
    render()
  }

  // ── The distance (A27d1) ───────────────────────────────────────────────────
  const askDistance = (): void => {
    if (distanceSheet?.open) return
    const field = fpField(doc, { label: TRIPOD_COPY.distanceLabel, inputMode: 'text' })
    field.input.id = 'tripod-distance'
    field.input.setAttribute('inputmode', 'decimal')
    field.element.querySelector('.fp-input')?.append(h(doc, 'span', 'fp-input-suffix', { 'aria-hidden': 'true' }, [TRIPOD_COPY.distanceUnit]))
    field.element.classList.add('fp-tripod-distance')
    let answered = false
    const save = fpButton(doc, {
      label: TRIPOD_COPY.saveDistance,
      kind: 'primary',
      block: true,
      onClick: () => {
        const metres = readDistanceField(field.input.value)
        if (metres === null) return
        answered = true
        state = recordDistance(state, metres)
        void persist()
        distanceSheet?.close()
      },
    })
    save.id = 'tripod-save-distance'
    const skip = fpButton(doc, { label: TRIPOD_COPY.skip, kind: 'text', onClick: () => distanceSheet?.close() })
    skip.id = 'tripod-skip-distance'
    skip.classList.add('is-flush')
    const sync = (): void => {
      const ok = readDistanceField(field.input.value) !== null
      setButtonUnavailable(doc, save, ok ? null : '')
    }
    field.input.addEventListener('input', sync)
    sync()
    distanceSheet = openSheet(doc, {
      title: TRIPOD_COPY.distanceTitle,
      body: [
        h(doc, 'p', 'fp-sheet-text', {}, [TRIPOD_COPY.distanceBody]),
        field.element,
        h(doc, 'p', 'fp-field-help', {}, [TRIPOD_COPY.distanceUnits]),
        h(doc, 'p', 'fp-field-help', {}, [TRIPOD_COPY.distanceHow]),
      ],
      actions: [save, skip],
      className: 'fp-tripod-distance-sheet',
      // Back, the scrim and Skip all skip.
      onClose: () => {
        distanceSheet = null
        if (!answered && state.measurement === null) {
          state = skipDistance(state)
          void persist()
        }
        render()
      },
    }, stack)
    distanceSheet.element.id = 'tripod-distance-sheet'
    field.input.focus()
  }

  // ── Sending ────────────────────────────────────────────────────────────────
  let unlisten: (() => void) | null = null
  const send = async (): Promise<void> => {
    const name = roomName.trim()
    if (sending || !name || state.spots.length < STATION_MIN) return
    ending = null
    void persist()
    const frames = planStationFrames(spotFiles)
    const files = filesFor(frames)
    const request = (areaId: string | null, projectId: string | null): IngestRequest => ({
      route: '/ingest-photos',
      files: files.map((file) => ({ field: 'files' as const, file, name: file.name || 'photo.jpg' })),
      fields: {
        // The room's name goes with the scan, also into a room, as the upload page sends it.
        name,
        ...(projectId ? { projectId } : {}),
        ...(areaId ? { areaId } : {}),
        stations: JSON.stringify(stationsFor(frames)),
        ...(state.measurement?.kind === 'measured' ? { knownDistances: JSON.stringify(knownDistancesFor(state.measurement, spotFiles.length)) } : {}),
      },
    })
    const total = ingestBytes(request(null, null))
    sendingBar(files.length, 0, total)
    const target = await host.target(place, name)
    if (!page.open) return
    if (!target) {
      showEnding(await loginAsks(0) ? 'sign-in' : 'not-answering', '')
      return
    }
    if (target === 'other-account') {
      render()
      return
    }
    place = target.place
    void persist()
    const body = request(target.areaId, target.place?.projectId ?? null)
    sending = host.send(body, (sent, of) => sendingBar(files.length, sent, of))
    const answer = await sending.answer
    // Still sending until that login has been asked, so that nothing goes twice.
    const signIn = (answer.kind === 'refused' || answer.kind === 'not-answering') && await loginAsks(answer.status)
    sending = null
    if (!page.open) return
    if (signIn) {
      showEnding('sign-in', '')
      return
    }
    if (answer.kind === 'sent') {
      sentOff = true
      unlisten?.()
      // The page closes when the job is queued. Carry any warning into the room page with the accepted count.
      const receipt = answer.warning
        ? { ...answer, warning: `Processing ${answer.frameCount ?? files.length} photos from ${spotFiles.length} spots. ${answer.warning}` }
        : answer
      forget()
      page.close()
      host.sent({ place: target.place, areaId: target.areaId, answer: receipt })
      return
    }
    if (answer.kind === 'cancelled') {
      render()
      return
    }
    // A 413 and a 503 are answers of their own, said as the Photos page says them (upload-page.ts).
    const details = answer.kind === 'refused' || answer.kind === 'not-answering' ? (answer.error ?? `HTTP ${answer.status}`) : answer.kind === 'busy' ? 'HTTP 503' : 'HTTP 413'
    showEnding(answer.kind, details)
  }
  const showEnding = (kind: SendEnding, details: string): void => {
    if (!page.open) return
    ending = kind
    endingDetails = details
    // Not answering: it sends again by itself when the phone comes back online while the page is open. Busy is an
    // answer from a server that is up, so nothing waits for the phone: Try again is the way back.
    if (kind === 'not-answering' && host.online && !unlisten) {
      unlisten = host.online.on(() => {
        if (ending === 'not-answering' && !sending) void send()
      })
    }
    render()
  }

  let bar: HTMLElement | null = null
  let fill: HTMLElement | null = null
  let barLine: HTMLElement | null = null
  const sendingBar = (photos: number, sent: number, total: number): void => {
    if (!bar || !fill || !barLine) {
      fill = h(doc, 'i', '')
      bar = h(doc, 'div', 'fp-progress', { role: 'progressbar', 'aria-labelledby': 'tripod-sending', 'aria-valuemin': '0' }, [fill])
      barLine = h(doc, 'p', 'fp-progress-meta', { id: 'tripod-sending' })
      pinned.replaceChildren(bar, barLine)
    }
    const at = Math.min(sent, total)
    fill.style.width = total > 0 ? `${(at / total) * 100}%` : '0%'
    bar.setAttribute('aria-valuemax', String(total))
    bar.setAttribute('aria-valuenow', String(at))
    bar.setAttribute('aria-valuetext', `${megabytes(at)} of ${megabytes(total)} MB`)
    barLine.textContent = sendingPhotos(photos, server, megabytes(at), megabytes(total))
  }

  // ── Drawing ────────────────────────────────────────────────────────────────
  const countLine = h(doc, 'p', 'fp-tripod-news fp-tripod-count', { id: 'tripod-count', 'aria-live': 'polite' })
  const paintCount = (): void => {
    countLine.replaceChildren(iconEl(doc, 'images', 16), h(doc, 'span', '', {}, [photosFromSpot(state.pending)]))
  }

  const spotRows = (discardable: boolean): HTMLElement => {
    const list = h(doc, 'div', 'fp-list fp-tripod-spots', { id: 'tripod-spots' })
    spotFiles.forEach((files, index) => {
      const thumb = h(doc, 'span', 'fp-tripod-thumb', { 'aria-hidden': 'true' })
      const first = files[0]
      if (first && typeof URL.createObjectURL === 'function') {
        const img = h(doc, 'img', '', { alt: '' }) as HTMLImageElement
        img.src = URL.createObjectURL(first)
        img.addEventListener('load', () => URL.revokeObjectURL(img.src), { once: true })
        thumb.append(img)
      }
      let trailing: HTMLElement | undefined
      if (discardable) {
        trailing = fpButton(doc, { label: TRIPOD_COPY.discard, kind: 'secondary', onClick: () => { void discard(index) } })
        trailing.classList.add('is-small')
        trailing.setAttribute('aria-label', `${TRIPOD_COPY.discard} ${spotRow(index + 1, files.length)}`)
      }
      const row = fpRow(doc, { title: spotRow(index + 1, files.length), thumb, ...(trailing ? { trailing: { kind: 'control' as const, element: trailing } } : {}) })
      row.classList.add('fp-tripod-spot')
      list.append(row)
    })
    return list
  }

  const distanceLine = (): HTMLElement | null => {
    const measurement = state.measurement
    if (!measurement) return null
    if (measurement.kind === 'measured') {
      return h(doc, 'p', 'fp-tripod-news is-ok', { id: 'tripod-distance-line' }, [iconEl(doc, 'circle-check', 16), h(doc, 'span', '', {}, [measuredLine(measurement.metres)])])
    }
    const again = fpButton(doc, {
      label: TRIPOD_COPY.addDistance,
      kind: 'secondary',
      onClick: () => {
        state = clearDistance(state)
        askDistance()
      },
    })
    again.id = 'tripod-add-distance'
    again.classList.add('is-small')
    return h(doc, 'div', 'fp-tripod-skipped', { id: 'tripod-distance-line' }, [
      h(doc, 'p', 'fp-tripod-news', {}, [iconEl(doc, 'ruler', 16), h(doc, 'span', '', {}, [TRIPOD_COPY.skipped])]),
      again,
    ])
  }

  const button = (id: string, label: string, kind: 'primary' | 'secondary' | 'text', onClick: () => void): HTMLButtonElement => {
    const b = fpButton(doc, { label, kind, block: kind !== 'text', onClick })
    b.id = id
    if (kind === 'text') b.classList.add('is-flush')
    return b
  }
  const later = (): HTMLButtonElement => button('tripod-later', TRIPOD_COPY.later, 'text', () => stack.back())

  function render(): void {
    if (sentOff) return
    const view = tripodView(state)
    const current = currentSpotNumber(state)
    const tiles = stepperTiles(state.spots.length)
    head.replaceChildren(
      ...(current !== null ? [h(doc, 'p', 'fp-page-meta', { id: 'tripod-step' }, [spotOf(current, tiles)])] : []),
      stepper(doc, state.spots.length, current),
    )
    if (host.canBuild() === false) head.append(h(doc, 'p', 'fp-tripod-note is-warn', { id: 'tripod-cant-build' }, [cantBuildTripod(server)]))
    const parts: HTMLElement[] = []
    const say = (headText: string, bodyText: string): void => {
      parts.push(h(doc, 'h2', 'fp-t-heading fp-tripod-say', { id: 'tripod-say' }, [headText]))
      if (bodyText) parts.push(h(doc, 'p', 'fp-t-body fp-tripod-say-body', { id: 'tripod-say-body' }, [bodyText]))
    }
    /** What the phone sees. Left out when the camera was refused, so no step shows an empty box. */
    const look = (label: string): void => {
      if (refused || host.canBuild() === false) return
      frame.setAttribute('aria-label', label)
      parts.push(frame)
    }
    /** A button that starts a turn: off when the server can't build from one. */
    const turn = (id: string, label: string, onClick: () => void): HTMLButtonElement => {
      const start = button(id, label, 'primary', onClick)
      if (host.canBuild() === false) setButtonUnavailable(doc, start, '')
      return start
    }
    const gallery = (): HTMLButtonElement => button('tripod-gallery', TRIPOD_COPY.gallery, 'secondary', () => { void addFromGallery() })
    let pins: HTMLElement[] = []
    switch (view) {
      case 'ready': {
        const how = h(doc, 'details', 'fp-tripod-how', { id: 'tripod-how' }, [
          h(doc, 'summary', 'fp-tripod-how-head', {}, [TRIPOD_COPY.howTitle, iconEl(doc, 'chevron-down', 20)]),
          h(doc, 'p', 'fp-t-body', {}, [howItWorks(server)]),
        ])
        if (!(host.seen?.get() ?? false) && state.spots.length === 0) how.setAttribute('open', '')
        parts.push(how)
        say(TRIPOD_COPY.readyHead, TRIPOD_COPY.readyBody)
        look(seenFrom(state.spots.length + 1))
        pins = [turn('tripod-start', TRIPOD_COPY.start, startTurn), later()]
        break
      }
      case 'nothing':
        // Nothing is turning, so the turn's headline goes and its words stay.
        parts.push(h(doc, 'p', 'fp-t-body fp-tripod-say', { id: 'tripod-say-body' }, [TRIPOD_COPY.turningBody]))
        look(seenFrom(state.spots.length + 1))
        parts.push(h(doc, 'div', 'fp-tripod-alert', { id: 'tripod-nothing', role: 'alert' }, [
          iconEl(doc, 'triangle-alert', 20),
          h(doc, 'div', '', {}, [
            h(doc, 'h2', 'fp-t-heading', { id: 'tripod-say' }, [TRIPOD_COPY.nothingHead]),
            h(doc, 'p', 'fp-tripod-alert-body', {}, [spotNotDone(state.spots.length + 1)]),
          ]),
        ]))
        parts.push(gallery())
        pins = [turn('tripod-start', TRIPOD_COPY.turnAgain, startTurn), later()]
        break
      case 'turning': {
        say(TRIPOD_COPY.turningHead, TRIPOD_COPY.turningBody)
        look(seenFrom(state.spots.length + 1))
        paintCount()
        parts.push(countLine)
        parts.push(gallery())
        pins = [button('tripod-spot-done', TRIPOD_COPY.spotDone, 'primary', spotDone), later()]
        break
      }
      case 'move': {
        const done = state.spots.length
        say(spotDoneMove(done), TRIPOD_COPY.moveBody)
        look(TRIPOD_COPY.seenMoving)
        parts.push(h(doc, 'p', 'fp-tripod-news', { id: 'tripod-before-send' }, [iconEl(doc, 'cloud-upload', 16), h(doc, 'span', '', {}, [spotsBeforeSend(done, STATION_MIN)])]))
        const line = distanceLine()
        if (line) parts.push(line)
        parts.push(spotRows(true))
        pins = [turn('tripod-next', startSpot(done + 1), startNext), later()]
        break
      }
      case 'send': {
        const spots = state.spots.length
        parts.push(h(doc, 'h2', 'fp-t-heading fp-tripod-say', { id: 'tripod-say' }, [spotsReady(spots)]))
        parts.push(h(doc, 'p', 'fp-page-meta fp-tripod-meta', { id: 'tripod-photos' }, [photosFromSpots(totalPhotos(state), spots)]))
        const line = distanceLine()
        if (line) parts.push(line)
        parts.push(spotRows(spots > STATION_MIN && !sending))
        const name = fpField(doc, { label: TRIPOD_COPY.roomName, value: roomName, placeholder: TRIPOD_COPY.roomName, autocomplete: 'off' })
        name.input.id = 'tripod-room-name'
        name.input.setAttribute('autocapitalize', 'words')
        name.element.classList.add('fp-tripod-room')
        parts.push(name.element)
        const placeRow = h(doc, 'div', 'fp-row no-lead fp-tripod-place', { id: 'tripod-place' }, [
          h(doc, 'span', 'fp-row-label', {}, [TRIPOD_COPY.place]),
          h(doc, 'span', 'fp-row-main fp-row-title', { id: 'tripod-place-name' }, [place?.name ?? TRIPOD_COPY.newHome]),
        ])
        const change = fpButton(doc, { label: TRIPOD_COPY.change, kind: 'text' })
        change.id = 'tripod-change-place'
        change.append(iconEl(doc, 'chevron-right', 20))
        change.addEventListener('click', () => {
          void host.pickPlace(place).then((picked) => {
            if (!picked) return
            place = picked
            void persist()
            render()
          })
        })
        placeRow.append(change)
        parts.push(placeRow)
        if (spots >= STATION_MAX) parts.push(h(doc, 'p', 'fp-tripod-note', { id: 'tripod-at-most' }, [TRIPOD_COPY.atMost(STATION_MAX)]))
        if (ending === 'refused') parts.push(h(doc, 'p', 'fp-tripod-note is-warn', { id: 'tripod-refused', role: 'alert' }, [refusedSpots(server)]))
        if (ending === 'too-big') parts.push(h(doc, 'p', 'fp-tripod-note is-warn', { id: 'tripod-too-big', role: 'alert' }, [tooBig('photos', server)]))
        let errorCard: HTMLElement | null = null
        if (ending === 'not-answering' || ending === 'busy') {
          const message = ending === 'busy' ? busyServer(server) : unsaved ? noAnswer(server) : notAnswering(server)
          const card = fpDetailsCard(doc, {
            message,
            details: endingDetails || message,
            words: TRIPOD_COPY,
            tryAgain: () => { void send() },
          })
          if (card.tryAgain) card.tryAgain.id = 'tripod-try-again'
          card.details.id = 'tripod-details'
          card.text.id = 'tripod-details-text'
          card.details.setAttribute('aria-controls', card.text.id)
          errorCard = card.element
          errorCard.id = `tripod-${ending}`
        }
        if (ending === 'sign-in') {
          errorCard = signInCard(doc, async () => {
            // Signing in closes this page.
            if (!await kept() && !await leaveBehind(TRIPOD_COPY.leaveToSignIn)) return
            if (page.open) host.signIn(() => {
              ending = null
              if (page.open) render()
            })
          })
          errorCard.id = 'tripod-sign-in'
        }
        const sendButton = button('tripod-send', sendTo(server), 'primary', () => { void send() })
        const sync = (): void => {
          setButtonUnavailable(doc, sendButton, roomName.trim() === '' ? '' : null)
        }
        name.input.addEventListener('input', () => {
          roomName = name.input.value
          sync()
        })
        name.input.addEventListener('change', () => { void persist() })
        sync()
        pins = [sendButton]
        if (spots < STATION_MAX) pins.push(button('tripod-add-spot', TRIPOD_COPY.addSpot, 'secondary', nextOne))
        if (errorCard) pins = [errorCard]
        break
      }
      case 'done':
        break
    }
    content.replaceChildren(...parts)
    if (!sending) {
      bar = null
      fill = null
      barLine = null
      pinned.replaceChildren(...pins)
    }
    syncAim(view)
  }

  // ── Leaving ────────────────────────────────────────────────────────────────
  /** Asks before what the phone hasn't stored is left behind. */
  async function leaveBehind(action: string): Promise<boolean> {
    if (!page.open) return true
    leftBehind = await confirmSheet(doc, { title: TRIPOD_COPY.leaveTitle, body: leaveUnsavedBody(partStored()), action, keep: TRIPOD_COPY.stay }, stack)
    return leftBehind
  }
  /** Back, Android Back and Continue later: a turn under way becomes a spot, and the page closes once the phone has it all. */
  async function mayLeave(): Promise<boolean> {
    if (state.phase === 'sweeping') {
      endTurn()
      render()
    }
    return await kept() || leaveBehind(TRIPOD_COPY.leave)
  }
  /** What is done is kept, and Home says so once the phone has stored it. */
  function closed(): void {
    doc.defaultView?.removeEventListener('pagehide', onPageHide)
    doc.defaultView?.removeEventListener('beforeunload', onUnload)
    doc.removeEventListener('visibilitychange', onVisibility)
    unlisten?.()
    sending?.cancel()
    distanceSheet?.close()
    if (state.phase === 'sweeping') endTurn()
    releaseCamera()
    if (sentOff || state.spots.length === 0) return
    void persist().then((saved) => {
      if (!saved) {
        // Closed from code, so nobody was asked.
        if (!leftBehind) showToast(doc, { message: TRIPOD_COPY.lost, kind: 'warn' })
        host.lost?.()
      } else if (!host.readOnly) host.later(state.spots.length)
    })
  }

  // ── A kept capture ─────────────────────────────────────────────────────────
  const restored = (async () => {
    const kept = await host.store.load().catch(() => null)
    if (!kept) return
    const back = restoreTripodCapture(kept.meta, kept.banks)
    if (!back) {
      forget()
      return
    }
    // Something done in this page already outranks what was kept.
    if (state.spots.length > 0 || state.phase !== 'ready' || pending.length > 0 || !page.open) return
    state = back.state
    spotFiles = back.spotFiles
    spotKeys = back.spotKeys
    for (const key of spotKeys) stored.add(key)
    spotSeq = spotKeys.length
    roomName = back.roomName ?? ''
    if (back.projectId && back.projectId !== place?.projectId) place = (await host.placeById?.(back.projectId).catch(() => null)) ?? place
    render()
  })().finally(() => {
    readBack = true
    if (page.open) syncAim(tripodView(state))
  })

  render()
  return {
    element: page.element,
    get open() {
      return page.open
    },
    restored,
    redraw: () => {
      if (page.open && !sending) render()
    },
    kept,
    close: () => page.close(),
  }
}
