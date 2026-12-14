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
 * corpus. The spec keeps its DOM measurement, and now checks it against this
 * model rather than against a literal, so the two cannot drift apart.
 *
 * The model is not a second copy of the screen: the static half is parsed out
 * of index.html and the card half comes from `resolveCapture()`, the same pure
 * function `renderCaptureChoice()` draws from. See tests/support/startup-budget.ts.
 *
 * Run: npm run test:startup:budget
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  METHOD_CARD_WORDS_MAX,
  MOCK_CASE,
  ONBOARDING_WORDS_MAX,
  START_SCREEN_CHROME_MAX,
  SUBJECTS,
  WORDS_BEFORE_CAMERA_MAX,
  allCases,
  bootCases,
  countWords,
  firstRunWords,
  ftueStatusWordsMax,
  readStaticCopy,
  staticVisibleText,
  wordsBeforeCamera,
} from '../../support/startup-budget.ts'

const where = (c: { subject: string, deviceName: string }) => `${c.subject} / ${c.deviceName}`

test('every screen this can draw stays under the word budget', () => {
  // The point of computing rather than sampling. A browser run measures one
  // combination; this is all 24. The worst real
  // screen is 178 (the first-run status rows are 32 of each) — a room or a building on a phone that advertises WebXR
  // without having proven it, which is the exact device (XREAL Beam Pro) the
  // capture ladder was built for, and which pays an extra eleven-word hedge on
  // top of its recommendation. Re-baselining against the convenient sample is
  // the mistake the occlusion budget next door already documents.
  const cases = allCases()
  const worst = cases[0]!
  for (const c of cases) {
    assert.ok(
      c.words.total <= WORDS_BEFORE_CAMERA_MAX,
      `${where(c)}: ${c.words.total} words before the camera, budget ${WORDS_BEFORE_CAMERA_MAX}`
      + ` (onboarding ${c.words.onboarding} + chrome ${c.words.chrome}`
      + ` + cards ${c.words.cards.map((x) => x.words).join('+')} + note ${c.words.note})`,
    )
  }
  // Pinned, not just bounded: this repo's comments cite measured numbers, and
  // the constant's own reasoning names this screen and this total. If the copy
  // changed on purpose, re-measure, update this literal, and say in
  // WORDS_BEFORE_CAMERA_MAX why the new number is the right ceiling.
  assert.equal(
    worst.words.total, 178,
    `the worst screen is now ${where(worst)} at ${worst.words.total} words, not 178`,
  )
})

test('the first-run status rows cost what their copy says, and the screen carries them', () => {
  // Pinned like the worst screen above: a copy change in src/ui/ftue-status.ts
  // moves this number, and the ceiling has to move on purpose, with the reason
  // written in WORDS_BEFORE_CAMERA_MAX. Every screen pays for the rows, because
  // they are read on the second onboarding step whatever the subject or device.
  assert.equal(
    ftueStatusWordsMax(), 32,
    `the status rows now cost ${ftueStatusWordsMax()} words at worst, not 32 — re-measure WORDS_BEFORE_CAMERA_MAX`,
  )
  assert.equal(readStaticCopy().status, ftueStatusWordsMax(), 'the static copy and the screen agree on the rows')
  for (const c of allCases()) {
    assert.equal(c.words.status, 32, `${where(c)}: the status rows are not on this screen's total`)
  }
})

test('a native shell pays for its Server and legal rows, and its worst screen still fits the ceiling', () => {
  // The shells (Android, iOS, desktop) put a Server row above the three status
  // rows (the host the person saved and a Change control, three words) and a
  // Legal notices control below them (two words), which the XR Engine licence
  // asks an app to carry where a person can find it. That is five words on the
  // browser's worst case. A signed-in app's Sign-in row has two more, "Delete
  // account" (App Review 5.1.1(v)) beside the "Sign out" a browser's row also
  // has, so the worst shell case is seven words over the browser's. Pinned like
  // the browser's number, so a copy change in src/ui/ftue-status.ts has to come
  // back here on purpose.
  const shellRows = ftueStatusWordsMax(true)
  assert.equal(shellRows, 39, `a shell's status rows now cost ${shellRows} words at worst, not 39`)
  for (const c of allCases()) {
    const total = c.words.total - c.words.status + shellRows
    assert.ok(total <= WORDS_BEFORE_CAMERA_MAX, `${where(c)} in a shell: ${total} words, budget ${WORDS_BEFORE_CAMERA_MAX}`)
  }
  const worst = allCases()[0]!
  // The browser's worst screen is 178 words, so the worst shell screen is 178 - 32 + 39 = 185.
  assert.equal(worst.words.total - worst.words.status + shellRows, 185, 'the worst shell screen is the browser one plus the two rows and the delete link')
})

test('a native shell that also shows the boot-help line is over the ceiling by a known amount', () => {
  // OPEN, FOUND WHEN TWO LINES OF WORK WERE MERGED. The shell's Server and legal rows (5 words) were
  // budgeted without the boot-written #ar-help line, and the help line (12 words) was budgeted
  // without the shell rows. Together the worst shell screen read 195 words, 5 over
  // WORDS_BEFORE_CAMERA_MAX, on every device where the help line shows. The desktop app is one of
  // them: it has no in-browser engine and no WebXR. A signed-in app's row then gained "Sign out"
  // beside "Delete account" (the reason is written beside WORDS_BEFORE_CAMERA_MAX): 197, 7 over.
  //
  // This pins the overrun so it can only shrink. Closing it is a copy decision, not a test change:
  // cut seven words from the shell rows or from the help line a shell shows, or raise the ceiling
  // for shells on purpose and write the reason beside WORDS_BEFORE_CAMERA_MAX.
  const shellRows = ftueStatusWordsMax(true)
  const worst = Math.max(...bootCases().map((c) => c.words.withBootHelp - c.words.status + shellRows))
  assert.equal(worst, 197, `a shell with the help line now reads ${worst} words at worst, not 197: it may shrink, never grow — re-measure and write why`)
  assert.ok(
    worst - WORDS_BEFORE_CAMERA_MAX <= 7,
    `the shell overrun is ${worst - WORDS_BEFORE_CAMERA_MAX} words over the ${WORDS_BEFORE_CAMERA_MAX} ceiling; it was 5 when it was found, and 7 since Sign out`,
  )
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
  assert.equal(worst.words, 153, `Your first room now reads ${worst.words} words at worst, not 153`)
  assert.deepEqual([worst.state.builds, worst.state.consentGiven, worst.state.ios], ['unknown', false, true],
    'the worst state is a server that did not answer, asked on an iPhone')
  const given = firstRoom.filter(({ state }) => state.consentGiven)
  assert.ok(Math.max(...given.map(({ words }) => words)) <= 81, 'with photos already answered the question is one line')
})

test('Welcome and connect then Your first room is over the ceiling by a known amount', () => {
  // OPEN, A COPY DECISION. Welcome and connect (A01) is 50 words, the drawing's four names with it. A phone with no
  // server reads it, signs in or types an address, then reads Your first room. With the design's words as written
  // the two together are 203 at worst (a server that did not answer, on an iPhone), 13 over WORDS_BEFORE_CAMERA_MAX.
  // The sign-in page and the sheets between them are steps read for one action each and are not on this sum.
  //
  // This pins the overrun so it can only shrink, as the shell's above does. Closing it is a copy decision, not a
  // test change: cut thirteen words from A04's unknown or iOS lines, or count the two screens apart on purpose and
  // write the reason beside WORDS_BEFORE_CAMERA_MAX.
  const { welcome, firstRoom } = firstRunWords()
  assert.equal(welcome, 50, `Welcome and connect now reads ${welcome} words, not 50`)
  assert.ok(welcome <= WORDS_BEFORE_CAMERA_MAX)
  const worst = welcome + firstRoom[0]!.words
  assert.equal(worst, 203, `Welcome then Your first room now reads ${worst} words at worst, not 203: it may shrink, never grow`)
  assert.ok(worst - WORDS_BEFORE_CAMERA_MAX <= 13, `the first run is ${worst - WORDS_BEFORE_CAMERA_MAX} words over; it was 13 when it landed`)
  // A server that builds 3D, on Android, with the question still to answer: the path most phones take.
  const common = firstRoom.find(({ state }) => state.builds === 'yes' && !state.consentGiven && !state.ios)!
  assert.equal(welcome + common.words, 183, 'the common path fits the ceiling')
})

test('no single method card outgrows its card', () => {
  // A total budget can be met by a screen that balloons one card and starves
  // another. This is the one that keeps a card readable on a 375px phone.
  for (const c of allCases()) {
    for (const card of c.words.cards) {
      assert.ok(
        card.words <= METHOD_CARD_WORDS_MAX,
        `${where(c)} / ${card.method}: ${card.words} words on one card — "${card.text}"`,
      )
    }
  }
})

test('the static start-screen furniture stays furniture', () => {
  // The channel a browser sample notices least: prose added straight to
  // index.html arrives with no code change anywhere near the resolver, which
  // is how the subject question landed unmeasured.
  const { chrome, chromeText } = readStaticCopy()
  assert.ok(
    chrome <= START_SCREEN_CHROME_MAX,
    `#start-screen's own copy is ${chrome} words, budget ${START_SCREEN_CHROME_MAX}: "${chromeText.replace(/\s+/g, ' ').trim()}"`,
  )
})

test('onboarding stays two short steps', () => {
  assert.ok(
    readStaticCopy().onboarding <= ONBOARDING_WORDS_MAX,
    `onboarding bodies are ${readStaticCopy().onboarding} words, budget ${ONBOARDING_WORDS_MAX}`,
  )
})

test('the scanner reads the screen a browser paints, not a different one', () => {
  // A word budget's one unacceptable failure is under-counting: a scraper that
  // quietly stops finding elements makes the ceiling unreachable and the test
  // green forever. These pin both directions of that.
  const { chromeText } = readStaticCopy()

  // Everything static that IS on screen. Chrome rendered exactly this list on
  // 2026-08-30 at 375x812, in this order. The two brand lines under the
  // first were reworded on 2026-12-08.
  for (const shown of [
    'Companion Intelligence', 'Companion Scan', 'Kept on your server',
    'What are you capturing?', 'Room', 'Building', 'Object', 'Person',
    'Place Scan Editor', 'Open and edit the places already scanned.',
  ]) {
    assert.ok(chromeText.includes(shown), `#start-screen no longer scans to "${shown}" — the scanner is under-counting`)
  }

  // And nothing that is not. `Preparing…` is inside a method card, whose every
  // word renderCaptureChoice() rewrites; the other two ship `hidden` and would
  // be counted twice or wrongly if the subtree rules broke.
  for (const absent of ['Preparing', 'Processing started', 'size is not measured']) {
    assert.ok(!chromeText.includes(absent), `#start-screen scanned up "${absent}" — a skipped subtree is being counted`)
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
  </main>`
  const text = staticVisibleText(html, 'root', ['runtime-owned'])

  // 4 + 3 + 2: the plain line, the aria-hidden line, the data-hidden line.
  assert.equal(countWords(text), 9, `counted "${text.replace(/\s+/g, ' ').trim()}"`)
  assert.ok(text.includes('painted so counted'), 'aria-hidden is not display:none')
  assert.ok(text.includes('also counted'), 'data-hidden is not the hidden attribute')
  assert.ok(!text.includes('hidden from everyone'), 'the hidden attribute must hide the subtree')
  assert.ok(!text.includes('muted'), 'svg contents are not words on the screen')
  assert.ok(!text.includes('rewritten'), 'runtime-owned subtrees come from the resolver instead')
  assert.throws(() => staticVisibleText(html, 'not-here'), /no #not-here/, 'a missing root must fail loudly')
})

test('the mock screen is the one the Playwright spec measures', () => {
  // The anchor for the parity assertion in
  // tests/mock-scanner-startup-budget.spec.ts: `?mock=xr8` loads the
  // in-browser engine and nothing else, and `room` is preselected. Measured in
  // Chrome at 375x812 on 2026-08-30: 40 onboarding + 100 start screen = 140.
  const mock = wordsBeforeCamera(MOCK_CASE.subject, MOCK_CASE.device)
  assert.equal(mock.cards.length, 3, 'the mock screen draws a recommendation and two other methods')
  assert.equal(mock.alternatives, 2)
  assert.equal(mock.note, 0, 'a proven engine gets no hedge')
  // Pinned so it cannot go stale in silence. If the copy changed on purpose, update it and the browser spec's reading.
  // The status rows are left out of this pin: the browser shows whatever the three endpoints answer, and the spec holds
  // that to the rows' worst case rather than to a single measured value.
  assert.equal(mock.total - mock.status, 135, `the model now says ${mock.total - mock.status} before the status rows, not 135`)
})

test('every subject has a screen', () => {
  // Cheap, and it is what makes the sweep above exhaustive rather than
  // whatever four subjects were current when it was written.
  assert.deepEqual(SUBJECTS, ['room', 'place', 'object', 'person'])
})
