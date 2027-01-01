/**
 * The first run (docs/factory/29-footprint-redesign/0003): from opening the app to walking the first room on three
 * pages. Welcome and connect (A01) with the No server yet? sheet; Sign in with Companion Account (A02, ./sign-in-page.ts)
 * or Type the address (A03, a sheet over A01); then Your first room (A04), whose two Start buttons answer the
 * photos-for-3D question and start the walk inside the same tap (A05), so the camera prompt and on iOS the motion
 * request, come from that tap.
 *
 * A phone with no server opens on A01; one with a server opens on A04. A01 and A04 are root pages: the screen itself,
 * with no layer on the back stack. In a browser the server is the page's own site. One without a server (the static
 * public site) says so on A04: no Connected, no photos question, one Start. Opened from Home (Connect, or a way that needs a server) they name Home and Back goes
 * there: without it a phone's Back did nothing and No server yet? was the only way out. A02 is a layer page and A03, A02b, the found server and No server yet? are sheets.
 *
 * The server address is api-base.ts's, checked by server-setting.ts's checkServer; the answer to the photos question
 * is the consent record (src/capture/keyframe-consent.ts) against this server, written through the scanner's own consent
 * (recordFirstRunAnswer in src/ui/keyframe-consent-ui.ts) so the walk reads it; what A04 says the person will get comes
 * from the server's capability report (src/shared/server-capabilities.ts). `companion-scan-onboarded` is written when
 * the walk starts and on Try it without a server.
 *
 * The words are the design's, in the *_COPY tables and firstRoomView(), which tests/unit/node/footprint_first_run.test.ts
 * and the startup word budget (tests/support/startup-budget.ts) read.
 */
import { phoneCodeButton, phonePairChoices } from '../pair-entry.ts'
import { otherSignIns } from '../scan-pair.ts'
import { PHONE_PAIRED_EVENT } from '../scan-pair-dialog.ts'
import { canKeepModels } from '../kept-models.ts'
import { simulationLink } from './simulation-link.ts'
import { androidMode, apiBase, appHasNoServer, noteStaticScanSite, isNativeShell, parseServerAddress, saveServerAddress, type ServerAddress } from '../../shared/api-base.ts'
import { pendingCode, portalAddress } from '../../shared/portal-device-sign-in.ts'
import { serverBuilds3d, type Builds3d } from '../../shared/server-capabilities.ts'
import { beginShellSignIn, systemBrowser } from '../../shared/shell-sign-in.ts'
import { boundedSignal } from '../../shared/bounded-signal.ts'
import { ONBOARDING_KEY } from '../../shared/storage-keys.ts'
import { cameraAllowed } from '../../ar/camera-access.ts'
import { firstRunWhere, HEADSET_PHOTO_CONSENT, KEYFRAME_CONSENT_COPY, KeyframeConsent, serverHost } from '../../capture/keyframe-consent.ts'
import { recordFirstRunAnswer } from '../keyframe-consent-ui.ts'
import { appShell, headsetGuidance, type AppShell } from '../platform-advice.ts'
import { headsetImportsOnly } from '../../shared/pico.ts'
import { SIGN_IN_FAILED, siteHasNoServer } from '../ftue-status.ts'
import { checkServer, PROBLEM_TEXT, STORAGE_BLOCKED } from '../server-setting.ts'
import type { LucideName } from '../icons.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { namingDevice } from './device-word.ts'
import { h, iconEl, uid } from './dom.ts'
import { fpField, setFieldError, type Field } from './field.ts'
import { fpMark } from './mark.ts'
import { fpPrimer } from './notices.ts'
import { openPage, type PageHandle, type PageOptions } from './page.ts'
import { fpPill } from './pill.ts'
import { fpRoomArt } from './room-art.ts'
import { fpSheetNote, openSheet, setSheetBusy, type SheetHandle } from './sheet.ts'
import { openServerSignInSheet, openSignInPage, serverName, type FoundServer } from './sign-in-page.ts'
import { showToast } from './toast.ts'

// ── The words ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A01, Welcome and connect. The drawing's names are its own (./room-art.ts). */
export const WELCOME_COPY = {
  title: 'Scan a room in 3D',
  body: 'Walk around a room with your phone. Your own server names what\'s in it and keeps the scan.',
  heading: 'Connect your server',
  signIn: 'Sign in with Companion Account',
  signInNote: 'Finds your server and Companion Memory on your account.',
  typeAddress: 'Type the address',
  noServer: 'No server yet?',
} as const

const HEADSET_WELCOME = {
  title: 'Scan with your headset',
  body: 'Live tracking depends on your headset. Without camera images, tracking is a preview only. You can also try a practice room.',
  note: 'Without a server, scans stay on this headset. Object labels and 3D reconstruction need a server.',
  noAnswer: 'No answer from that address. Check for a typo and make sure your headset can reach the server.',
} as const

/** A03, Type the address. The http error is today's, from server-setting.ts. */
export const ADDRESS_COPY = {
  title: 'Your server\'s address',
  label: 'Address',
  prefix: 'https://',
  placeholder: 'scan.example.ts.net',
  help: 'It\'s in Companion Hub under Apps > Companion Scan.',
  connect: 'Connect',
  busy: 'Connecting',
  cancel: 'Cancel',
  notHttps: PROBLEM_TEXT['not-https'],
  notAddress: 'That isn\'t a web address. Check for a typo.',
  noAnswer: 'No answer from that address. Check it, then check that this phone is on the same network as the server.',
  wrongServer: 'Something answered, but it isn\'t a Companion Scan server. Check the address in Companion Hub.',
} as const

/** The No server yet? sheet. */
export const NO_SERVER_COPY = {
  title: 'You need a server first',
  body: 'Companion Scan keeps your scans on a server you own. The quickest way to get one is Companion Hub. Install Companion Scan from its store, then come back here.',
  setUp: 'How to set one up',
  without: 'Try it without a server',
  note: 'Without a server, nothing gets named and nothing is built in 3D. Your scans wait on this phone until you connect.',
} as const

/** The toast once a server is connected and the status at the top of A04. */
export function connectedText(name: string): string {
  return `Connected to ${name}`
}

/** A04, Your first room, but for the photos question, whose words are the consent record's (KEYFRAME_CONSENT_COPY). */
export const FIRST_ROOM_COPY = {
  title: 'Your first room',
  tips: [
    { icon: 'smartphone', text: 'Hold your phone up' },
    { icon: 'footprints', text: 'Walk slowly along the walls' },
    { icon: 'grid-2x2-check', text: 'Tilt down to the floor, then up to the ceiling' },
  ] as ReadonlyArray<{ icon: LucideName, text: string }>,
  getHeading: 'You\'ll get',
  get: {
    yes: () => 'The room as a 3D model, the things in it with a photo of each and a plan of the floor.',
    no: () => 'The things in the room with a photo of each, a rough plan of the floor and 3D dots.',
    unknown: () => 'The things in the room with a photo of each and a rough plan of the floor.',
  },
  server: {
    yes: (name: string) => `${name} can build 3D now.`,
    no: (name: string) => `${name} can't build 3D yet. It keeps the photos for later.`,
    unknown: (name: string) => `${name} didn't say if it builds 3D. It keeps the photos for later.`,
  },
  /** On a site without a server, in place of the status, what you'll get, the photos question and the two Starts. */
  noServer: {
    status: 'Local only · No server',
    simulation: 'Practice without using your camera.',
    server: 'Using a Scan server',
    get: 'Make a rough floor plan. Your scan stays on this phone.',
    body: 'For object names and 3D models, open Companion Scan from your Companion Hub.',
    start: 'Start scanning',
  },
  primer: 'Your phone asks to use the camera next.',
  primerIos: 'Your phone asks to use the camera and motion next.',
  otherWays: 'Other ways to scan',
} as const

// ── A04's words for one state ────────────────────────────────────────────────────────────────────────────────────────

const HEADSET_TIPS: typeof FIRST_ROOM_COPY.tips = [
  { icon: 'footprints', text: 'Make sure you have room to move' },
  { icon: 'move-3d', text: 'Look slowly along the walls' },
  { icon: 'grid-2x2-check', text: 'Pause to look down at the floor and up at the ceiling' },
]

export interface FirstRoomInput {
  /** A presentation hint only. The session decides whether tracking and camera images are available. */
  headset?: boolean
  /** The server's name (beta-red) and host (beta-red.capybara-ulmer.ts.net:18443). */
  name: string
  host: string
  builds: Builds3d
  /** This device already said yes to photos for 3D, for this server. */
  consentGiven: boolean
  /** iOS asks for motion as well as the camera (in Safari: the iOS app's web view grants motion without asking). */
  ios: boolean
  /** The camera is allowed already, so no prompt follows and the primer goes. */
  cameraAllowed: boolean
  /** A headset whose camera permission does not mean camera images (headsetImportsOnly, src/shared/pico.ts). */
  importsOnly?: boolean
  /** The page's own site runs no server (siteHasNoServer, src/ui/ftue-status.ts): the server's fields say nothing then. */
  noServer?: boolean
}

export interface FirstRoomView {
  status: string
  title: string
  tips: readonly string[]
  getHeading: string
  get: string
  /** The photos question, or null once it has been answered yes for this server. */
  ask: { title: string, body: string, server: string, where: string, host: string } | null
  /** The line that replaces the question once it has been answered yes. */
  given: string | null
  /** What replaces the question on a site without a server. */
  noServer: { simulation: string, server: string, body: string, setUp: string } | null
  /** The Start buttons, the yes first. */
  starts: readonly string[]
  primer: string | null
  otherWays: string
}

export function firstRoomView(input: FirstRoomInput): FirstRoomView {
  const consent = KEYFRAME_CONSENT_COPY.firstRun
  // Some headsets give a page no camera images, whatever the permission says (headsetImportsOnly). Another that has
  // allowed the camera gets the phone's promise.
  const unsureOfImages = !!input.headset && (!input.cameraAllowed || !!input.importsOnly)
  const same = {
    title: FIRST_ROOM_COPY.title,
    tips: (input.headset ? HEADSET_TIPS : FIRST_ROOM_COPY.tips).map((tip) => tip.text),
    getHeading: unsureOfImages ? 'What to expect' : FIRST_ROOM_COPY.getHeading,
    primer: input.cameraAllowed ? null : input.headset ? 'Your headset may ask for access when you start.'
      : input.ios ? FIRST_ROOM_COPY.primerIos : FIRST_ROOM_COPY.primer,
    otherWays: FIRST_ROOM_COPY.otherWays,
  }
  if (input.noServer) {
    const words = FIRST_ROOM_COPY.noServer
    const get = input.headset ? 'Tracking may be available in preview only. Any saved scan stays on this headset.' : words.get
    return {
      ...same, status: words.status, getHeading: input.headset ? 'What to expect' : 'Scan your own room', get,
      ask: null, given: null, starts: [words.start],
      noServer: { simulation: words.simulation, server: words.server, body: words.body, setUp: NO_SERVER_COPY.setUp },
    }
  }
  return {
    ...same,
    status: connectedText(input.name),
    get: unsureOfImages
      ? 'Without camera images, tracking is a preview only. You can import photos or video later.'
      : FIRST_ROOM_COPY.get[input.builds](),
    ask: input.consentGiven ? null : {
      title: consent.title,
      body: input.headset ? HEADSET_PHOTO_CONSENT : consent.body,
      server: FIRST_ROOM_COPY.server[input.builds](input.name),
      where: firstRunWhere(input.host, input.headset),
      host: input.host,
    },
    given: input.consentGiven ? consent.given : null,
    noServer: null,
    starts: input.consentGiven ? [consent.allow] : [consent.allow, consent.decline],
  }
}

// ── The address field ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the address field holds and whether its fixed `https://` shows. A pasted https:// is folded into the prefix;
 * any other scheme (http://) hides the prefix, so the field reads as typed and Connect says why it is refused.
 */
export function foldAddress(value: string): { value: string, prefix: boolean } {
  const text = value.replace(/^\s+/, '')
  if (/^https:\/\//i.test(text)) return { value: text.replace(/^https:\/\//i, ''), prefix: true }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(text)) return { value: text, prefix: false }
  return { value: text, prefix: true }
}

/** The address the field holds, as an origin, or why it is refused. */
export function typedAddress(value: string): ServerAddress {
  const folded = foldAddress(value)
  return parseServerAddress(folded.prefix ? `https://${folded.value.trim()}` : folded.value)
}

/** The field's error for a refused address: today's words for http, the design's for every other problem. */
export function addressProblemText(address: Exclude<ServerAddress, { ok: true }>): string {
  return address.problem === 'not-https' ? ADDRESS_COPY.notHttps : ADDRESS_COPY.notAddress
}

/** What a server said to a typed address's sign-in check: sign-in is off, it is on and asks first, or no answer. */
export type SignInNeed = 'open' | 'asks' | 'unknown'

/**
 * Asks the server at `origin` whether it wants a sign-in, before it is saved: /authenticate/whoami without a session.
 * `stop` ends the question early, as Cancel on the address sheet does. The answer is then unknown.
 */
export async function serverSignInNeed(origin: string, fetchFn: typeof fetch = (...args) => fetch(...args), stop?: AbortSignal): Promise<SignInNeed> {
  try {
    const res = await fetchFn(`${origin}/authenticate/whoami`, { credentials: 'omit', cache: 'no-store', signal: boundedSignal(8_000, stop) })
    // A server registers its sign-in routes only with sign-in on (server/portal_auth.ts).
    if (res.status === 401 || res.status === 403) return 'asks'
    if (res.status === 404) return 'open'
    if (!res.ok || res.redirected) return 'unknown'
    const who = await res.json()
    return typeof who?.sub === 'string' || typeof who?.email === 'string' ? 'open' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Hub SSO can protect both /health and /authenticate/whoami. Only the explicit, public sign-in status is enough
 * to offer the browser sign-in in that case. No address is saved until the server accepts the exchange. */
async function protectedServer(origin: string, stop?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/authenticate/status`, {
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: boundedSignal(8_000, stop),
    })
    return response.ok && (await response.json())?.enabled === true
  } catch {
    return false
  }
}

// ── The flow ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How the first run ended: the walk started, it could not, the person went on without a server, or chose another way. */
export type FirstRunEnd = 'walk' | 'no-walk' | 'without-server' | 'other-ways' | 'back'

export interface FirstRunOptions {
  doc?: Document
  /**
   * Starts the walk, called inside the Start tap so the camera and motion requests are in its gesture. Resolves true
   * once the camera runs and false when it did not start. Null when no walk can start on this page.
   */
  startWalk: () => Promise<boolean> | null
  /** Called once, as the first run closes. */
  onEnd: (how: FirstRunEnd) => void
  /** Opens at Welcome and connect whatever the server (`?firstrun=welcome`, for tests). */
  welcome?: boolean
  /** Opened over a page that Back goes to, by its name (Home). Left out, its pages are the screen itself. */
  back?: { label: string }
}

export interface FirstRun {
  readonly open: boolean
  close(): void
}

function markOnboarded(): void {
  try {
    globalThis.localStorage?.setItem(ONBOARDING_KEY, '1')
  } catch {
    // Storage blocked: the first run shows again next time.
  }
}

/**
 * A motion prompt follows the camera's. Only Safari's engine on an iPhone or iPad asks for motion
 * (src/ui/platform-advice.ts). The iOS app doesn't: its web view grants it without a prompt
 * (tests/unit/node/mobile_shell_config.test.ts). Having `requestPermission` is not enough to tell: Chromium has it too
 * now (seen in Android's WebView 158) and answers "granted" without asking. An iPad says it is a Mac, with a touch screen.
 */
export function motionAsked(scope: MotionScope = globalThis as MotionScope, shell: AppShell = appShell()): boolean {
  if (shell === 'ios' || typeof scope.DeviceMotionEvent?.requestPermission !== 'function') return false
  const { userAgent = '', maxTouchPoints = 0 } = scope.navigator ?? {}
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/** The parts of the window {@link motionAsked} reads. */
export interface MotionScope {
  DeviceMotionEvent?: { requestPermission?: unknown }
  navigator?: { userAgent?: string; maxTouchPoints?: number }
}

/** `text` with `host` in it kept on one line. */
function hostKeptWhole(doc: Document, text: string, host: string): Array<Node | string> {
  const at = text.indexOf(host)
  if (at < 0 || !host) return [text]
  return [text.slice(0, at), h(doc, 'span', 'fp-nowrap', {}, [host]), text.slice(at + host.length)]
}

function openExternal(doc: Document, url: string): void {
  const opener = systemBrowser()
  if (opener) void opener(url).catch(() => undefined)
  else doc.defaultView?.open(url, '_blank', 'noopener')
}

/** The page that says how to get a server: How to set one up, here and on Home's card. */
export function openServerSetUp(doc: Document = document): void {
  openExternal(doc, portalAddress())
}

export interface AddressSheetOptions {
  doc?: Document
  /** The server answered and is this device's now. `above` is the sheet, which the next page closes once it is up. */
  onConnected: (server: FoundServer, above?: SheetHandle) => Promise<void>
  /** The server asks for a sign-in and the person chose the Companion Account (A02). */
  onCompanion: () => void
}

/**
 * Type the address (A03): the address, checked, then the server saved as this device's. A server that asks for a
 * sign-in turns the sheet into A02b. The first run opens it from Welcome and connect. Settings opens it from Change server
 * (docs/factory/29-footprint-redesign/0005).
 */
export function openAddressSheet(options: AddressSheetOptions): SheetHandle {
  const doc = options.doc ?? document

  // ── A02b ──
  const openServerSignIn = (server: FoundServer, redirected = false): void => {
    openServerSignInSheet({
      doc,
      server,
      redirected,
      onCompanion: () => options.onCompanion(),
      onServer: () => {
        const controller = new AbortController()
        const cancel = fpButton(doc, { label: 'Cancel', kind: 'secondary', block: true })
        const waiting = openSheet(doc, {
          title: 'Waiting for sign-in',
          body: [h(doc, 'p', 'fp-t-secondary fp-found-host', {}, [serverHost(server.origin)])],
          actions: [cancel],
          onClose: () => controller.abort(),
        })
        cancel.addEventListener('click', () => waiting.close())
        const onFinished = (signedIn: boolean): void => {
          if (!waiting.open) return
          if (signedIn) {
            setSheetBusy(waiting, true)
            void options.onConnected(server, waiting)
          } else {
            waiting.close()
            showToast(doc, { message: SIGN_IN_FAILED, kind: 'err' })
          }
        }
        void beginShellSignIn({ origin: server.origin, signal: controller.signal, onFinished }).catch(() => onFinished(false))
      },
    })
  }

  const field: Field = fpField(doc, {
    label: ADDRESS_COPY.label,
    prefix: ADDRESS_COPY.prefix,
    placeholder: ADDRESS_COPY.placeholder,
    help: ADDRESS_COPY.help,
    type: 'url',
    inputMode: 'url',
    autocomplete: 'url',
  })
  const prefix = field.element.querySelector<HTMLElement>('.fp-input-prefix')
  const box = field.element.querySelector<HTMLElement>('.fp-input')
  const help = field.element.querySelector<HTMLElement>('.fp-field-help')
  const connect = fpButton(doc, { label: ADDRESS_COPY.connect, kind: 'primary', block: true })
  // Shown only while the server is being checked.
  const cancel = fpButton(doc, { label: ADDRESS_COPY.cancel, kind: 'secondary', block: true })
  cancel.hidden = true
  let busy = false
  // The check under way, until its answer is in. Stopping it leaves the sheet up with the address as typed.
  let checking: AbortController | null = null
  const stopCheck = (): void => {
    if (!checking) return
    checking.abort()
    checking = null
    lock(false)
    field.input.focus()
  }
  const sheet = openSheet(doc, {
    title: ADDRESS_COPY.title,
    body: [field.element],
    actions: [connect, cancel],
    className: 'fp-address',
    initialFocus: field.input,
    // While it reads Connecting the check's answer decides what comes next, so Back, Escape, the scrim and a drag
    // don't close the sheet. During the check they stop it, as Cancel does. Once the address is saved the sheet waits
    // for the next page, which closes it.
    ask: () => {
      if (!busy) return true
      stopCheck()
      return false
    },
  })
  cancel.addEventListener('click', stopCheck)
  const fold = (): void => {
    const folded = foldAddress(field.input.value)
    if (folded.value !== field.input.value) field.input.value = folded.value
    if (prefix) prefix.hidden = !folded.prefix
  }
  const showError = (message: string | null): void => {
    setFieldError(doc, field, message)
    // The error takes the help line's place, as the design draws it.
    if (help) help.hidden = message !== null
  }
  field.input.addEventListener('input', () => {
    fold()
    if (field.input.getAttribute('aria-invalid') === 'true') showError(null)
  })
  const lock = (locked: boolean): void => {
    busy = locked
    field.input.readOnly = locked
    box?.classList.toggle('is-locked', locked)
    setButtonBusy(doc, connect, locked ? ADDRESS_COPY.busy : null)
    setSheetBusy(sheet, locked)
    cancel.hidden = !locked
  }
  const submit = async (): Promise<void> => {
    if (busy) return
    fold()
    const address = typedAddress(field.input.value)
    if (!address.ok) {
      showError(addressProblemText(address))
      field.input.focus()
      return
    }
    showError(null)
    const run = new AbortController()
    const stopped = run.signal
    checking = run
    lock(true)
    const answered = await checkServer(address.origin, undefined, stopped)
    if (stopped.aborted || !sheet.open) return
    let need = answered === 'ok' ? await serverSignInNeed(address.origin, undefined, stopped) : 'unknown'
    if (need === 'unknown' && !stopped.aborted && sheet.open && await protectedServer(address.origin, stopped)) need = 'asks'
    if (stopped.aborted || !sheet.open) return
    // The answer is in: from here Cancel has nothing to stop.
    checking = null
    cancel.hidden = true
    if (need === 'unknown' && answered !== 'redirected') {
      lock(false)
      showError(answered === 'not-scan' ? ADDRESS_COPY.wrongServer : headsetGuidance(doc) ? HEADSET_WELCOME.noAnswer : namingDevice(ADDRESS_COPY.noAnswer))
      return
    }
    const server: FoundServer = { origin: address.origin, name: serverName(address.origin) }
    if (need !== 'open') {
      // The address sheet turns into A02b.
      lock(false)
      sheet.close()
      openServerSignIn(server, need === 'unknown')
      return
    }
    if (!saveServerAddress(server.origin)) {
      lock(false)
      showError(STORAGE_BLOCKED)
      return
    }
    // The busy Connect stays up while what the server builds is read; the sheet goes as Your first room comes up.
    try {
      await options.onConnected(server, sheet)
    } finally {
      // A next page that failed or never came up leaves the sheet open: it is an ordinary sheet again, which Back closes.
      if (sheet.open) lock(false)
    }
  }
  connect.addEventListener('click', () => { void submit() })
  field.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  })
  return sheet
}

/** Opens the first run: Welcome and connect on a phone with no server, else Your first room with the server in use. */
export function openFirstRun(options: FirstRunOptions): FirstRun {
  const doc = options.doc ?? document
  const headset = headsetGuidance(doc)
  const welcome = headset ? HEADSET_WELCOME : WELCOME_COPY
  let root: PageHandle | null = null
  let ended = false

  const end = (how: FirstRunEnd): void => {
    if (ended) return
    ended = true
    doc.removeEventListener?.(PHONE_PAIRED_EVENT, paired)
    const page = root
    root = null
    page?.close()
    options.onEnd(how)
  }

  const replaceRoot = (next: () => PageHandle): void => {
    // The old page goes first: each page puts back only what it made inert.
    const old = root
    root = null
    old?.close()
    root = next()
  }
  /** A01 and A04: the screen itself, or with `back` a page its Back leaves to where it was opened from. */
  const openRoot = (page: PageOptions): PageHandle => {
    if (!options.back) return openPage(doc, page)
    const opened: PageHandle = openPage(doc, { ...page, back: options.back, onClose: () => { if (root === opened) end('back') } })
    return opened
  }

  // A QR approval, including an invitation opened by the OS, returns to the consent screen.
  // The camera used to read the QR is stopped. Starting the walk still requires a separate tap.
  const paired = (): void => {
    const origin = apiBase()
    if (origin && !ended) void showFirstRoom({ origin, name: serverName(origin) })
  }

  // ── A01 ──
  const showWelcome = (): void => {
    const heading = h(doc, 'h1', 'fp-t-display fp-welcome-title', {}, [welcome.title])
    const signIn = fpButton(doc, { label: WELCOME_COPY.signIn, kind: 'primary', icon: 'log-in', block: true })
    const type = fpButton(doc, { label: WELCOME_COPY.typeAddress, kind: 'secondary', icon: 'keyboard', block: true })
    const noServer = fpButton(doc, { label: androidMode() === 'local' ? 'Use Local mode' : WELCOME_COPY.noServer, kind: 'text' })
    noServer.classList.add('is-flush')
    signIn.addEventListener('click', () => { openSignIn() })
    type.addEventListener('click', () => { openAddress() })
    noServer.addEventListener('click', () => { openNoServer() })
    replaceRoot(() => openRoot({
      heading,
      className: 'fp-welcome',
      body: [
        fpMark(doc, 32),
        heading,
        h(doc, 'p', 'fp-t-body fp-welcome-lede', {}, [namingDevice(androidMode() === 'local' ? 'Detect objects and save a map on this phone. Connect your server for reconstruction and Companion Memory.' : welcome.body)]),
        fpRoomArt(doc),
        h(doc, 'section', 'fp-welcome-connect', {}, [
          h(doc, 'h2', 'fp-t-heading', {}, [WELCOME_COPY.heading]),
          signIn,
          h(doc, 'p', 'fp-t-secondary', {}, [WELCOME_COPY.signInNote]),
          ...phonePairChoices(doc, undefined, undefined, openSignIn),
          type,
          noServer,
          simulationLink(doc, 'onboard-simulation'),
        ]),
      ],
    }))
  }

  // ── A02 ──
  const openSignIn = (noQr = false): void => {
    const page: PageHandle = openSignInPage({
      doc, noQr,
      onConnected: (server) => showFirstRoom(server, page),
      onTypeAddress: () => openAddress(),
      onNoServer: () => openNoServer(),
    })
  }

  // ── No server yet? ──
  const openNoServer = (): SheetHandle => {
    const setUp = fpButton(doc, { label: NO_SERVER_COPY.setUp, kind: 'primary', block: true })
    const without = fpButton(doc, { label: NO_SERVER_COPY.without, kind: 'secondary', block: true })
    const local = !headset && canKeepModels()
    const body = h(doc, 'p', 'fp-t-body fp-sheet-text', {}, [namingDevice(local && androidMode() === 'local'
      ? 'Object detection and 3D maps work on this phone. Choose Hybrid or Server in Settings to share future walks.'
      : local
      ? 'You can save a walk on this phone. Connect a Scan server for object names and 3D reconstruction.'
      : NO_SERVER_COPY.body)])
    const sheet = openSheet(doc, {
      title: local ? 'Scan without a server' : NO_SERVER_COPY.title,
      body: [body],
      actions: [setUp, without, fpSheetNote(doc, namingDevice(local
        ? 'Your saved models stay on this phone until you share or delete them.'
        : headset ? HEADSET_WELCOME.note : NO_SERVER_COPY.note))],
      className: 'fp-no-server',
      describedBy: body,
    })
    setUp.addEventListener('click', () => openServerSetUp(doc))
    without.addEventListener('click', () => {
      markOnboarded()
      sheet.close()
      end('without-server')
    })
    return sheet
  }

  // ── A03 and A02b ──
  const openAddress = (): SheetHandle => openAddressSheet({
    doc,
    onConnected: (server, above) => showFirstRoom(server, above),
    onCompanion: () => openSignIn(),
  })

  // ── A04 ──
  // The persistent connection status on this page replaces a toast that obscured the photo consent details.
  const showFirstRoom = async (server: FoundServer, above?: PageHandle | SheetHandle): Promise<void> => {
    // A browser's server is the site the page came from, which may not run one.
    const ownSite = server.origin === doc.defaultView?.location.origin
    const [builds, allowed, noServer] = await Promise.all([serverBuilds3d(server.origin), cameraAllowed(), ownSite ? siteHasNoServer() : false])
    if (noServer) noteStaticScanSite()
    if (ended) return
    const view = firstRoomView({
      headset,
      name: server.name,
      host: serverHost(server.origin),
      builds,
      // A yes to this server already: the question is not asked again.
      consentGiven: new KeyframeConsent().granted,
      ios: motionAsked(),
      cameraAllowed: allowed,
      importsOnly: headsetImportsOnly(doc),
      noServer,
    })
    above?.close()
    replaceRoot(() => drawFirstRoom(view, builds))
  }

  const drawFirstRoom = (view: FirstRoomView, builds: Builds3d): PageHandle => {
    const heading = h(doc, 'h1', 'fp-t-display fp-first-room-title', {}, [view.title])
    const status = fpPill(doc, { label: view.status, ...(view.noServer ? { kind: 'neutral', icon: 'info' } : { kind: 'success', icon: 'circle-check' }) })
    status.setAttribute('role', 'status')
    const icons = headset ? HEADSET_TIPS : FIRST_ROOM_COPY.tips
    const tips = h(doc, 'ul', 'fp-tips', {}, view.tips.map((text, i) => h(doc, 'li', '', {}, [iconEl(doc, icons[i]!.icon), namingDevice(text)])))
    const getHeading = h(doc, 'h2', 'fp-t-heading', {}, [view.getHeading])
    const get = h(doc, 'section', 'fp-get', {}, [getHeading, h(doc, 'p', 'fp-t-body', {}, [namingDevice(view.get)])])
    const simulation = simulationLink(doc, 'first-room-simulation')
    const parts: Array<Node | null> = [status, heading]
    if (view.noServer) {
      const noteId = uid('fp-practice')
      simulation.classList.add('fp-btn', 'is-primary', 'is-block')
      simulation.setAttribute('aria-describedby', noteId)
      parts.push(h(doc, 'div', 'fp-practice', {}, [simulation, h(doc, 'p', 'fp-t-secondary', { id: noteId }, [view.noServer.simulation])]), get, tips)
    } else parts.push(tips, get)
    // A saved server can now require sign-in. Don't wait on the network to show
    // the start choices, and never insert an old server's action after a change.
    const origin = apiBase()
    const manual = phoneCodeButton(doc)
    if (manual) {
      void Promise.all([serverSignInNeed(origin), otherSignIns()]).then(([need, { pair }]) => {
        if (need === 'asks' && pair && status.isConnected && origin === apiBase()) status.after(manual)
      })
    }
    let askHeading: HTMLElement | null = null
    if (view.ask) {
      askHeading = h(doc, 'h2', 'fp-t-heading', {}, [view.ask.title])
      parts.push(h(doc, 'section', 'fp-ask', {}, [
        askHeading,
        h(doc, 'p', '', {}, [namingDevice(view.ask.body)]),
        h(doc, 'p', `fp-ask-server is-${builds}`, {}, [h(doc, 'span', 'fp-ask-dot', { 'aria-hidden': 'true' }), view.ask.server]),
        h(doc, 'p', 'fp-ask-where', {}, hostKeptWhole(doc, view.ask.where, view.ask.host)),
      ]))
    } else if (view.given) {
      parts.push(h(doc, 'p', 'fp-t-secondary fp-ask-given', {}, [view.given]))
    }
    // The two photo-consent choices on a connected server keep equal weight.
    const startButtons = view.starts.map((label) => fpButton(doc, { label, kind: 'secondary', block: true, ...(view.noServer ? { icon: 'camera' } : {}) }))
    const starts = h(doc, 'div', 'fp-starts', askHeading ? { role: 'group' } : {}, startButtons)
    if (askHeading) {
      askHeading.id = uid('fp-ask')
      starts.setAttribute('aria-labelledby', askHeading.id)
    }
    parts.push(starts)
    if (view.primer) parts.push(fpPrimer(doc, { text: namingDevice(view.primer) }))
    const otherWays = fpButton(doc, { label: view.otherWays, kind: 'text' })
    otherWays.classList.add('is-flush')
    parts.push(otherWays)
    if (view.noServer) {
      const setUp = fpButton(doc, { label: view.noServer.setUp, kind: 'text', onClick: () => openServerSetUp(doc) })
      setUp.classList.add('is-flush')
      parts.push(h(doc, 'details', 'fp-local-server', {}, [
        h(doc, 'summary', '', {}, [iconEl(doc, 'server', 16), view.noServer.server, iconEl(doc, 'chevron-right', 16)]),
        h(doc, 'p', 'fp-t-secondary', {}, [view.noServer.body]),
        setUp,
      ]))
    } else parts.push(simulation)

    let starting = false
    const start = (button: HTMLButtonElement, photos: boolean | null): void => {
      if (starting) return
      starting = true
      // The answer goes into the consent record against this server, through the scanner's own consent so the walk
      // reads it. Already yes: it stands as it is.
      if (photos !== null) recordFirstRunAnswer(photos)
      markOnboarded()
      setButtonBusy(doc, button, button.dataset['label'] ?? '')
      // Called in the tap, before anything awaits: iOS grants motion only inside a gesture.
      const started = options.startWalk()
      if (!started) {
        end('no-walk')
        return
      }
      void started.then((ok) => end(ok ? 'walk' : 'no-walk'), () => end('no-walk'))
    }
    startButtons.forEach((button, index) => {
      // With no server there is nothing to send photos to: a no, so the walk doesn't ask.
      const photos = view.ask ? index === 0 : view.noServer ? false : null
      button.addEventListener('click', () => start(button, photos))
    })
    otherWays.addEventListener('click', () => end('other-ways'))

    return openRoot({ heading, className: 'fp-first-room', body: parts })
  }

  doc.addEventListener?.(PHONE_PAIRED_EVENT, paired)
  if (options.welcome || appHasNoServer()) {
    showWelcome()
    // The app was reloaded while its code was on screen (the person approving it in the browser): A02 takes it up.
    if (isNativeShell() && pendingCode()) openSignIn()
  } else {
    const origin = apiBase() || doc.defaultView?.location.origin || ''
    void showFirstRoom({ origin, name: serverName(origin) })
  }

  return {
    get open() {
      return !ended
    },
    close() {
      end('other-ways')
    },
  }
}
