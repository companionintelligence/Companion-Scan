/**
 * Words before the camera, computed without a browser.
 *
 * `tests/mock-scanner-startup-budget.spec.ts` measures what a browser paints by reading `innerText`. That is the
 * ground truth and it stays, but it only runs where a browser and a Vite server do: GitHub CI never runs Playwright at
 * all (.github/workflows/server-ci.yml installs with `npm ci` and runs no browser), so the assertion was dark everywhere
 * except a local `npm run loop`. It went 20 words over in #223 and nothing said so.
 *
 * Everything the screens before the camera say is knowable statically, so this module computes the same numbers from
 * source:
 *
 *   - Home (wave 29, docs/factory/29-footprint-redesign/0004), the screen an installed app opens on and the camera is
 *     one tap from. Its words are src/ui/fp/home-copy.ts's (HOME_COPY, WAYS), read the way the first run's are read
 *     below; the few it draws from elsewhere (the brand and the Offline pill in the top bar, the extras the start screen
 *     kept until their pages) are mirrored with an anchor each, and a test holds every anchor to its source.
 *     index.html's `#start-screen` ships only Scan a room and the kept extras: its static text is parsed, so prose
 *     added there is counted rather than missed.
 *   - The first run (0003): Welcome and connect (A01) and Your first room (A04), from src/ui/fp/first-run.ts.
 *   - The boot-written `#ar-help` line, per device class (bootHelpWords()).
 *
 * That buys the thing a single browser sample cannot: the count for EVERY state Home can be drawn in on every device
 * class, not just the one the mock happens to render.
 *
 * The onboarding overlay is not on the way to the camera any more. A phone that has not finished onboarding reads the
 * first run; an installed app opens on Home. The overlay opens only from Home's Settings (until the Settings page,
 * 0005) and `?onboarding=1`, so its words are held to their own ceiling (ONBOARDING_WORDS_MAX) and its status rows'
 * cost is still pinned, but neither is added to Home's.
 *
 * ## The boot-written help line
 *
 * `#ar-help` is written at boot into Home's extras, and it is counted here rather than left out. Home's own words are
 * `total`, the boot line is `bootHelp`, and the ceiling is held to `withBootHelp`, their sum.
 *
 * `bootHelpWords()` takes the longest text probeVerdict() can write for a device class, and the longest line of
 * main.ts's `showArHelp()` for the classes that reach it. The insecure line is charged though the boot never writes
 * it: main.ts returns before the probe on an insecure page. `showArHelp()` is inline in main.ts and imports nothing
 * pure, so its lines are mirrored, and `showArHelpLinesMissingFrom()` holds each one to main.ts's source: an edit there
 * fails a test instead of drifting past this.
 *
 * The Playwright spec is what proves this model matches the DOM: it renders Home and asserts the browser's own count
 * equals `homeWords()` for the state it renders. The model and the page cannot drift apart silently.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { deviceFromProbe, resolveCapture, type DeviceCapture } from '../../src/capture/capture-intent.ts'
import { probeVerdict, type ProbeEnv } from '../../src/ar/preflight.ts'
import {
  SIGN_IN_FAILED,
  SIGNED_OUT,
  ftueRowText,
  ftueRows,
  type EngineStatus,
  type FtueSnapshot,
  type MemoryStatus,
  type ShellServer,
  type SignInStatus,
} from '../../src/ui/ftue-status.ts'
import { WELCOME_COPY, firstRoomView, type FirstRoomInput, type FirstRoomView } from '../../src/ui/fp/first-run.ts'
import { HOME_COPY, WAYS, cantRebuildLine, placeMeta } from '../../src/ui/fp/home-copy.ts'
import { SERVER_PROBLEM_COPY, serverProblemText } from '../../src/ui/fp/problem-copy.ts'
import type { ServerProblem } from '../../src/project/server-problem.ts'
import { FIRST_PLACE_NAME } from '../../src/ui/fp/home-screen.ts'
import { ROOM_ART_THINGS } from '../../src/ui/fp/room-art.ts'
import { SIMULATION_LINK_LABEL } from '../../src/ui/fp/simulation-link.ts'
import { PHONE_CODE_LABEL, SCAN_QR_LABEL } from '../../src/ui/pair-entry.ts'

// ── The budget ──────────────────────────────────────────────────────────────

/**
 * Every word a first-run visitor reads before the camera opens: the onboarding
 * bodies plus the whole start screen.
 *
 * Brought back DOWN to 110 on 2026-08-30, against a measured worst case of
 * 103 — the design change the 155 was explicitly holding a place for.
 *
 * The history, because the number has moved twice and only the last move was
 * a fix. 120 was set in #205/#208 against a screen that showed two method
 * cards and asked nothing (~98 with onboarding). #223 changed what the screen
 * is — it asks "What are you capturing?" and then showed every method that can
 * run here — which cost +8 for the question and +25 for a third card, and took
 * the worst screen to 151. #226 re-baselined to 155 rather than trim, and said
 * why in this comment: no word on this screen is free, because each card's
 * second sentence carries what the path does NOT give you ("size is not
 * measured", "nothing catalogued"), which capture_intent.test.ts pins in
 * place. Cutting 31 words to fit meant retracting claims.
 *
 * It also named the honest alternative and predicted its size: put the
 * un-recommended methods one tap behind a disclosure control, worth ~50 words.
 * That is now built (`#start-alt-toggle`, renderCaptureChoice()), and the
 * prediction was good — the worst screen went 153 -> 103 and the mock 140 ->
 * 92. So the ceiling comes back down with it, as that comment said it should.
 *
 * 110 sits just above the worst case, the same rule the occlusion budget next
 * door follows. The seven words of slack are the point: an alternative card is
 * ~25 words, so nothing can quietly drift back onto this screen open.
 *
 * Raised to 142 when the first-run status rows landed. They sit on the second
 * onboarding step, so they are read before the camera, and their worst case is
 * 32 words (ftueStatusWordsMax()). The worst screen went 103 -> 135, and the
 * same seven words of slack went on top. That is a deliberate spend for the
 * rows the first-run screen now shows (Companion Memory, the model, sign-in),
 * not drift.
 *
 * Copy went to bullets on 2026-11-10: the worst screen dropped 135 -> 130.
 * The ceiling stays 142, so the slack grows by five words.
 *
 * The boot-written `#ar-help` line is counted too, as `withBootHelp` (see
 * bootHelpWords()). With it the worst screen was 142, on the native-advertised
 * page whose caveat is twelve words, so that screen had no slack left. The no-AR
 * screens for a place or a person reached 142 too, with their 14-word no-AR line.
 * A longer caveat has to come out of the copy; it cannot be paid for with this
 * ceiling.
 *
 * Raised to 190 on 2026-11-29, by the owner's request to show every method on
 * the start screen with no "Other ways" drawer. The worst screen is 178 words,
 * 190 with the boot-help line, which is the ceiling: as before, nothing is left
 * over, so a new line of copy has to replace one.
 *
 * On 2026-12-12 a signed-in phone or desktop app's Sign-in row gained "Sign
 * out" beside "Delete account": App Review asks for the second, and the first
 * came with the apps' code sign-in. Those two words are paid for by the shell's
 * pinned counts, not by this ceiling: only a signed-in app reads them. Its
 * worst screen is 185 without the boot-help line. With it, 197: a shell was
 * already over this ceiling there, and that is still an open copy decision
 * (tests/unit/node/startup_word_budget.test.ts).
 *
 * Since wave 29's first run (src/ui/fp/first-run.ts), a phone that has not
 * finished onboarding no longer opens on the overlay and the start screen. It
 * reads Welcome and connect (A01) when it has no server, then Your first room
 * (A04), whose Start opens the camera. Both are held to this ceiling too
 * (firstRunWords()): A04 alone in every state and A01 with A04.
 *
 * On 2026-12-14 Home (wave 29, 0004) replaced the start screen: no subject
 * question, no method cards, no brand block, no help button. The camera is one
 * tap from it, so Home is held to this ceiling in every state it can be drawn
 * in, with the boot line, in a browser and in the apps (homeCases()). The
 * onboarding overlay left the way to the camera with it: it opens only from
 * Settings and `?onboarding=1`, so its words and its status rows are no longer
 * added to this count, and the apps' overrun that the status rows caused (197,
 * pinned in tests/unit/node/startup_word_budget.test.ts until then) is gone. The
 * ceiling stays 190. The first run came to 203 with the design's first words
 * (A01 with A04); the owner kept the ceiling and A04's can't-build and
 * can't-tell lines were cut, so it is 189 at worst.
 *
 * The server's cards (0016, the design's A33) took Home's worst from 101 to 116
 * with the boot line in a browser and from 131 to 143 in the apps.
 *
 * Raised to 197 on 2026-12-16 by the owner's decision. "Try a simulated room" (src/ui/fp/simulation-link.ts) is four
 * words on Welcome and connect, on Your first room and on Home. It came in on 2026-12-15 without being counted here, so
 * only the Playwright spec's parity saw it. Counted, the first run is 197 at worst and Home is 120 in a browser and 147
 * in the apps. Nothing is left over on the first run: a new line of copy there has to replace one.
 *
 * The shared-room row adds ten words. Keeping experimental person capture off removes seven.
 * Including boot help, the default Home then reached 123 words in browsers and 150 in the apps.
 * On 2026-12-30 the list of ways became four tiles and lost its sentences: 97 words in browsers and 124 in the apps.
 * The same day they went under More ways to scan, a press from the bar at the foot: 81 in browsers and 108 in the apps.
 * Quick capture and the shared-room row went there too: 69 in browsers and 96 in the apps.
 * Then the bar became the app icon and a gear, without their words: 66 in browsers and 93 in the apps.
 * The first-run copy and its ceiling do not change.
 * The phone apps' first run has its own ceiling, APP_FIRST_RUN_WORDS_MAX.
 */
export const WORDS_BEFORE_CAMERA_MAX = 197

/**
 * The first run's ceiling in the phone apps, five words over the browser's. Only the apps have "Scan sign-in QR" on
 * Welcome and connect, and "Enter code" on Your first room when the server asks for a sign-in. People need both to sign
 * in, so the owner allowed them on 2026-12-16. It covers those two buttons and nothing else: Home in the apps is held to
 * WORDS_BEFORE_CAMERA_MAX.
 */
export const APP_FIRST_RUN_WORDS_MAX = 202

/**
 * Onboarding bodies. Measured: 40. Same ceiling the Playwright spec holds. The overlay is Settings' stand-in now
 * (until the Settings page, 0005) and is not on the way to the camera, but it is still the screen `?onboarding=1` and
 * Settings open, so it keeps its own ceiling.
 */
export const ONBOARDING_WORDS_MAX = 60

// ── Counting ────────────────────────────────────────────────────────────────

/**
 * Words in rendered text, ignoring collapsed whitespace.
 *
 * Identical to the spec's browser-side counter, deliberately — including that
 * a bare em dash counts as a word. Two counters that "obviously" agree are how
 * the parity assertion would end up comparing nothing.
 */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

function indexHtml(): string {
  return readFileSync(`${REPO_ROOT}index.html`, 'utf8')
}

/**
 * Elements with no closing tag, so they never open a subtree. The SVG shapes
 * are in here for the same reason the HTML ones are: the start screen's icons
 * are inline `<path>`/`<circle>`/`<rect>`, and treating one as a container
 * would swallow the rest of the card.
 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
  'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'use', 'stop',
])

/** Subtrees that carry no words a person reads, whatever is inside them. */
const MUTE_TAGS = new Set(['svg', 'style', 'script'])

const ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  '&nbsp;': ' ', '&mdash;': '—', '&ndash;': '–', '&hellip;': '…',
}

function decode(text: string): string {
  return text.replace(/&[a-zA-Z#0-9]+;/g, (e) => ENTITIES[e] ?? e)
}

function attr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))
  return m ? (m[2] ?? m[3] ?? '') : null
}

/**
 * The text a browser would render inside `#<rootId>`, from source alone.
 *
 * Skips four things, and each omission is a claim the parity assertion in the
 * Playwright spec has to survive: subtrees carrying the `hidden` attribute
 * (Home's kept extras that ship hidden: `#ar-help`, the LiDAR row, the
 * privacy link), subtrees named in `skipIds`, subtrees whose
 * class is in `skipClasses`, and `<svg>`/`<style>`/`<script>`.
 *
 * Not counted: Scan a room's `.start-path-status` line (HOME_SKIPPED_CLASSES). It
 * is for a screen reader only (`.fp-sr-only`) while the button can't be pressed,
 * and CSS takes it away once it can. Its text is the label setStartButtonState()
 * was given (or "Not available on this device"), the "Preparing…" default from
 * index.html, or the "Still loading" line the inline script writes at 10 s.
 *
 * A tag-stack walk rather than a regex per element: `hidden` has to hide a
 * subtree, not a tag, and getting that wrong under-counts, which is the one
 * failure mode a budget must not have.
 */
export function staticVisibleText(html: string, rootId: string, skipIds: string[] = [], skipClasses: string[] = []): string {
  const token = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>])*?)(\/?)>/g
  const stack: string[] = []
  let rootDepth = -1
  let skipDepth = -1
  let cursor = 0
  let out = ''
  let found = false

  for (let m = token.exec(html); m; m = token.exec(html)) {
    if (rootDepth >= 0 && skipDepth < 0) out += ` ${decode(html.slice(cursor, m.index))} `
    cursor = token.lastIndex
    if (m[0].startsWith('<!--')) continue

    const [, closing, rawName, attrs, selfClosed] = m
    const name = (rawName ?? '').toLowerCase()

    if (closing) {
      // Pop to the matching open tag; unbalanced markup pops nothing rather
      // than unwinding the whole document.
      const at = stack.lastIndexOf(name)
      if (at < 0) continue
      stack.length = at
      if (skipDepth >= 0 && stack.length <= skipDepth) skipDepth = -1
      if (rootDepth >= 0 && stack.length <= rootDepth) break
      continue
    }

    if (VOID_TAGS.has(name) || selfClosed === '/') continue

    stack.push(name)
    const depth = stack.length - 1
    const id = attr(attrs ?? '', 'id')
    if (rootDepth < 0 && id === rootId) {
      rootDepth = depth
      found = true
      continue
    }
    if (rootDepth < 0 || skipDepth >= 0) continue
    // Anchored on whitespace, not a word boundary: `\bhidden\b` also matches
    // the tail of `aria-hidden="true"`, which every icon span on this screen
    // carries and which a browser still PAINTS — it hides from the
    // accessibility tree, not from innerText. That reading would have skipped
    // whole subtrees and under-counted, which is the one way a budget fails
    // silently.
    const hidden = /(?:^|\s)hidden(?=\s|=|$)/i.test(attrs ?? '')
    const classes = (attr(attrs ?? '', 'class') ?? '').split(/\s+/)
    const skippedClass = skipClasses.some((name) => classes.includes(name))
    if (hidden || skippedClass || MUTE_TAGS.has(name) || (id !== null && skipIds.includes(id))) skipDepth = depth
  }

  if (!found) throw new Error(`startup-budget: no #${rootId} in index.html — the scanner is reading the wrong markup`)
  return out
}

// ── The static copy ─────────────────────────────────────────────────────────

/** Classes whose subtree a browser does not paint for a reader, so the static scan skips them (staticVisibleText). */
export const HOME_SKIPPED_CLASSES = ['start-path-status']

export interface StaticCopy {
  /**
   * What index.html's `#start-screen` paints before Home is drawn into it: Scan a room's label, and nothing else while
   * the kept extras ship hidden. Every other word on Home is drawn from src/ui/fp/home-copy.ts.
   */
  chrome: number
  /** The onboarding overlay's step bodies, `.onboard-desc`, what the spec counts. Settings' stand-in until 0005. */
  onboarding: number
  /**
   * The first-run status rows on the overlay's second step, worst case over every answer the three endpoints can give.
   * Runtime-owned: computed from src/ui/ftue-status.ts, because the markup ships `#ftue-status` empty (readStaticCopy
   * checks that).
   */
  status: number
  /** For failure messages: the static chrome, as it reads. */
  chromeText: string
}

/**
 * Read the parts of the screens that are literals in index.html.
 *
 * Throws rather than returning zero when the markup it expects is gone — a
 * scraper that silently finds nothing turns a budget into a test that always
 * passes.
 */
export function readStaticCopy(html: string = indexHtml()): StaticCopy {
  const chromeText = staticVisibleText(html, 'start-screen', [], HOME_SKIPPED_CLASSES)
  const chrome = countWords(chromeText)
  if (chrome === 0) throw new Error('startup-budget: #start-screen scanned to no words at all')

  const steps = html.match(/class="onboard-step\b/g)?.length ?? 0
  const descs = [...html.matchAll(/<div class="onboard-desc">([\s\S]*?)<\/div>/g)]
    .map((m) => decode((m[1] ?? '').replace(/<[^>]*>/g, ' ')))
  if (descs.length === 0) throw new Error('startup-budget: no .onboard-desc found in index.html')
  if (descs.length !== steps) {
    throw new Error(`startup-budget: ${steps} onboarding steps but ${descs.length} bodies — the scanner is missing copy`)
  }

  // The status rows are drawn at runtime, so the markup must ship the list empty,
  // on the second step, with nothing else in it. Static copy added there would be
  // counted by the browser spec and missed here.
  const list = html.match(/<ul id="ftue-status"[^>]*>([\s\S]*?)<\/ul>/)
  if (!list) throw new Error('startup-budget: no #ftue-status in index.html — the status rows are not on the first-run screen')
  if ((list[1] ?? '').trim() !== '') {
    throw new Error('startup-budget: #ftue-status ships static text — the rows are runtime-owned, so their copy belongs in src/ui/ftue-status.ts')
  }
  const at = html.indexOf('id="ftue-status"')
  if (!(html.indexOf('data-step="1"') < at && at < html.indexOf('id="onboard-next-btn"'))) {
    throw new Error('startup-budget: #ftue-status is not on the second onboarding step')
  }

  return {
    chrome,
    onboarding: descs.reduce((a, d) => a + countWords(d), 0),
    status: ftueStatusWordsMax(),
    chromeText,
  }
}

/**
 * The status rows' worst case: the most words any combination of the three
 * endpoints' answers can put on the second onboarding step. Each endpoint's
 * possible answers are enumerated and the rows are the module's own, so this
 * number moves with the copy in src/ui/ftue-status.ts and nothing else.
 *
 * `shell` counts a native shell's screen instead, which adds its Server row
 * (no server set, set but silent, or set and answering). The host in that row
 * is one word, whatever it is. The browser's screen, and so every literal pinned
 * against it, is the default.
 */
export function ftueStatusWordsMax(shell = false): number {
  const memory: Array<MemoryStatus | typeof SIGNED_OUT | null> = [
    null,
    // Companion Memory's 401: the signed-out copy, which is shown while sign-in is on.
    SIGNED_OUT,
    { enabled: false },
    { enabled: true, reachable: false },
    { enabled: true, reachable: true },
    { enabled: true },
  ]
  const engine: Array<EngineStatus | null> = [
    null,
    ...(['loading', 'ready', 'failed'] as const).map((engineLoadState) => ({ model: 'Ollama/qwen3-vl:4b', engineLoadState })),
  ]
  const signIn: Array<SignInStatus | null> = [
    null,
    { enabled: false },
    { enabled: true },
    { enabled: true, signedIn: true },
    { enabled: true, problem: SIGN_IN_FAILED },
  ]
  const servers: Array<ShellServer | undefined> = shell
    ? [
        { origin: null }, { origin: 'https://scan.example.ts.net:8443' },
        { origin: null, phone: true }, { origin: 'https://scan.example.ts.net:8443', phone: true },
      ]
    : [undefined]
  // A login in front of the server, as a Companion Hub's, asks first.
  const logins: Array<Pick<FtueSnapshot, 'behind'>> = [{}, { behind: 'scan.example.ts.net:8443' }]
  let worst = 0
  for (const server of servers) for (const m of memory) for (const e of engine) for (const s of signIn) for (const login of logins) {
    const snap: FtueSnapshot = { memory: m, engine: e, signIn: s, ...login }
    worst = Math.max(worst, ftueRows(snap, server).reduce((a, row) => a + countWords(ftueRowText(row)), 0))
  }
  return worst
}

// ── Home (wave 29, docs/factory/29-footprint-redesign/0004) ─────────────────────────────────────────────────────

/**
 * Words Home draws from outside src/ui/fp/home-copy.ts, mirrored with an anchor each: a literal that must still be in
 * the file named, which homeMirrorsMissing() checks. A count in a label is one whitespace-free token whatever it is.
 */
export const HOME_MIRRORS = {
  /** The top bar's Offline pill, when the server didn't answer. */
  offline: { words: 'Offline', file: 'src/ui/fp/topbar.ts', anchor: "label: 'Offline'" },
  /** The 3D models walks kept on the phone with no Scan server (iOS), shown once there is one. */
  kept: { words: '3D models on this phone (1)', file: 'src/ui/kept-models.ts', anchor: '`3D models on this phone (${models.length})`' },
  /** The scans this phone keeps until the server has them, shown while one waits. */
  outbox: { words: 'Scans on this phone (1)', file: 'src/ui/scan-outbox-ui.ts', anchor: '`Scans on this phone (${waiting})`' },
  /** The LiDAR switch's state word, On in the markup and Off once turned off (src/main.ts). */
  lidarOn: { words: 'On', file: 'src/main.ts', anchor: "state.textContent = on ? 'On' : 'Off'" },
} as const

/** The mirrors whose anchor is no longer in their file. Empty while every mirror is current. */
export function homeMirrorsMissing(): string[] {
  return Object.entries(HOME_MIRRORS)
    .filter(([, mirror]) => !readFileSync(REPO_ROOT + mirror.file, 'utf8').includes(mirror.anchor))
    .map(([name, mirror]) => `${name} (${mirror.file})`)
}

/** The words of Home's kept extras that ship in index.html, read from the markup. */
export interface HomeExtrasCopy {
  lidarLabel: string
  lidarNote: string
  privacy: string
}

export function homeExtrasCopy(html: string = indexHtml()): HomeExtrasCopy {
  const pick = (pattern: RegExp, what: string): string => {
    const found = html.match(pattern)?.[1]?.trim()
    if (!found) throw new Error(`startup-budget: no ${what} in index.html — the scanner is reading the wrong markup`)
    return decode(found)
  }
  return {
    lidarLabel: pick(/class="start-lidar-label">([^<]*)</, 'LiDAR switch label'),
    lidarNote: pick(/id="lidar-layer-note"[^>]*>([^<]*)</, 'LiDAR note'),
    privacy: pick(/<a id="start-privacy-link"[^>]*>([^<]*)</, 'privacy link'),
  }
}

/** Home's cards about a server that is set (no server is `noServer`). */
export type ServerCard = Exclude<ServerProblem['kind'], 'no-server'>

/** Each card as it is counted: what it says, then its buttons. Details is closed, so the address it holds is not read. */
const SERVER_CARDS: Record<ServerCard, { problem: Exclude<ServerProblem, { kind: 'no-server' }>, buttons: string[] }> = {
  'site-without-server': { problem: { kind: 'site-without-server' }, buttons: [SERVER_PROBLEM_COPY.setUpServer] },
  'sign-in': { problem: { kind: 'sign-in' }, buttons: [SERVER_PROBLEM_COPY.signIn] },
  'wrong-server': { problem: { kind: 'wrong-server' }, buttons: [SERVER_PROBLEM_COPY.openSettings] },
  'not-answering': { problem: { kind: 'not-answering', status: null, lastAnswerAt: null }, buttons: [SERVER_PROBLEM_COPY.tryAgain, SERVER_PROBLEM_COPY.details] },
  offline: { problem: { kind: 'offline' }, buttons: [] },
  waiting: { problem: { kind: 'waiting', scans: 2 }, buttons: [SERVER_PROBLEM_COPY.sendNow] },
}

/** One state Home can be drawn in, before the camera. A place with rooms has been scanned before: it is not counted. */
export interface HomeState {
  /** A phone app with no Scan server: the No server yet banner. */
  noServer: boolean
  /** The server's other cards (A33, src/project/server-problem.ts), one at a time; null with none. */
  problem: ServerCard | null
  /** This phone scans as you walk (liveOn()). Without, A06b1: Space and Object set apart, Tripod control first. */
  live: boolean
  /** The server's answer on building rooms from Tripod, Video and Photos: 'no' adds a line under Photos. */
  rebuilds: 'yes' | 'no' | 'unknown'
  /** The top bar's Offline pill: the phone is offline, or the place list went unanswered and the server is being asked why. */
  offline: boolean
  /** The place has been read and holds no rooms: No rooms yet and the empty plan. Before it is read, neither shows. */
  read: boolean
  /** Photo-real on this iPhone (src/ar/splat-solve.ts): the iOS app on an iPhone that can solve splats. */
  iphone: boolean
  /** The LiDAR switch (src/ar/lidar-layer.ts): hidden, or shown off or on, its note only when on. */
  lidar: 'hidden' | 'off' | 'on'
  /** The privacy link, in the phone apps (mountStartPrivacyLink, src/ui/legal-notices.ts). */
  privacy: boolean
  /** 3D models on this phone (N): the iOS app with no Scan server, once a walk kept one. */
  kept: boolean
  /** Scans on this phone (N): a page with a Scan server, while a scan waits to be sent. */
  outbox: boolean
}

/**
 * Whether a phone scans as you walk: main.ts's liveHere(), whose body a test holds to this one. A live plan for a room
 * on the device is what Scan a room runs.
 */
export function liveOn(device: DeviceCapture): boolean {
  const rec = resolveCapture('room', device)
  return [rec.best, ...rec.alternatives].some((plan) => plan.control === 'start-ar-btn')
}

/** The server a counted line names: one word, whatever it is. */
const HOME_SERVER_NAME = 'beta-red'

/**
 * Everything Home says in one state, in reading order: the top bar, the banner, the place and its line, the empty plan,
 * the simulated room's link, the kept extras and the bar. More ways to scan is a press away, so its words aren't here.
 */
export function homeText(state: HomeState, extras: HomeExtrasCopy = homeExtrasCopy()): string[] {
  const shown = WAYS.filter((way) => way.id !== 'iphone' || state.iphone)
  const on = shown.filter((way) => state.live || !way.live)
  return [
    ...(state.offline ? [HOME_MIRRORS.offline.words] : []),
    ...(state.noServer ? [HOME_COPY.noServer, HOME_COPY.connect] : []),
    ...(state.problem ? [serverProblemText(SERVER_CARDS[state.problem].problem, HOME_SERVER_NAME), ...SERVER_CARDS[state.problem].buttons] : []),
    FIRST_PLACE_NAME,
    ...(state.read ? [placeMeta(0, 0)] : []),
    ...(state.read ? [HOME_COPY.emptyPlan] : []),
    ...(state.read ? [SIMULATION_LINK_LABEL] : []),
    ...(state.lidar === 'hidden' ? [] : [
      extras.lidarLabel,
      state.lidar === 'on' ? HOME_MIRRORS.lidarOn.words : 'Off',
      ...(state.lidar === 'on' ? [extras.lidarNote] : []),
    ]),
    ...(state.kept ? [HOME_MIRRORS.kept.words] : []),
    ...(state.outbox ? [HOME_MIRRORS.outbox.words] : []),
    ...(state.privacy ? [extras.privacy] : []),
    // The rows outside More ways to scan, which is closed until it is pressed.
    ...on.filter((way) => way.id === 'person' || way.id === 'iphone').flatMap((way) => [way.title, way.line]),
    // The bar: Scan a room, or Tripod control and why.
    ...(state.live ? [HOME_COPY.scanRoom] : [WAYS.find((way) => way.id === 'tripod')!.title, HOME_COPY.noLiveScanning]),
    ...(state.rebuilds === 'no' && !state.live ? [cantRebuildLine(HOME_SERVER_NAME)] : []),
  ]
}

export interface HomeWords {
  /** Home's own words in this state. The boot-written #ar-help line is not in here; it is `bootHelp`. */
  total: number
  /** The boot-written `#ar-help` line for the device class, worst case (bootHelpWords()). */
  bootHelp: number
  /** `total` plus `bootHelp`: the number WORDS_BEFORE_CAMERA_MAX is held to. */
  withBootHelp: number
}

export function homeWords(state: HomeState, device: DeviceCapture, extras: HomeExtrasCopy = homeExtrasCopy()): HomeWords {
  const total = homeText(state, extras).reduce((a, t) => a + countWords(t), 0)
  const bootHelp = bootHelpWords(device)
  return { total, bootHelp, withBootHelp: total + bootHelp }
}

/**
 * The device shapes Home is drawn for, named: the states a phone is in, including native AR proven, which the boot
 * probe never produces and a phone app's plugin does. Swept with every class the probe can produce (homeCases()).
 */
export const DEVICE_SHAPES: ReadonlyArray<{ name: string, device: DeviceCapture }> = [
  { name: 'native proven', device: { secureContext: true, nativeAr: 'yes', browserAr: 'no' } },
  { name: 'native advertised, unproven', device: { secureContext: true, nativeAr: 'unknown', browserAr: 'no' } },
  { name: 'in-browser engine loaded (the mock)', device: { secureContext: true, nativeAr: 'no', browserAr: 'yes' } },
  { name: 'native advertised + in-browser loaded', device: { secureContext: true, nativeAr: 'unknown', browserAr: 'yes' } },
  { name: 'no live capture at all', device: { secureContext: true, nativeAr: 'no', browserAr: 'no' } },
  { name: 'insecure page', device: { secureContext: false, nativeAr: 'unknown', browserAr: 'yes' } },
]

/** Every combination of the listed choices, as one object each. */
function combos<T extends Record<string, readonly unknown[]>>(choices: T): Array<{ [K in keyof T]: T[K][number] }> {
  let out: Array<Record<string, unknown>> = [{}]
  for (const [key, values] of Object.entries(choices)) out = out.flatMap((partial) => values.map((value) => ({ ...partial, [key]: value })))
  return out as Array<{ [K in keyof T]: T[K][number] }>
}

/**
 * The states Home can be in on one device. A browser always has its page's server, so it shows no banner, can't have the
 * wrong one and keeps no models and the apps' extras are theirs. With no server the server can't be asked (rebuilds
 * unknown, never offline) and nothing waits to be sent to it. Where a card says what is wrong, the Offline pill is the
 * phone's own.
 */
export function homeStates(device: DeviceCapture, shell: boolean): HomeState[] {
  const live = liveOn(device)
  const cards = [null, 'sign-in', ...(shell ? ['wrong-server'] as const : []), 'not-answering', 'offline', 'waiting'] as const
  const withServer = combos({
    noServer: [false], problem: cards, rebuilds: ['yes', 'no', 'unknown'], offline: [false, true], outbox: [false, true], kept: [false],
  } as const).filter((state) => (state.problem === null || state.offline === (state.problem === 'offline')) && (state.problem !== 'waiting' || state.outbox))
  const noServer = combos({ noServer: [true], problem: [null], rebuilds: ['unknown'], offline: [false], outbox: [false], kept: [false, true] } as const)
  const extras = shell
    ? combos({ iphone: [false, true], lidar: ['hidden', 'off', 'on'], privacy: [true] } as const)
    : [{ iphone: false, lidar: 'hidden' as const, privacy: false }]
  const out: HomeState[] = []
  for (const server of shell ? [...withServer, ...noServer] : withServer) {
    for (const extra of extras) for (const read of [false, true]) out.push({ ...server, ...extra, live, read })
  }
  return out
}

export interface HomeCase { deviceName: string, device: DeviceCapture, shell: boolean, state: HomeState, words: HomeWords }

/** Every Home screen on every device class, in a browser and in the apps. Worst first, by `withBootHelp`. */
export function homeCases(extras: HomeExtrasCopy = homeExtrasCopy()): HomeCase[] {
  const devices = new Map<string, { name: string, device: DeviceCapture }>()
  for (const shape of DEVICE_SHAPES) devices.set(deviceKey(shape.device), shape)
  for (const device of probeDevices()) if (!devices.has(deviceKey(device))) devices.set(deviceKey(device), { name: describeDevice(device), device })
  const out: HomeCase[] = []
  for (const { name, device } of devices.values()) {
    for (const shell of [false, true]) {
      for (const state of homeStates(device, shell)) out.push({ deviceName: name, device, shell, state, words: homeWords(state, device, extras) })
    }
  }
  return out.sort((a, b) => b.words.withBootHelp - a.words.withBootHelp)
}

/**
 * What the mock renders: `?mock=xr8` loads the in-browser engine and nothing else, so Home has Scan a room; the
 * Playwright spec answers the place list with none and the capability report with a server that builds 3D, so it
 * reads No rooms yet with the empty plan and no Offline pill. The state the spec measures, and the anchor the two
 * counts are compared at.
 */
export const HOME_MOCK: { device: DeviceCapture, state: HomeState } = {
  device: { secureContext: true, nativeAr: 'no', browserAr: 'yes' },
  state: {
    noServer: false, problem: null, live: true, rebuilds: 'yes', offline: false, read: true,
    iphone: false, lidar: 'hidden', privacy: false, kept: false, outbox: false,
  },
}

// ── The boot-written help line ──────────────────────────────────────────────

/**
 * Every probe state the boot can hand to probeVerdict(): the four flags, all
 * sixteen combinations. Enumerated rather than listed, so a flag or a branch
 * added to the probe is swept without anyone adding a row here.
 */
export function allProbeEnvs(): ProbeEnv[] {
  const out: ProbeEnv[] = []
  for (const secureContext of [true, false]) {
    for (const xr8Loaded of [true, false]) {
      for (const webxrApi of [true, false]) {
        for (const immersiveArAdvertised of [true, false]) {
          out.push({ secureContext, xr8Loaded, webxrApi, immersiveArAdvertised })
        }
      }
    }
  }
  return out
}

function deviceKey(device: DeviceCapture): string {
  return String(device.secureContext) + '/' + device.nativeAr + '/' + device.browserAr
}

/** A readable name for a device class, for failure messages. */
function describeDevice(device: DeviceCapture): string {
  const page = device.secureContext ? 'secure page' : 'insecure page'
  const native = device.nativeAr === 'unknown'
    ? 'native advertised'
    : device.nativeAr === 'yes' ? 'native proven' : 'no native AR'
  const browser = device.browserAr === 'yes' ? 'in-browser engine loaded' : 'no in-browser engine'
  return page + ', ' + native + ', ' + browser
}

/** The device classes the probe can produce, each once. */
export function probeDevices(): DeviceCapture[] {
  const seen = new Map<string, DeviceCapture>()
  for (const env of allProbeEnvs()) {
    const device = deviceFromProbe(env)
    seen.set(deviceKey(device), device)
  }
  return [...seen.values()]
}

/**
 * The lines main.ts's showArHelp() can put in #ar-help on the no-runtime path.
 *
 * Mirrored, not imported: showArHelp() is inline in main.ts and imports nothing
 * pure. Each entry carries an anchor, a literal that must still appear in main.ts,
 * and showArHelpLinesMissingFrom() checks them. The desktop line's origin is a
 * placeholder: it is one whitespace-free token whatever the real origin is, so
 * the count does not depend on it.
 */
export const SHOW_AR_HELP_LINES: ReadonlyArray<{ line: string, anchor: string }> = [
  // Written when the reason has no next step of its own: one line per platform.
  { line: 'To capture live in Safari, use the main scanner, or install HelloXR.', anchor: 'To capture live in Safari, use the main scanner, or install HelloXR.' },
  { line: 'Live capture needs Chrome with Play Services for AR.', anchor: 'Live capture needs Chrome with Play Services for AR.' },
  { line: 'On your phone, open the HTTPS address of your Scan server.', anchor: 'On your phone, open the HTTPS address of your Scan server.' },
  { line: 'To capture live, open this on a phone: https://scanner.invalid', anchor: 'To capture live, open this on a phone:' },
  { line: 'The desktop app cannot capture. Scan on a phone.', anchor: 'The desktop app cannot capture. Scan on a phone.' },
  // The reasons that carry a next step: the step replaces the platform line.
  { line: 'Reload the page to try again', anchor: 'Reload the page to try again' },
  { line: 'Reload the page. If it keeps failing, the server may be down', anchor: 'Reload the page. If it keeps failing, the server may be down' },
]

function mainSource(): string {
  return readFileSync(REPO_ROOT + 'src/main.ts', 'utf8')
}

/** The lines whose anchor main.ts no longer carries. Empty while the mirror is current. */
export function showArHelpLinesMissingFrom(source: string = mainSource()): string[] {
  return SHOW_AR_HELP_LINES.filter((entry) => !source.includes(entry.anchor)).map((entry) => entry.line)
}

/** The most words showArHelp() can write into #ar-help. */
export function showArHelpWordsMax(): number {
  return Math.max(...SHOW_AR_HELP_LINES.map((entry) => countWords(entry.line)))
}

/**
 * The most words the boot can write into #ar-help for this device class.
 *
 * Two writers reach #ar-help at boot. They never both run in one boot, so the
 * answer is the longer of their texts, not a sum:
 *
 *   - applyPreflightToStartScreen() writes probeVerdict()'s detail when the
 *     verdict's caveat is set. Every probe state that maps onto this class is
 *     counted, not only the ones main.ts reaches today: createWebXRProvider() and
 *     isImmersiveARSupported() each ask the browser, and when their answers
 *     disagree the boot reaches the no-AR details, so the budget does not depend
 *     on which states happen to be reachable. The insecure page is the one class
 *     charged for a line the boot never writes: main.ts returns before the probe.
 *   - showArHelp() writes its line on the no-runtime path. That path needs the
 *     in-browser engine to have failed (browserAr 'no') on a secure page, because
 *     the insecure branch returns before it. It is counted for every such class,
 *     native-advertised ones included.
 *
 * A computer's browser also gets showArHelp()'s desktop line once its engine is
 * chosen (showPhoneAdvice() in main.ts). No phone or headset reaches it, so no
 * class here counts it.
 */
export function bootHelpWords(device: DeviceCapture): number {
  let worst = 0
  for (const env of allProbeEnvs()) {
    if (deviceKey(deviceFromProbe(env)) !== deviceKey(device)) continue
    const verdict = probeVerdict(env)
    if (verdict.caveat) worst = Math.max(worst, countWords(verdict.detail))
  }
  if (device.secureContext && device.browserAr === 'no') {
    worst = Math.max(worst, showArHelpWordsMax())
  }
  return worst
}

// ── The first run (wave 29, docs/factory/29-footprint-redesign/0003) ─────────────────────────────────────────────

/** The server the first run's counts name. A name and a host are one word each, whatever they are. */
export const FIRST_RUN_SERVER = { name: 'beta-red', host: 'beta-red.capybara-ulmer.ts.net:18443' } as const

/** Everything Your first room says in one state, in reading order. */
export function firstRoomText(view: FirstRoomView): string[] {
  // Include the optional server disclosure even though it starts closed.
  if (view.noServer) return [
    view.status, view.title, SIMULATION_LINK_LABEL, view.noServer.simulation, view.getHeading, view.get,
    ...view.tips, ...view.starts, ...(view.primer ? [view.primer] : []), view.otherWays,
    view.noServer.server, view.noServer.body, view.noServer.setUp,
  ]
  return [
    view.status, view.title, ...view.tips, view.getHeading, view.get,
    ...(view.ask ? [view.ask.title, view.ask.body, view.ask.server, view.ask.where] : []),
    ...(view.given ? [view.given] : []),
    ...view.starts,
    ...(view.primer ? [view.primer] : []),
    view.otherWays, SIMULATION_LINK_LABEL,
  ]
}

/** Everything Welcome and connect says, the drawing's names with it. */
export function welcomeText(): string[] {
  return [
    WELCOME_COPY.title, WELCOME_COPY.body,
    ...ROOM_ART_THINGS.map((thing) => thing.name),
    WELCOME_COPY.heading, WELCOME_COPY.signIn, WELCOME_COPY.signInNote, WELCOME_COPY.typeAddress, WELCOME_COPY.noServer,
    SIMULATION_LINK_LABEL,
  ]
}

export interface FirstRunWords {
  /** Welcome and connect (A01). */
  welcome: number
  /** Your first room (A04) in every state it can be drawn in, the most words first. */
  firstRoom: Array<{ state: FirstRoomInput, words: number }>
  /**
   * Both pages at their worst in a phone app, with the pairing buttons only the apps draw (src/ui/pair-entry.ts): Scan
   * sign-in QR on Welcome and connect, and Enter code on Your first room when the server asks for a sign-in.
   */
  appWorst: number
}

/**
 * The first run's pages before the camera. The sign-in page and the sheets on the way are steps, each read for its
 * one action, as the design counts them; A04 is the screen the camera opens from. A04's states are every capability
 * answer, with and without the photos question already answered and on a site without a server, on iOS and elsewhere, with
 * the camera primer shown.
 */
export function firstRunWords(): FirstRunWords {
  const firstRoom: FirstRunWords['firstRoom'] = []
  const count = (over: Pick<FirstRoomInput, 'builds' | 'consentGiven' | 'ios' | 'noServer'>): void => {
    const state: FirstRoomInput = { ...FIRST_RUN_SERVER, cameraAllowed: false, ...over }
    firstRoom.push({ state, words: firstRoomText(firstRoomView(state)).reduce((a, t) => a + countWords(t), 0) })
  }
  for (const ios of [false, true]) {
    for (const builds of ['yes', 'no', 'unknown'] as const) {
      for (const consentGiven of [false, true]) count({ builds, consentGiven, ios })
    }
    count({ builds: 'unknown', consentGiven: false, ios, noServer: true })
  }
  firstRoom.sort((a, b) => b.words - a.words)
  const welcome = welcomeText().reduce((a, t) => a + countWords(t), 0)
  const appWorst = welcome + countWords(SCAN_QR_LABEL) + firstRoom[0]!.words + countWords(PHONE_CODE_LABEL)
  return { welcome, firstRoom, appWorst }
}
