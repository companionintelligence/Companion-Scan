/**
 * The startup word budget, held where it will actually be read.
 *
 * `tests/mock-scanner-startup-budget.spec.ts` has asserted since #205 that a
 * first-run visitor reads at most 120 words before the camera opens. On
 * 2026-08-30 the real number was 140, and had been since #223 — the screen
 * grew a subject question and a third capture card, and nothing said so,
 * because GitHub CI runs no Playwright at all (.github/workflows/server-ci.yml)
 * and the only gate that does run that spec is a local `npm run loop`.
 *
 * So the budget moved here, where `npm run verify` — and therefore the
 * pre-push hook — runs it with no browser, no Vite server and no seeded
 * corpus. The spec keeps its DOM measurement, and checks it against this
 * model rather than against a literal, so the two cannot drift apart.
 *
 * Since wave 29's Home (docs/factory/29-footprint-redesign/0004) the screen the
 * camera is one tap from is Home. Its words come from src/ui/fp/home-copy.ts,
 * the same module Home draws from, and the few it draws from elsewhere are
 * mirrored with an anchor each. See tests/support/startup-budget.ts.
 *
 * Run: npm run test:startup:budget
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HOME_COPY, WAYS } from '../../../src/ui/fp/home-copy.ts'
import {
  APP_FIRST_RUN_WORDS_MAX,
  HOME_MOCK,
  ONBOARDING_WORDS_MAX,
  WORDS_BEFORE_CAMERA_MAX,
  countWords,
  firstRunWords,
  ftueStatusWordsMax,
  homeCases,
  homeMirrorsMissing,
  homeText,
  homeWords,
  liveOn,
  readStaticCopy,
  staticVisibleText,
  type HomeCase,
  type HomeState,
} from '../../support/startup-budget.ts'

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (path: string): string => readFileSync(REPO_ROOT + path, 'utf8')

const where = (c: HomeCase): string =>
  `${c.shell ? 'app' : 'browser'} / ${c.deviceName} / ${JSON.stringify(c.state)}`

test('every Home screen stays under the word budget, with the boot line counted', () => {
  // The point of computing rather than sampling. A browser run measures one
  // state; this is every state Home can be drawn in on every device class, in a
  // browser and in the apps: the server's cards and answers, the Offline pill,
  // the place read or not, A06b1's set-apart ways, and the apps' kept extras.
  const cases = homeCases()
  for (const c of cases) {
    assert.ok(
      c.words.withBootHelp <= WORDS_BEFORE_CAMERA_MAX,
      `${where(c)}: ${c.words.withBootHelp} words before the camera, budget ${WORDS_BEFORE_CAMERA_MAX}`
      + ` (Home ${c.words.total} + boot line ${c.words.bootHelp})`,
    )
  }
  // Pinned, not just bounded: this repo's comments cite measured numbers. If the
  // copy changed on purpose, re-measure and update these literals, and say in
  // WORDS_BEFORE_CAMERA_MAX why the ceiling is still right.
  const browser = cases.find((c) => !c.shell)!
  assert.equal(browser.words.total, 83, `the worst browser Home is now ${where(browser)} at ${browser.words.total} words, not 83`)
  assert.equal(browser.words.withBootHelp, 97, 'with the fourteen-word boot line')
  const app = cases.find((c) => c.shell)!
  assert.equal(app.words.total, 110, `the worst app Home is now ${where(app)} at ${app.words.total} words, not 110`)
  assert.equal(app.words.withBootHelp, 124, 'with the fourteen-word boot line')
  // The worst app screen is the iOS app whose address leads to something else: the Wrong server card, a scan waiting to
  // be sent, Photo-real on this iPhone, the LiDAR switch on and the privacy link,
  // on a phone that can't scan as you walk.
  assert.deepEqual(
    [app.state.problem, app.state.outbox, app.state.iphone, app.state.lidar, app.state.privacy, app.state.live],
    ['wrong-server', true, true, 'on', true, false],
  )
})

test('no server yet: the banner and its Connect are thirteen words, and nothing that needs a server shows', () => {
  const base: HomeState = { ...HOME_MOCK.state }
  const banner = homeWords({ ...base, noServer: true, rebuilds: 'unknown' }, HOME_MOCK.device).total
  assert.equal(banner - homeWords(base, HOME_MOCK.device).total, 13)
  assert.equal(countWords(HOME_COPY.noServer) + countWords(HOME_COPY.connect), 13)
  for (const c of homeCases().filter((c) => c.state.noServer)) {
    assert.equal(c.shell, true, 'a browser always has its page\'s server')
    assert.equal(c.state.rebuilds, 'unknown', 'no server to ask')
    assert.equal(c.state.offline, false, 'no server to be offline from')
    assert.equal(c.state.outbox, false, 'no server to send to')
    assert.equal(c.state.problem, null, 'one card at a time')
  }
  for (const c of homeCases().filter((c) => c.state.kept)) assert.equal(c.state.noServer, true, 'models are kept only with no server')
})

test('A33: a server that has something wrong puts one card at the top of Home and only an app can have the wrong server', () => {
  const base = homeWords(HOME_MOCK.state, HOME_MOCK.device).total
  const added = (problem: NonNullable<HomeState['problem']>) => homeWords({ ...HOME_MOCK.state, problem }, HOME_MOCK.device).total - base
  assert.deepEqual(
    [added('sign-in'), added('wrong-server'), added('not-answering'), added('offline'), added('waiting')],
    [9, 19, 16, 13, 13],
  )
  for (const c of homeCases()) {
    if (c.state.problem === 'wrong-server') assert.equal(c.shell, true, 'a browser\'s server is the page\'s own')
    if (c.state.problem !== null && c.state.problem !== 'offline') assert.equal(c.state.offline, false, 'the top bar\'s Offline is the phone\'s own')
  }
})

test('A06b1: a phone that can\'t scan as you walk sets Space and Object apart under one reason', () => {
  const live = homeText(HOME_MOCK.state)
  const off = homeText({ ...HOME_MOCK.state, live: false })
  const apart = WAYS.filter((way) => way.live)
  assert.deepEqual(apart.map((way) => way.id), ['whole-home', 'object'])
  for (const way of apart) {
    assert.ok(off.includes(way.title), `${way.title} is still on the screen, set apart`)
    if (!way.line) continue
    assert.ok(!off.includes(way.line), `${way.title}'s second line is not shown in the set-apart group`)
    assert.ok(live.includes(way.line))
  }
  assert.ok(off.includes(HOME_COPY.noLiveScanning))
  assert.ok(off.includes(HOME_COPY.space) && !off.includes(HOME_COPY.scanRoom), 'Space keeps its name and loses its press')
  assert.ok(live.includes(HOME_COPY.scanRoom))
  // Object's second line and Scan a room go, and the reason comes: 6 words out, 7 in.
  const words = (texts: string[]) => texts.reduce((a, t) => a + countWords(t), 0)
  assert.equal(words(live) - words(off), -1)
  // The model leaves the set-apart rows' second lines out because the stylesheet does.
  assert.match(read('public/styles/app.css'), /\.page-scan \.fp-ways-off \.fp-way-line \{ display: none; \}/)
})

test('a server that can\'t build rooms from Tripod, Video and Photos says so under the tiles, in seven words', () => {
  const yes = homeWords(HOME_MOCK.state, HOME_MOCK.device).total
  const no = homeWords({ ...HOME_MOCK.state, rebuilds: 'no' }, HOME_MOCK.device).total
  assert.equal(no - yes, 7)
})

test('Scan a room is there where a live plan is, as main.ts decides it', () => {
  // liveOn() is main.ts's liveHere(), held to its body here, so the model's A06 and A06b1 are the page's.
  assert.match(
    read('src/main.ts'),
    /function liveHere\(\): boolean \{\n {2}const rec = resolveCapture\('room', captureDevice\)\n {2}return \[rec\.best, \.\.\.rec\.alternatives\]\.some\(\(plan\) => plan\.control === 'start-ar-btn'\)\n\}/,
  )
  assert.equal(liveOn(HOME_MOCK.device), true, 'the in-browser engine walks')
  assert.equal(liveOn({ secureContext: true, nativeAr: 'no', browserAr: 'no' }), false, 'no live capture at all')
})

test('the words Home draws from outside its copy module are still in their files', () => {
  assert.deepEqual(homeMirrorsMissing(), [], 'update HOME_MIRRORS in tests/support/startup-budget.ts')
})

test('the onboarding overlay is Settings\' Help and tips, not on the way to the camera. It keeps its own ceiling', () => {
  // Since Settings (0005) the overlay opens only from Settings > Help and tips and ?onboarding=1. A phone that has not
  // finished onboarding reads the first run (counted below); an installed app opens on Home. So its words are held to
  // their own ceiling and not added to Home's.
  const main = read('src/main.ts')
  const opened = [...main.matchAll(/runOnboarding\(\)\.then/g)].length
  assert.equal(opened, 2, 'runOnboarding() is called from ?onboarding=1 and from Help and tips, nowhere else')
  assert.match(main, /else if \(onboarding === 'overlay'\) void runOnboarding\(\)/)
  assert.match(main, /help: \(\) => \{ void runOnboarding\(\)/)
  assert.ok(
    readStaticCopy().onboarding <= ONBOARDING_WORDS_MAX,
    `onboarding bodies are ${readStaticCopy().onboarding} words, budget ${ONBOARDING_WORDS_MAX}`,
  )
})

test('the overlay\'s status rows cost what their copy says', () => {
  // Pinned so a copy change in src/ui/ftue-status.ts comes back here on purpose. A phone app's rows add its Server
  // row (three words) and Legal notices (two), and a signed-in app's Sign-in row has Delete account beside Sign out.
  assert.equal(ftueStatusWordsMax(), 32, `the status rows now cost ${ftueStatusWordsMax()} words at worst, not 32`)
  assert.equal(ftueStatusWordsMax(true), 39, `a shell's status rows now cost ${ftueStatusWordsMax(true)} words at worst, not 39`)
  assert.equal(readStaticCopy().status, ftueStatusWordsMax(), 'the static copy and the overlay agree on the rows')
})

test('the first run stays under the ceiling on Your first room, the screen the camera opens from', () => {
  // Wave 29 (docs/factory/29-footprint-redesign/0003). A phone that has not finished onboarding reads Your first
  // room (A04) last before the camera. Its words move with the server's answer (builds 3D, does not, did not say),
  // with whether photos for 3D were already answered and with iOS's motion primer. Every state is held to the
  // ceiling and the worst is pinned so a copy change has to come back here on purpose.
  const { firstRoom } = firstRunWords()
  for (const { state, words } of firstRoom) {
    const label = `${state.builds}, consent ${state.consentGiven ? 'given' : 'asked'}, ${state.ios ? 'iOS' : 'Android'}`
    assert.ok(words <= WORDS_BEFORE_CAMERA_MAX, `Your first room (${label}) is ${words} words, budget ${WORDS_BEFORE_CAMERA_MAX}`)
  }
  const worst = firstRoom[0]!
  assert.equal(worst.words, 143, `Your first room now reads ${worst.words} words at worst, not 143`)
  const atWorst = firstRoom.filter(({ words }) => words === worst.words).map(({ state }) => [state.builds, state.consentGiven, state.ios])
  assert.deepEqual(atWorst, [['no', false, true], ['unknown', false, true]],
    'the worst states are a server that can\'t build 3D or didn\'t say, asked on an iPhone')
  const given = firstRoom.filter(({ state }) => state.consentGiven)
  assert.ok(Math.max(...given.map(({ words }) => words)) <= 85, 'with photos already answered the question is one line')
})

test('Welcome and connect then Your first room stays inside the ceiling', () => {
  // Welcome and connect (A01) is 54 words, the drawing's four names with it. A phone with no server reads it, signs in
  // or types an address, then reads Your first room. The sign-in page and the sheets between them are steps read for
  // one action each and are not on this sum. With the design's first words the two came to 203; the owner chose on
  // 2026-12-14 to keep the ceiling and cut A04's can't-build and can't-tell lines (the design's decision 24). The link to a simulated room then came in on
  // both pages at four words each, and on 2026-12-16 the owner raised the ceiling to 197 for it. The worst is pinned so
  // it can only shrink.
  const { welcome, firstRoom } = firstRunWords()
  assert.equal(welcome, 54, `Welcome and connect now reads ${welcome} words, not 54`)
  const worst = welcome + firstRoom[0]!.words
  assert.equal(worst, 197, `Welcome then Your first room now reads ${worst} words at worst, not 197: it may shrink, never grow`)
  assert.ok(worst <= WORDS_BEFORE_CAMERA_MAX, `the first run is ${worst} words, budget ${WORDS_BEFORE_CAMERA_MAX}`)
  // A server that builds 3D, on Android, with the question still to answer: the path most phones take.
  const common = firstRoom.find(({ state }) => state.builds === 'yes' && !state.consentGiven && !state.ios)!
  assert.equal(welcome + common.words, 191, 'the common path fits the ceiling')
})

test('a phone app\'s first run has its own ceiling, for its two pairing buttons and nothing else', () => {
  // Only the apps draw Scan sign-in QR (Welcome and connect) and Enter code (Your first room, when the server asks for a
  // sign-in), so a browser run never sees them. The owner allowed their five words on 2026-12-16. Pinned so that they
  // can't grow unseen.
  const { appWorst, welcome, firstRoom } = firstRunWords()
  assert.equal(appWorst - welcome - firstRoom[0]!.words, 5, 'the two buttons are five words')
  assert.equal(appWorst, 202, `a phone app's first run now reads ${appWorst} words at worst, not 202: it may shrink, never grow`)
  assert.ok(appWorst <= APP_FIRST_RUN_WORDS_MAX, `a phone app's first run is ${appWorst} words, budget ${APP_FIRST_RUN_WORDS_MAX}`)
  assert.equal(APP_FIRST_RUN_WORDS_MAX - WORDS_BEFORE_CAMERA_MAX, 5, 'the apps get the two buttons and no more')
})

test('index.html\'s start screen paints only Scan a room: every other word on Home comes from its copy module', () => {
  // The channel a browser sample notices least: prose added straight to index.html arrives with no code change
  // anywhere near Home's copy. The kept extras ship hidden, and the status line is for a screen reader only.
  const { chrome, chromeText } = readStaticCopy()
  assert.equal(
    chromeText.replace(/\s+/g, ' ').trim(), HOME_COPY.scanRoom,
    `#start-screen's own copy is "${chromeText.replace(/\s+/g, ' ').trim()}", not Scan a room alone`,
  )
  assert.equal(chrome, countWords(HOME_COPY.scanRoom))
})

test('the scanner reads the screen a browser paints, not a different one', () => {
  // A word budget's one unacceptable failure is under-counting: a scraper that
  // quietly stops finding elements makes the ceiling unreachable and the test
  // green forever. These pin both directions of that.
  const { chromeText } = readStaticCopy()
  assert.ok(chromeText.includes('Scan a room'), '#start-screen no longer scans to "Scan a room": the scanner is under-counting')

  // And nothing that is not painted: the status line, and the extras that ship hidden.
  for (const absent of ['Preparing', 'Processing started', 'LiDAR', 'Saved in the 3D model', 'Privacy policy']) {
    assert.ok(!chromeText.includes(absent), `#start-screen scanned up "${absent}": a skipped subtree is being counted`)
  }
})

test('the scanner hides what a browser hides, and nothing else', () => {
  // The rules, stated against markup small enough to check by eye. The
  // aria-hidden line is the one that was actually wrong: `\bhidden\b` matches
  // the tail of `aria-hidden`, every icon on this screen carries one, and
  // aria-hidden hides from the accessibility tree while the browser paints the
  // text as usual. A budget that skipped those subtrees would under-count, and
  // under-counting is the failure a ceiling cannot survive.
  const html = `<main id="root">
    <p>four plain words here</p>
    <p hidden>hidden from everyone</p>
    <p aria-hidden="true">painted so counted</p>
    <p data-hidden="true">also counted</p>
    <span class="icon" aria-hidden="true"><svg><title>muted</title></svg></span>
    <section id="runtime-owned">rewritten at runtime</section>
    <span class="status sr">read aloud only</span>
  </main>`
  const text = staticVisibleText(html, 'root', ['runtime-owned'], ['sr'])

  // 4 + 3 + 2: the plain line, the aria-hidden line, the data-hidden line.
  assert.equal(countWords(text), 9, `counted "${text.replace(/\s+/g, ' ').trim()}"`)
  assert.ok(text.includes('painted so counted'), 'aria-hidden is not display:none')
  assert.ok(text.includes('also counted'), 'data-hidden is not the hidden attribute')
  assert.ok(!text.includes('hidden from everyone'), 'the hidden attribute must hide the subtree')
  assert.ok(!text.includes('muted'), 'svg contents are not words on the screen')
  assert.ok(!text.includes('rewritten'), 'skipped ids are runtime-owned')
  assert.ok(!text.includes('read aloud'), 'a skipped class hides its subtree, whatever else the element carries')
  assert.throws(() => staticVisibleText(html, 'not-here'), /no #not-here/, 'a missing root must fail loudly')
})

test('the mock screen is the one the Playwright spec measures', () => {
  // The anchor for the parity assertion in tests/mock-scanner-startup-budget.spec.ts: `?mock=xr8` loads the
  // in-browser engine and nothing else, the spec answers the place list with none and the capability report with a
  // server that builds 3D, so Home reads No rooms yet with the empty plan, every way to scan and Scan a room.
  const mock = homeWords(HOME_MOCK.state, HOME_MOCK.device)
  assert.equal(mock.bootHelp, 0, 'a loaded engine gets no boot line')
  // Pinned so it cannot go stale in silence. If the copy changed on purpose, update it.
  assert.equal(mock.total, 54, `the model now says ${mock.total} for the mock's Home, not 54`)
})
