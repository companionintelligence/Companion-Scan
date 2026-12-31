/**
 * The consent dialog and the "Camera frames" row in the scanner's side panel (src/capture/keyframe-consent.ts).
 *
 * The row is always there: a switch, the one line that says what is sent and where, what is happening now, and, once
 * this phone has sent frames to this server, a button to delete them, with what that list does not hold. The dialog is
 * the start of a walk, and turning on Photos for 3D (More during it), show to a device that has not agreed: Your first room's question
 * (A04), word for word. The words live in keyframe-consent.ts so the privacy note can quote them.
 *
 * Text goes in as text, so nothing a server answers is ever read as markup. The dialog is the kit's bottom sheet
 * (./fp/sheet.ts), a native `<dialog>`: modal, closes on Escape and Back and any way out but Send photos for 3D is a no.
 */
import { apiUrl, SCAN_SERVER_CHANGE_EVENT } from '../shared/api-base.ts'
import { appLaunch, appLaunchNow } from '../shared/app-launch.ts'
import { KEYFRAME_CONSENT_KEY } from '../shared/storage-keys.ts'
import { captureDestination, primeDestination, type ScanDestination } from '../shared/scan-destination.ts'
import { forgetFramesFromBeforeLaunch, HELD_FRAMES_RETRY_MS, HeldFrames, indexedDbHeldStore } from '../capture/held-frames.ts'
import { RETRY_HELD_EVENT } from '../page-upload-queue.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import {
  CONFIRM_DELETE_SCANS_TEXT,
  confirmDeleteText,
  deleteResultText,
  firstRunWhere,
  HEADSET_PHOTO_CONSENT,
  deleteSentFrames,
  waitingDeletedText,
  waitingScansDeletedText,
  type DropScans,
  dropWaitingScans,
  KEYFRAME_CONSENT_COPY,
  KeyframeConsent,
  KeyframeSessionLedger,
  keyframeStatusText,
  ledgerNote,
  scanServerOrigin,
  serverHost,
  type StreamCounts,
} from '../capture/keyframe-consent.ts'
import {
  type FinalizePayload,
  KeyframeConsentController,
  type StreamerPort,
} from '../capture/keyframe-consent-controller.ts'
import type { StreamerStatus } from '../capture/keyframes.ts'
import { sayFramesFromBeforeLaunch, showQueueNotice } from './queue-notice.ts'
import type { BackStack } from './fp/back-stack.ts'
import { fpButton } from './fp/button.ts'
import { h } from './fp/dom.ts'
import { openSheet } from './fp/sheet.ts'
import { xrCardShown } from '../shared/xr-card.ts'

/** The host the frames go to, as the person would recognise it: the Scan server's, or the page's own. */
export { serverHost }

/** The dialog's paragraphs, in order: A04's block, naming the host. Pure, so the words are tested without a document. */
export function consentDialogParagraphs(host: string, headset = false): string[] {
  return [headset ? HEADSET_PHOTO_CONSENT : KEYFRAME_CONSENT_COPY.firstRun.body, firstRunWhere(host, headset)]
}

/**
 * Asks A04's question (Send photos for 3D?) where photos for 3D are turned on and this server was never answered: More
 * during a walk and the Room page. Its two answers are the same size and style, so no is as easy as yes. Resolves true for
 * Send photos for 3D and false for Not now, Back, Escape or dragging the sheet down.
 */
export function askKeyframeConsent(host: string = serverHost(), doc: Document = document, stack?: BackStack): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let yes = false
    const allow = fpButton(doc, { label: KEYFRAME_CONSENT_COPY.firstRun.ask, kind: 'secondary', block: true })
    allow.id = 'keyframe-consent-allow'
    const decline = fpButton(doc, { label: KEYFRAME_CONSENT_COPY.decline, kind: 'secondary', block: true })
    decline.id = 'keyframe-consent-decline'
    const sheet = openSheet(doc, {
      title: KEYFRAME_CONSENT_COPY.firstRun.title,
      // Where they go is in Muted under what is sent, as Your first room draws it.
      body: consentDialogParagraphs(host, xrCardShown(doc)).map((text, i) => h(doc, 'p', i === 0 ? 'fp-confirm-body' : 'fp-sheet-note', {}, [text])),
      actions: [allow, decline],
      className: 'fp-ask-photos',
      onClose: () => resolve(yes),
    }, stack)
    allow.addEventListener('click', () => {
      yes = true
      sheet.close()
    })
    decline.addEventListener('click', () => sheet.close())
  })
}

export interface ConsentRowOptions {
  container: HTMLElement
  consent: KeyframeConsent
  ledger: KeyframeSessionLedger
  controller: KeyframeConsentController
  /** Whether the streamer is sending now. */
  streaming: () => boolean
}

export interface ConsentRow {
  /** Redraws the status line from the streamer's counters. Call it from the streamer's onStatus. */
  update(status: StreamCounts & { active: boolean; offline: boolean; signInNeeded?: boolean }): void
  /**
   * How many frames wait on this device to be sent to the server in use, and whether a pass is sending them: trying,
   * before the server has answered it, or sending.
   */
  setHeld(count: number, pass?: 'trying' | 'sending'): void
  /** Redraws everything from the consent and the ledger, for a change that is not a status. */
  refresh(): void
}

/**
 * Draws the row into `container` and keeps it in step with the consent, the streamer and the ledger. The switch is
 * `role="switch"`, so a screen reader says it is on or off.
 */
export function mountConsentRow(opts: ConsentRowOptions, doc: Document = document): ConsentRow {
  const { container, consent, ledger, controller } = opts
  const wrap = doc.createElement('div')
  wrap.id = 'keyframe-consent-row'
  // Hidden in a phone app with no saved server (html.scan-no-server): there is nothing to send the frames to.
  wrap.className = 'ui-kfc-row needs-server'

  const label = doc.createElement('div')
  label.className = 'ui-kfc-label'
  label.textContent = 'Camera frames'

  const toggle = doc.createElement('button')
  toggle.type = 'button'
  toggle.id = 'keyframe-consent-switch'
  toggle.className = 'ci-toolbar-pill'
  toggle.setAttribute('role', 'switch')
  // The visible text carries On or Off for the eye; the switch role and aria-checked carry it for a screen reader.
  toggle.setAttribute('aria-label', KEYFRAME_CONSENT_COPY.switchLabel)

  const line = doc.createElement('div')
  line.id = 'keyframe-consent-line'
  line.className = 'ui-kfc-note'
  line.textContent = KEYFRAME_CONSENT_COPY.line

  const status = doc.createElement('div')
  status.id = 'keyframe-consent-status'
  status.setAttribute('aria-live', 'polite')
  status.className = 'ui-kfc-note'

  const remove = doc.createElement('button')
  remove.type = 'button'
  remove.id = 'keyframe-consent-delete'
  remove.className = 'panel-btn-ghost panel-btn-danger'

  // What the list behind the button does not hold: said beside it, because the button says it deletes what this phone sent.
  const listNote = doc.createElement('div')
  listNote.id = 'keyframe-consent-list-note'
  listNote.className = 'ui-kfc-note'

  const result = doc.createElement('div')
  result.id = 'keyframe-consent-result'
  result.setAttribute('role', 'status')
  result.className = 'ui-kfc-note'

  wrap.append(label, toggle, line, status, remove, listNote, result)
  container.appendChild(wrap)

  let counts: StreamCounts = { sent: 0, skipped: 0, failed: 0 }
  let offline = false
  let signInNeeded = false
  let held = 0
  let pass: 'trying' | 'sending' | undefined

  const draw = (): void => {
    const on = consent.granted
    toggle.setAttribute('aria-checked', String(on))
    toggle.textContent = `${KEYFRAME_CONSENT_COPY.switchLabel}: ${on ? 'On' : 'Off'}`
    toggle.classList.toggle('active', on)
    // A pass the server has not answered yet is not said over a standing sign-in: it may be about to be refused again.
    const sending = pass === 'sending' || (pass === 'trying' && !signInNeeded)
    status.textContent = keyframeStatusText({ state: consent.state, streaming: opts.streaming(), counts, offline, held, signInNeeded, sending })
    const sent = ledger.count
    remove.hidden = sent === 0
    remove.textContent = `Delete frames this phone sent (${sent})`
    // Shown whenever the list leaves something out, even with nothing on it to delete: that is when it matters most.
    const note = ledgerNote({ elsewhere: ledger.elsewhere, forgotten: ledger.forgotten })
    listNote.textContent = note
    listNote.hidden = note === ''
  }

  toggle.addEventListener('click', () => {
    result.textContent = ''
    toggle.disabled = true
    // Said only for a switch that was on and is now off: a no to the dialog changes nothing and stopped nothing.
    const wasOn = consent.granted
    // What the switch really deleted, not what the row last showed: a pass may have sent some since.
    let unsent = 0
    void controller.setSwitch(!wasOn, (frames) => { unsent = frames }).then((state) => {
      if (wasOn && state === 'off') result.textContent = [KEYFRAME_CONSENT_COPY.stopped, waitingDeletedText(unsent)].filter(Boolean).join(' ')
    }).finally(() => {
      toggle.disabled = false
      draw()
    })
  })
  remove.addEventListener('click', () => {
    remove.disabled = true
    void controller.deleteSent().then((text) => {
      if (text) result.textContent = text
    }).finally(() => {
      remove.disabled = false
      draw()
    })
  })
  consent.subscribe(draw)
  draw()

  return {
    update(next) {
      counts = { sent: next.sent, skipped: next.skipped, failed: next.failed }
      offline = next.offline
      signInNeeded = next.signInNeeded === true
      draw()
    },
    setHeld(count, next) {
      held = count
      pass = next
      draw()
    },
    refresh: draw,
  }
}

// ── Frames that could not be sent ────────────────────────────────────────────

/**
 * The frames kept on this device (../capture/held-frames.ts), with what is said of them. `row` and `streamer` where the
 * page has them, and `walkAccount` where it takes a walk. Null where the device can keep nothing.
 */
function keptFrames(consent: KeyframeConsent, page: { row?: () => ConsentRow | null, streamer?: StreamerPort, walkAccount?: () => Promise<ScanDestination | null> }): HeldFrames | null {
  if (typeof indexedDB === 'undefined') return null
  return new HeldFrames({
    store: indexedDbHeldStore(),
    consent: () => consent.state,
    server: scanServerOrigin,
    account: { walk: page.walkAccount ?? (() => Promise.resolve(null)), now: primeDestination, last: captureDestination },
    ledger: new KeyframeSessionLedger(),
    // What an earlier run kept is deleted first, in one place, so that it is counted and said once.
    run: () => forgetFramesFromBeforeLaunch().then(appLaunch).then((launch) => launch.run()),
    // For frames kept as the page is left, which cannot wait for the line above.
    runNow: () => appLaunchNow()?.run() ?? null,
    url: apiUrl,
    headers: noQueueHeaders,
    onChange: ({ count, here, elsewhere, why, added, sessions }) => {
      page.row?.()?.setHeld(here)
      page.streamer?.heldWaiting?.(sessions)
      showQueueNotice({ type: 'frames-held', count, here, elsewhere, why, added })
    },
    onProgress: ({ here, sessions, accepted }) => {
      page.row?.()?.setHeld(here, accepted > 0 ? 'sending' : 'trying')
      page.streamer?.heldWaiting?.(sessions)
    },
    onSent: (bySession) => page.streamer?.heldSent?.(bySession),
    onFull: () => showQueueNotice({ type: 'frames-full' }),
    onDropped: (count, why) => {
      if (why === 'closed') return sayFramesFromBeforeLaunch(count)
      const frames = `${count} camera ${count === 1 ? 'frame' : 'frames'}`
      const message = why === 'expired' ? `Dropped ${frames} — ${count === 1 ? 'it' : 'they'} waited 30 days to be sent.`
        : `The server did not accept ${frames}.`
      showQueueNotice({ type: 'frames-dropped', message })
    },
  })
}

/** Deletes every frame kept on this device, for a page with no store of its own open. Resolves how many. Never throws. */
async function forgetKeptFrames(consent: KeyframeConsent): Promise<number> {
  try {
    return await keptFrames(consent, {})?.clear() ?? 0
  } catch (error) {
    console.warn('[keyframes] could not delete the frames waiting on this phone:', error)
    return 0
  }
}

/** Sends what is kept: now, when the network or the person is back, when another server is set, and every minute. */
function sendKeptFrames(held: HeldFrames): void {
  const send = (): void => { void held.send() }
  for (const event of ['online', RETRY_HELD_EVENT, SCAN_SERVER_CHANGE_EVENT]) globalThis.addEventListener?.(event, send)
  setInterval(send, HELD_FRAMES_RETRY_MS)
  send()
}

/** Keeps a consent in step with other tabs, and with the server set on this device. */
function followConsent(consent: KeyframeConsent): void {
  // An answer given in another tab reaches this one through the storage event, and a withdrawal there stops sending here.
  globalThis.addEventListener?.('storage', (event) => {
    if (event.key === KEYFRAME_CONSENT_KEY || event.key === null) consent.refresh()
  })
}

/**
 * For a page that streams nothing, the editor: sends what the scanner kept, so that a sign-in made here sends it too,
 * and says what still waits. One call from src/viewer/viewer.ts.
 */
export function mountKeptFrames(): void {
  const consent = new KeyframeConsent()
  const held = keptFrames(consent, {})
  if (!held) return
  // Withdrawn in another tab: what is kept goes at once, and so does the upload this page has in flight. The scanner's
  // controller does the same for its own page.
  consent.subscribe((state) => {
    if (state === 'withdrawn') void held.clear()
  })
  followConsent(consent)
  globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, () => consent.refresh())
  // After the listener above, so that a change of server is known before anything is sent.
  sendKeptFrames(held)
}

// ── What the scanner mounts ─────────────────────────────────────────────────

export interface KeyframeFramesOptions {
  streamer: StreamerPort
  /**
   * The side panel's footer. Without it there is no row, and the dialog and the rules still work. Read again, like
   * `readOnly`, when a server is set: a phone app connects its first one without loading the page again.
   */
  readonly footer: HTMLElement | null
  /** True when another tab is the scanner, or in Local mode: this page starts nothing. */
  readonly readOnly: boolean
  /** The payload the finalize POST carries when a stream is abandoned. */
  finalizePayload: () => FinalizePayload
  /** Whether the scanner is running. */
  canStreamNow: () => boolean
  /** The account the walk is taken for, as its scan is bound to it: its photos are sent for no other (../capture/held-frames.ts). */
  walkAccount?: () => Promise<ScanDestination | null>
  /** Asks before photos are sent the first time: `askKeyframeConsent`, unless a test answers. */
  ask?: () => Promise<boolean>
  /** Deletes the scans of these walks that wait on this phone to be sent. */
  dropScans?: DropScans
}

/** What main.ts holds on to: the answer, and the four calls it makes into the rules. */
export interface KeyframeFrames {
  consent: KeyframeConsent
  /** A tap on Stream that would start sending: asks first when this device has not agreed. */
  requestStart(start: () => Promise<void>): Promise<boolean>
  /** The streamer's status, for the row. */
  onStatus(status: StreamerStatus): void
  /** A session the streamer opened, for the ledger that "Delete frames this phone sent" reads. */
  noteSession(sessionId: string): void
  /** A scan has begun: streams by default, but only on a device that has agreed (D15). */
  autoStart(): boolean
  /** A scan has begun where this server was never answered for: asks once, and starts on a yes. */
  askAtStart(): Promise<boolean>
  /** The walks this phone remembers sending, for Settings' Delete photos this phone sent. */
  ledger: KeyframeSessionLedger
  /**
   * Settings' Photos for 3D switch, which carries A04's words. On records the yes as the first run does. Off is the
   * panel switch's Off (the yes withdrawn, a stream stopped and the frames waiting dropped).
   */
  setPhotos(on: boolean): Promise<void>
  /** Settings' Delete photos this phone sent, after its confirm: the frames and the scans made from them. */
  deletePhotos(): Promise<string>
}

/**
 * The scanner's consent, once mountKeyframeFrames has built it. The first run records its answer through it, so the scan
 * its Start begins reads that answer: another KeyframeConsent on the page would hold it alone until its next read.
 */
let scannerConsent: KeyframeConsent | null = null
let scannerFrames: KeyframeFrames | null = null

/**
 * Records the first run's answer to photos for 3D (Your first room, src/ui/fp/first-run.ts) against the server in use:
 * through the scanner's consent once it is built and straight into storage before then, where the scanner reads it.
 */
export function recordFirstRunAnswer(photos: boolean): void {
  const consent = scannerConsent ?? new KeyframeConsent()
  if (photos) consent.grant()
  else consent.withdraw()
}

/**
 * Builds this device's consent, its ledger, the rules that tie them to the streamer, and the row in the panel, and
 * keeps the consent in step with other tabs. One call from the scanner.
 */
export function mountKeyframeFrames(opts: KeyframeFramesOptions): KeyframeFrames {
  const consent = new KeyframeConsent()
  scannerConsent = consent
  const ledger = new KeyframeSessionLedger()
  let row: ConsentRow | null = null
  // Frames that cannot be sent are kept on this device, and sent once the server takes them.
  const held = keptFrames(consent, { row: () => row, streamer: opts.streamer, walkAccount: opts.walkAccount })
  const controller = new KeyframeConsentController({
    consent,
    ledger,
    streamer: opts.streamer,
    dropHeld: () => held?.clear() ?? Promise.resolve(0),
    finalizePayload: opts.finalizePayload,
    ask: opts.ask ?? (() => askKeyframeConsent()),
    confirmDelete: (streaming, sessions, waiting) => confirm(confirmDeleteText({ sessions, streaming, waiting })),
    waitingFrames: async () => await held?.waitingCount() ?? 0,
    confirmDeleteScans: () => confirm(CONFIRM_DELETE_SCANS_TEXT),
    dropScans: opts.dropScans,
    get readOnly() { return opts.readOnly },
    canStreamNow: opts.canStreamNow,
  })
  followConsent(consent)
  const drawRow = (): void => {
    const container = row ? null : opts.footer
    if (container) row = mountConsentRow({ container, consent, ledger, controller, streaming: () => opts.streamer.active })
  }
  drawRow()
  // A yes was given for a Scan server. When the device is pointed at another one the yes no longer counts: sending stops, and
  // the row asks again. The list of sessions is redrawn for the server now in use.
  globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, () => {
    consent.refresh()
    drawRow()
    row?.refresh()
    keepFrames()
  })
  // The writer tab sends what is kept, as it sends the offline queue. After the listener above, so that a change of
  // server is known before anything is sent. Once: with the first server, where the page opened with none.
  function keepFrames(): void {
    if (!held || opts.readOnly || opts.streamer.held === held) return
    opts.streamer.held = held
    // The next frame goes at once to find out, when something has changed: the person may have signed in.
    for (const event of ['online', RETRY_HELD_EVENT]) globalThis.addEventListener?.(event, () => opts.streamer.retryNow?.())
    globalThis.addEventListener?.(SCAN_SERVER_CHANGE_EVENT, () => opts.streamer.retryNow?.(true))
    sendKeptFrames(held)
  }
  keepFrames()
  const frames: KeyframeFrames = {
    consent,
    requestStart: (start) => controller.requestStart(start),
    onStatus: (status) => row?.update(status),
    noteSession: (sessionId) => {
      controller.noteSession(sessionId)
      row?.refresh()
    },
    autoStart: () => controller.autoStart(),
    askAtStart: () => controller.askAtStart(),
    ledger,
    setPhotos: async (on) => {
      if (on) consent.grant()
      else await controller.setSwitch(false)
      row?.refresh()
    },
    deletePhotos: async () => {
      const text = await controller.deleteConfirmed()
      row?.refresh()
      return text
    },
  }
  scannerFrames = frames
  return frames
}

/** Settings' Photos for 3D (docs/factory/29-footprint-redesign/0005), read when Settings draws. */
export interface SettingsPhotos {
  /** A yes for the server in use, as the switch shows it. */
  granted: boolean
  /** The walks this phone remembers sending to it, for the delete confirm's count. */
  walks: number
  /** The switch, which carries A04's words. */
  set(on: boolean): Promise<void>
  /**
   * Delete photos this phone sent, after Settings' confirm: the frames and the scans made from them. `dropScans` deletes
   * those that wait on this phone, where no scanner has mounted with its own.
   */
  deleteSent(dropScans?: DropScans): Promise<string>
}

/**
 * Settings reaches photos for 3D through here and nowhere else. Once the scanner has mounted, through its mount, so a
 * change stops a stream and redraws the panel's row. Before then, through the same consent and ledger in storage,
 * with no stream to stop.
 */
export function settingsPhotos(): SettingsPhotos {
  const frames = scannerFrames
  const consent = frames?.consent ?? new KeyframeConsent()
  const ledger = frames?.ledger ?? new KeyframeSessionLedger()
  return {
    granted: consent.granted,
    walks: ledger.count,
    set: async (on) => {
      if (frames) await frames.setPhotos(on)
      else {
        recordFirstRunAnswer(on)
        if (!on) await forgetKeptFrames(consent)
      }
    },
    deleteSent: async (dropScans) => {
      if (frames) return frames.deletePhotos()
      const hadAny = ledger.count > 0
      // Photos not sent yet go too, and first, as in KeyframeConsentController.deleteAll. With no walk to name nothing was asked.
      const kept = hadAny ? await forgetKeptFrames(consent) : 0
      const unsent = await dropWaitingScans(ledger, dropScans)
      const said = deleteResultText(await deleteSentFrames(ledger, undefined, { withScans: true }), hadAny, true)
      return [said, waitingDeletedText(kept), waitingScansDeletedText(unsent)].filter(Boolean).join(' ')
    },
  }
}

/**
 * The Room page's Turn on, for a walk that sent no photos for 3D (docs/factory/29-footprint-redesign/0011). Settings'
 * switch says beside it where the photos go. This button doesn't, so it asks first, as More does during a walk (A14).
 */
export const roomPhotos = {
  on: (): boolean => settingsPhotos().granted,
  turnOn: async (): Promise<void> => {
    if (await askKeyframeConsent()) await settingsPhotos().set(true)
  },
}
