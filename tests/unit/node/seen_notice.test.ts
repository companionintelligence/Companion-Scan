/**
 * Where a warning is seen (CI-Engineering#614, src/ui/seen-notice.ts). `#status-text` is hidden on the phone. Four
 * warnings were written to it alone: the storage nearly full, a walk kept after the app closed and what the scan outbox
 * says of a scan the server refused, the phone gave up sending or had no room to keep. Each is now a toast over the
 * camera while a walk shows it or a card on Home anywhere else, in the status line's own words. Home's card is drawn in
 * tests/unit/node/footprint_home.test.ts. The save's own not-kept toast is in tests/unit/node/wp-scan-summary.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/seen_notice.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HOME_NOTICE_COPY } from '../../../src/ui/fp/home-copy.ts'
import type { HomeNotice } from '../../../src/ui/fp/home.ts'
import { FINISH_COPY } from '../../../src/ui/fp/finish-copy.ts'
import { previousRunNotice } from '../../../src/ui/previous-run.ts'
import { queueNoticeLines } from '../../../src/ui/queue-notice.ts'
import { cardWords, keptWalkNotice, outboxNews, sayWhereSeen, storageNotice, type NoticePlaces } from '../../../src/ui/seen-notice.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

/** A camera and a Home that record what they were asked to say. */
function places(cameraShows: boolean | null) {
  const toasts: Array<[string, string | undefined]> = []
  const cards: HomeNotice[] = []
  const at: NoticePlaces = {
    camera: cameraShows === null ? null : { element: { hidden: !cameraShows }, say: (text, kind) => { toasts.push([text, kind]) } },
    home: { notice: (notice) => { cards.push(notice) } },
  }
  return { at, toasts, cards }
}

// The scan outbox's own words (src/capture/scan-outbox.ts), which the status line and the card both say.
const TOO_LARGE = 'A scan is too large for the server. It is kept on this phone: open Scans on this phone to delete it.'
const GAVE_UP = 'Gave up sending a scan after 24 tries. It is kept on this phone: open Scans on this phone to try again.'
const NOT_KEPT = 'Could not keep this scan on the phone, because device storage is full. It is sent now, and is lost if that fails.'

test('over a camera that shows, a warning is a toast in one sentence, of its tone', () => {
  const { at, toasts, cards } = places(true)
  assert.equal(sayWhereSeen({ id: 'storage', text: 'Storage nearly full\n• Old sessions may not save', tone: 'warn' }, at), 'camera')
  assert.equal(sayWhereSeen({ id: 'scan-refused', text: TOO_LARGE, tone: 'error' }, at), 'camera')
  assert.equal(sayWhereSeen({ id: 'kept-walk', text: previousRunNotice(2), tone: 'neutral' }, at), 'camera')
  assert.deepEqual(toasts, [
    ['Storage nearly full. Old sessions may not save', 'warn'],
    [TOO_LARGE, 'err'],
    ['Earlier scan kept in Past scans. 2 objects, not shown or exported', 'info'],
  ])
  assert.deepEqual(cards, [], 'the walk is under way: no card on Home, which the walk has replaced')
})

test('with no walk showing the camera, a warning is a card on Home with its action; with neither, it is said nowhere', () => {
  const open: string[] = []
  const hidden = places(false)
  const notice = keptWalkNotice(3, () => { open.push('past scans') })
  assert.equal(sayWhereSeen(notice, hidden.at), 'home')
  assert.deepEqual(hidden.toasts, [])
  assert.equal(hidden.cards.length, 1)
  const [card] = hidden.cards
  assert.deepEqual({ ...card, action: undefined }, {
    id: 'kept-walk', message: 'Earlier scan kept in Past scans', note: '3 objects, not shown or exported', tone: 'neutral', action: undefined,
  })
  assert.equal(card!.action?.label, 'Past scans')
  card!.action?.run()
  assert.deepEqual(open, ['past scans'])

  const none = places(null)
  assert.equal(sayWhereSeen(notice, none.at), 'home', 'a page with no camera yet: Home')
  assert.equal(sayWhereSeen(notice, { camera: null, home: null }), null)
})

test('a card takes a status line\'s headline as its message and its other lines as the note under it', () => {
  assert.deepEqual(cardWords('Storage nearly full\n• Remove the AI model in Settings to free space'), {
    message: 'Storage nearly full', note: 'Remove the AI model in Settings to free space',
  })
  assert.deepEqual(cardWords(TOO_LARGE), { message: TOO_LARGE })
  assert.deepEqual(cardWords('⚠ Low light\n• Turn on a lamp\n• Then go on'), { message: 'Low light', note: 'Turn on a lamp. Then go on' })
})

test('the storage warning names the AI model and Open Settings only when the model is a large share of the storage', () => {
  const opened: string[] = []
  const heavy = storageNotice(true, () => { opened.push('settings') })
  assert.deepEqual({ ...heavy, action: undefined }, { id: 'storage', text: 'Storage nearly full\n• Remove the AI model in Settings to free space', tone: 'warn', action: undefined })
  assert.equal(heavy.action?.label, 'Open Settings')
  heavy.action?.run()
  assert.deepEqual(opened, ['settings'])
  assert.deepEqual(storageNotice(false, () => {}), { id: 'storage', text: 'Storage nearly full\n• Old sessions may not save', tone: 'warn' })
  for (const notice of [heavy, storageNotice(false, () => {})]) assert.doesNotMatch(notice.text, /[\u2013\u2014]/, 'no dash in words the phone shows')
})

test('the kept walk\'s card is the status line\'s words with Past scans, the drawer\'s own title', () => {
  const notice = keptWalkNotice(1, () => {})
  assert.equal(notice.text, previousRunNotice(1))
  assert.equal(notice.tone, 'neutral')
  assert.equal(HOME_NOTICE_COPY.pastScans, 'Past scans')
  assert.match(read('index.html'), /<span id="history-title">Past scans<\/span>/, 'the button names the drawer it opens')
  assert.equal(HOME_NOTICE_COPY.notNow, 'Not now')
})

test('the scan outbox\'s refused, gave-up and not-kept notices are news in the status line\'s words; the rest are not', () => {
  const opened: string[] = []
  const openScans = () => { opened.push('scans on this phone') }
  const refused = outboxNews({ type: 'offline-rejected', queueId: 'a', status: 413, message: TOO_LARGE }, openScans)
  assert.deepEqual({ ...refused, action: undefined }, { id: 'scan-refused', text: TOO_LARGE, tone: 'error', action: undefined })
  assert.equal(refused?.action?.label, FINISH_COPY.scansOnPhone)
  refused?.action?.run()
  assert.deepEqual(opened, ['scans on this phone'])

  const gaveUp = outboxNews({ type: 'offline-gave-up', queueId: 'b', message: GAVE_UP }, openScans)
  assert.equal(gaveUp?.id, 'scan-gave-up')
  assert.equal(gaveUp?.text, GAVE_UP)
  assert.equal(gaveUp?.action?.label, 'Scans on this phone')

  const notKept = outboxNews({ type: 'offline-queue-failed', message: NOT_KEPT }, openScans)
  assert.deepEqual(notKept, { id: 'scan-not-kept', text: NOT_KEPT, tone: 'error' }, 'nothing kept: nothing to open')

  // The words are the status line's own, so the two can't drift apart.
  for (const message of [{ type: 'offline-rejected', status: 500 }, { type: 'offline-gave-up' }, { type: 'offline-queue-failed' }]) {
    assert.equal(outboxNews(message, openScans)?.text, queueNoticeLines(message)?.status)
  }
  for (const type of ['offline-queued', 'offline-flushed', 'offline-held', 'offline-overdue', 'frames-held', undefined]) {
    assert.equal(outboxNews({ type, queueId: 'c', status: 200, count: 1, added: true, what: '1 scan' }, openScans), null, String(type))
  }
})

// Node can't load the scanner's boot code, so its source is read here.
test('the scanner says each warning where it is seen as well as in the status line', () => {
  const main = read('src/main.ts')
  assert.match(main, /function noticePlaces\(\): NoticePlaces \{\n\s*return \{ camera: cameraHud, home \}\n\}/)
  // The storage check: one notice, its words in the status line and where the person is.
  assert.match(main, /const notice = storageNotice\(modelBytes > 0 && modelBytes \/ q\.usage > 0\.3, \(\) => openHomeSettings\(\)\)\n\s*overlay\.setStatus\(notice\.text\)\n(?:\s*\/\/.*\n)*\s*sayWhereSeen\(notice, noticePlaces\(\)\)\n/)
  assert.doesNotMatch(main, /old sessions may not save/, 'the storage words are seen-notice.ts\'s alone')
  // The kept walk: its card opens Past scans once the drawer is mounted, as the specs' openHistory opens it.
  assert.match(main, /sayWhereSeen\(keptWalkNotice\(store\.previousRunCount\(\), \(\) => \{ void pastScans\.then\(\(open\) => open\(\)\) \}\), noticePlaces\(\)\)/)
  // Access loss must close and clear the drawer before the kept-walk card can open it.
  const mounted = main.indexOf('history.mount()')
  const ready = main.indexOf('pastScansMounted(() =>')
  assert.ok(mounted >= 0 && ready > mounted)
  assert.match(main.slice(mounted, ready), /addEventListener\(PLACE_ACCESS_ENDED, \(\) => \{\s*history\.close\(\)\s*roomPass\.reset\(\)\s*passInMap\?\.show\(\)\s*document\.getElementById\('history-body'\)\?\.replaceChildren\(\)\s*\}\)/)
  assert.match(main.slice(ready), /^pastScansMounted\(\(\) => \{\n\s*void initDrawerGeoMap\(geoTracker\.snapshot\(\)\)\n\s*void history\.open\(\)\n\s*\}\)/)
  assert.ok(main.indexOf('const pastScans = new Promise') < main.indexOf('sayWhereSeen(keptWalkNotice('), 'declared before the card can be tapped')
  // The scan outbox: the status line first, then where the person is. Only the page queue's notices stay in the line.
  assert.match(main, /function sayOutboxNews\(notice: QueueNotice\): void \{\n\s*const news = outboxNews\(notice, \(\) => openOutboxPage\(\)\)\n\s*if \(news\) sayWhereSeen\(news, noticePlaces\(\)\)\n\}/)
  assert.equal(main.split('notify: showQueueNotice').length - 1, 1, 'the page queue alone, which never holds a scan')
  assert.ok(main.indexOf('let finishSending') < main.indexOf('const openOutbox = (): void =>'), 'declared before the outbox can notify')
})
