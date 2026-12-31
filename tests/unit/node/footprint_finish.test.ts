/**
 * Finish, saving and sending (wave 29's 0009, the design's A15 and A17, with A17f): the words, the room's name from
 * the things found, the room a name saves into, the Finish sheet's states and how a save ended, and Scans on this
 * phone. The DOM is the footprint tests' stand-in (tests/support/fake-dom.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_finish.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { ScanOutboxRecord } from '../../../src/capture/scan-outbox.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import {
  FINISH_COPY,
  goesLater,
  noCopyTitle,
  openRoom,
  outboxIntro,
  outboxRowTitle,
  photosBeingRead,
  placeChangedLine,
  refusedState,
  refusedTitle,
  savedToast,
  savedWhen,
  savingTitle,
  sendingLine,
  threeDLine,
  tooBigLine,
  troubleLines,
  verdictLine,
  walkTime,
} from '../../../src/ui/fp/finish-copy.ts'
import { openFinishSheet, type FinishDeps, type FinishFacts } from '../../../src/ui/fp/finish-sheet.ts'
import { finishMap, showFinishMap } from '../../../src/ui/fp/finish-preview.ts'
import { canonicalRoom } from '../../../src/ui/fp/footprint-rooms.ts'
import { roomChips, roomNamed, startingName, suggestRoomName } from '../../../src/ui/fp/room-name.ts'
import { openScansOnPhone, outboxRowState, rowGoesLater, rowRefused, rowTooLarge, waitingRows } from '../../../src/ui/fp/scans-on-phone.ts'
import { readFileSync } from 'node:fs'
import { asDocument, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

function page() {
  const fakeDoc = new FakeDocument()
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  return { fakeDoc, doc: asDocument(fakeDoc), history, stack }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const texts = (elements: FakeElement[]) => elements.map((element) => element.textContent)
/** The `hidden` property the sheet sets: the fake DOM keeps it apart from the attribute. */
const hiddenOf = (element: FakeElement) => (element as unknown as { hidden?: boolean }).hidden === true

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("Finish's words are the design's, with its examples as rules", () => {
  assert.equal(verdictLine(true, 18, 112_000), 'Looks complete. 18 things found in 1 min 52 s.')
  assert.equal(verdictLine(true, 1, 52_000), 'Looks complete. 1 thing found in 52 s.')
  assert.equal(verdictLine(false, 18, 112_000), "Some of the floor wasn't seen. Keep scanning to fill the outlined tiles or save it as it is.")
  assert.equal(walkTime(120_000), '2 min')
  assert.equal(walkTime(3_900_000), '1 h 5 min')
  assert.deepEqual(troubleLines(0, 0), [])
  assert.deepEqual(troubleLines(1, 4), ['The phone lost its place once, so parts may be out of place.', 'It was too dark in places.'])
  assert.deepEqual(troubleLines(2, 0), ['The phone lost its place twice, so parts may be out of place.'])
  assert.deepEqual(troubleLines(3, 0), ['The phone lost its place 3 times, so parts may be out of place.'])
  assert.equal(threeDLine('beta-red', 214, true), 'beta-red builds the 3D model after you save.')
  assert.equal(threeDLine('beta-red', 214, false), 'beta-red keeps the photos until it can build 3D.')
  assert.equal(threeDLine('beta-red', 0, true), 'No photos for 3D were sent on this walk.')
  assert.equal(photosBeingRead(4), 'Finding objects in 4 photos. Save will include the results.')
  assert.equal(photosBeingRead(1), 'Finding objects in 1 photo. Save will include the results.')
  assert.equal(placeChangedLine('Home', 'Workshop'), 'This walk was lined up with Home. In Workshop it saves as Not lined up.')
  assert.equal(FINISH_COPY.nothingYet, 'Nothing to save yet. Walk a little further or discard the scan.')
  assert.equal(FINISH_COPY.coachReady, "Looks complete. Finish when you're ready.")
})

test("saving's words are the design's: a readable size, never a bare percentage", () => {
  assert.equal(savingTitle('Living room'), 'Saving Living room')
  assert.equal(savingTitle(' '), 'Saving the scan')
  assert.equal(sendingLine('beta-red', 20, 50), 'Sending to beta-red. 20 of 50 bytes')
  assert.equal(sendingLine('beta-red', 20_000, 47_000), 'Sending to beta-red. 20 of 47 KB')
  assert.equal(sendingLine('beta-red', 3e6, 5e6), 'Sending to beta-red. 3 of 5 MB')
  assert.equal(sendingLine('beta-red', 1.25e6, 4.5e6), 'Sending to beta-red. 1.3 of 4.5 MB')
  assert.equal(sendingLine('beta-red', 12.4e6, 48e6), 'Sending to beta-red. 12 of 48 MB')
  assert.equal(sendingLine('beta-red', null, null), 'Sending to beta-red.')
  assert.equal(FINISH_COPY.stillSending, 'Still sending. You can leave this screen and it carries on.')
  assert.equal(savedToast('Living room'), 'Living room saved')
  assert.equal(openRoom('Living room'), 'Open Living room')
  assert.equal(goesLater('beta-red', false), "It goes to beta-red when you're back online.")
  assert.equal(refusedTitle('beta-red'), "beta-red didn't take the scan")
  assert.equal(FINISH_COPY.keptLine, "It's kept on this phone with its 3D dots, photos and things, until it's sent or you delete it.")
  assert.equal(tooBigLine('beta-red'), "beta-red can't take a scan this size. It's kept on this phone, where you can delete it.")
  assert.equal(noCopyTitle(null), 'The model was not saved')
  assert.equal(outboxIntro('beta-red'), "Current server is beta-red. Each scan waits on this phone for its original server and account. You can delete a local copy here.")
  assert.equal(refusedState('beta-red', 500), 'Waiting to send. beta-red refused it (500).')
  assert.equal(FINISH_COPY.deleteBody, "This phone holds the only copy of it. This can't be undone.")
})

test('a saved scan says when, as A17f does: today, yesterday, a day this year and another year', () => {
  const now = new Date(2026, 11, 15, 23, 0).getTime()
  assert.equal(savedWhen(new Date(2026, 11, 15, 21, 20).getTime(), now), 'today at 21:20')
  assert.equal(savedWhen(new Date(2026, 11, 14, 9, 5).getTime(), now), 'yesterday at 9:05')
  assert.equal(savedWhen(new Date(2026, 11, 9, 21, 20).getTime(), now), '9 Dec at 21:20')
  assert.equal(savedWhen(new Date(2025, 11, 9, 21, 20).getTime(), now), '9 Dec 2025 at 21:20')
  assert.equal(outboxRowTitle('Living room', new Date(2026, 11, 15, 21, 20).getTime(), now), 'Living room, today at 21:20')
  assert.equal(outboxRowTitle(null, new Date(2026, 11, 15, 21, 20).getTime(), now), 'Scan, today at 21:20')
})

// ── The room's name ─────────────────────────────────────────────────────────────────────────────────────────────────

test("the room's name follows the design's rule, in its order, by whole words and their synonyms", () => {
  assert.equal(suggestRoomName(['double bed', 'lamp']), 'Bedroom')
  assert.equal(suggestRoomName(['bedside table']), null, 'bedside is not a bed')
  assert.equal(suggestRoomName(['couch', 'television']), 'Living room')
  assert.equal(suggestRoomName(['sofa']), null, 'a sofa alone is not enough')
  assert.equal(suggestRoomName(['refrigerator']), 'Kitchen')
  assert.equal(suggestRoomName(['stove']), 'Kitchen')
  assert.equal(suggestRoomName(['desk', 'computer monitor']), 'Office')
  assert.equal(suggestRoomName(['desk']), null)
  assert.equal(suggestRoomName(['bed', 'desk', 'monitor']), 'Bedroom', 'the first rule that fits')
  assert.equal(suggestRoomName([]), null)
})

test("the chips are two room names other than the field's, then Other", () => {
  assert.deepEqual(roomChips('Living room'), ['Office', 'Bedroom', 'Other'])
  assert.deepEqual(roomChips('office'), ['Bedroom', 'Kitchen', 'Other'])
  assert.deepEqual(roomChips(''), ['Office', 'Bedroom', 'Other'])
})

test('the field starts with the walk\'s way first: Whole home, a thing\'s name, or the suggestion', () => {
  assert.deepEqual(startingName('room', ['bed']), { name: 'Bedroom', suggested: true })
  assert.deepEqual(startingName('room', ['chair']), { name: '', suggested: false })
  assert.deepEqual(startingName('whole-home', ['bed']), { name: 'Whole home', suggested: false })
  assert.deepEqual(startingName('object', ['bed']), { name: '', suggested: false })
})

test('a name saves into the place\'s room of that name, trimmed and with case ignored, or into a new one', () => {
  const rooms = [{ areaId: 'a-1', name: 'Kitchen' }, { areaId: 'a-2', name: 'Living room' }]
  assert.deepEqual(roomNamed(rooms, '  living ROOM '), { areaId: 'a-2', name: 'Living room' })
  assert.equal(roomNamed(rooms, 'Bedroom'), null)
  assert.equal(roomNamed(rooms, '   '), null)
})

// ── The Finish sheet ─────────────────────────────────────────────────────────────────────────────────────────────────

const facts = (over: Partial<FinishFacts> = {}): FinishFacts => ({
  ready: true,
  things: 18,
  walkMs: 112_000,
  frameShifts: 0,
  lowLightFrames: 0,
  kind: 'room',
  labels: ['sofa', 'tv', 'lamp'],
  place: null,
  linedUpWith: null,
  server: 'beta-red',
  photosSent: 214,
  canBuild: true,
  readOnly: false,
  ...over,
})

function deps(over: Partial<FinishDeps> & { unreadNow?: number, emptyNow?: boolean } = {}) {
  const saved: Array<{ name: string }> = []
  let listener = () => {}
  const state = { unread: over.unreadNow ?? 0, empty: over.emptyNow ?? false, discarded: 0 }
  const d: FinishDeps = {
    drawHero: () => {},
    unread: () => state.unread,
    empty: () => state.empty,
    subscribe: (l) => { listener = l; return () => { listener = () => {} } },
    changePlace: async () => null,
    save: (answer) => { saved.push(answer) },
    discard: () => { state.discarded++ },
    stop: () => {},
    ...over,
  }
  return { d, saved, state, poke: () => listener() }
}

const sheetOf = (fakeDoc: FakeDocument) => fakeDoc.body.querySelector('dialog.fp-finish-sheet')!
const buttonsOf = (el: FakeElement) => texts(el.querySelectorAll('.fp-sheet-actions button .fp-btn-label'))

test('after leaving XR, Back asks before discarding and never resumes the camera', () => {
  const { fakeDoc, doc, stack, history } = page()
  const review = deps({ unreadNow: 1 })
  const finish = openFinishSheet(doc, facts({ xrEnded: true, server: null, photosSent: 0 }), review.d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Discard scan'])
  review.state.unread = 0
  review.poke()
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Discard scan'])
  stack.back()
  history.flush()
  assert.equal(review.state.discarded, 1)
  assert.equal(finish.open, true)
  assert.deepEqual(review.saved, [])
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.deepEqual(review.saved, [{ name: 'Living room' }])
})

test('a scan kept after AR ended says phone only when that AR was on a phone', () => {
  for (const [handheld, device, other] of [[true, 'phone', 'headset'], [false, 'headset', 'phone']] as const) {
    const { fakeDoc, doc, stack } = page()
    const finish = openFinishSheet(doc, facts({ xrEnded: true, handheld }), deps().d, stack)
    const sheet = sheetOf(fakeDoc)
    finish.ended({ kind: 'kept-model', name: 'Living room', open: () => {} })
    assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, `Saved on this ${device}`)
    finish.ended({ kind: 'refused', server: 'beta-red', tooBig: false, details: null, tryAgain: null, scans: () => {} })
    assert.match(sheet.textContent, new RegExp(`on this ${device}`))
    assert.doesNotMatch(sheet.textContent, new RegExp(other))
  }
})

test('an empty immersive preview can be discarded, and a read-only preview can exit with Back', () => {
  const { fakeDoc, doc, stack } = page()
  const empty = deps({ emptyNow: true })
  openFinishSheet(doc, facts({ xrEnded: true }), empty.d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-btn-reason')!.textContent, 'No scan to save. Discard this walk to return Home.')
  sheet.querySelectorAll('.fp-sheet-actions button')[1]!.click()
  assert.equal(empty.state.discarded, 1)

  const tab = page()
  let stops = 0
  openFinishSheet(tab.doc, facts({ xrEnded: true, readOnly: true }), deps({ stop: () => { stops++ } }).d, tab.stack)
  assert.equal(buttonsOf(sheetOf(tab.fakeDoc)).length, 1)
  tab.stack.back()
  tab.history.flush()
  assert.equal(stops, 1)
})

test('Finish names the remaining room sweep without forcing another pass or claiming a measured floor', () => {
  for (const sweep of ['both', 'floor', 'ceiling'] as const) {
    const { fakeDoc, doc, stack } = page()
    openFinishSheet(doc, facts({ sweep }), deps().d, stack)
    const sheet = sheetOf(fakeDoc)
    const target = sweep === 'both' ? 'floor and ceiling' : sweep
    assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, `Keep scanning to include the ${target}, or save as it is.`)
    assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  }
})

test('Finish opens on the verdict, the suggested name, the chips, Home (new) and the 3D line, with Save room pinned', () => {
  const { fakeDoc, doc, stack } = page()
  const { d, saved } = deps()
  openFinishSheet(doc, facts(), d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, 'Looks complete. 18 things found in 1 min 52 s.')
  assert.equal((sheet.querySelector('.fp-finish-name input') as unknown as { value: string }).value, 'Living room')
  assert.deepEqual(texts(sheet.querySelectorAll('.fp-chip')), ['Office', 'Bedroom', 'Other'])
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-hint')!), false)
  assert.equal(sheet.querySelector('.fp-finish-place .fp-row-title')!.textContent, 'Home (new)')
  assert.equal(sheet.querySelector('.fp-finish-3d')!.textContent, 'beta-red builds the 3D model after you save.')
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.deepEqual(saved, [{ name: 'Living room' }])
})

test('a chip fills the field, Other empties it, and typing hides the hint', () => {
  const { fakeDoc, doc, stack } = page()
  openFinishSheet(doc, facts(), deps().d, stack)
  const sheet = sheetOf(fakeDoc)
  const input = sheet.querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
  sheet.querySelectorAll('.fp-chip')[1]!.click()
  assert.equal(input.value, 'Bedroom')
  assert.deepEqual(texts(sheet.querySelectorAll('.fp-chip')), ['Office', 'Kitchen', 'Other'])
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-hint')!), true)
  sheet.querySelectorAll('.fp-chip')[2]!.click()
  assert.equal(input.value, '')
})

test('the plan\'s screen-reader name says which room it is of as the room is named, and never ends in a bare full stop (#958)', () => {
  // The walk's plan has no name of its own (`walkFootprintRoom` in src/main.ts).
  const drawn = (over: Partial<FinishFacts>) => {
    const { fakeDoc, doc, stack } = page()
    const drawHero = (into: HTMLElement) => { showFinishMap(doc, into, finishMap(doc, { name: '', cols: 2, rows: 2, tiles: Array(4).fill('seen') }, { preset: 'hero' })) }
    openFinishSheet(doc, facts(over), deps({ drawHero }).d, stack)
    const sheet = sheetOf(fakeDoc)
    return {
      sheet,
      plan: () => sheet.querySelector('.fp-footprint-svg')!.getAttribute('aria-label'),
      type(name: string): void {
        const input = sheet.querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
        input.value = name
        input.dispatchEvent(new FakeEvent('input'))
      },
    }
  }
  const unnamed = drawn({ labels: ['chair'] })
  assert.equal(unnamed.plan(), 'Plan of this room.')
  unnamed.type(' Kitchen ')
  assert.equal(unnamed.plan(), 'Plan of Kitchen.')
  unnamed.type('')
  assert.equal(unnamed.plan(), 'Plan of this room.')
  unnamed.sheet.querySelector('.fp-chip')!.click()
  assert.equal(unnamed.plan(), 'Plan of Office.')
  unnamed.sheet.querySelector('.fp-preview-controls button')!.click()
  assert.equal(unnamed.plan(), 'Plan of Office.', 'the plan is drawn again as it is turned')

  assert.equal(drawn({}).plan(), 'Plan of Living room.', 'the suggested name')
  assert.equal(drawn({ roomName: 'Den' }).plan(), 'Plan of Den.', 'a room scanned again')
  assert.equal(drawn({ readOnly: true }).plan(), 'Plan of this room.', 'a tab with nothing to name')
  const object = drawn({ kind: 'object' })
  assert.equal(object.plan(), 'Plan of this object.')
  object.type('Vase')
  assert.equal(object.plan(), 'Plan of Vase.')
})

test("the hero's plan is named as the Room name field reads, typed, chosen or emptied, and keeps it when turned", () => {
  const { fakeDoc, doc, stack } = page()
  let map: ReturnType<typeof finishMap> | null = null
  openFinishSheet(doc, facts(), deps({
    // As src/main.ts draws it: the walk's room has no name of its own.
    drawHero: (into) => {
      map = finishMap(doc, { ...canonicalRoom('living'), name: '' }, { preset: 'hero' })
      showFinishMap(doc, into, map)
      return map
    },
  }).d, stack)
  const sheet = sheetOf(fakeDoc)
  const plan = () => sheet.querySelector('.fp-finish-hero svg')!.getAttribute('aria-label')
  const input = sheet.querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
  assert.equal(input.value, 'Living room', 'the suggested name')
  assert.equal(plan(), 'Plan of Living room.')
  input.value = 'Den'
  input.dispatchEvent(new FakeEvent('input'))
  assert.equal(plan(), 'Plan of Den.')
  sheet.querySelectorAll('.fp-chip')[0]!.click()
  assert.equal(plan(), `Plan of ${input.value}.`)
  map!.turn()
  assert.equal(plan(), `Plan of ${input.value}.`, 'a turn draws the plan again under the same name')
  sheet.querySelectorAll('.fp-chip')[2]!.click()
  assert.equal(input.value, '')
  assert.equal(plan(), 'Plan of this room.')
})

test('a hero that returns nothing still takes a typed name', () => {
  const { fakeDoc, doc, stack } = page()
  openFinishSheet(doc, facts(), deps().d, stack)
  const input = sheetOf(fakeDoc).querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
  input.value = 'Den'
  input.dispatchEvent(new FakeEvent('input'))
  assert.equal(input.value, 'Den')
})

test('photos still being read change the pinned area, and nothing scanned yet makes Save room unavailable with why', () => {
  const { fakeDoc, doc, stack, history } = page()
  const reading = deps({ unreadNow: 4 })
  const finish = openFinishSheet(doc, facts(), reading.d, stack)
  let sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-finish-reading')!.textContent, 'Finding objects in 4 photos. Save will include the results.')
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  // Read without a tap: Save room comes back.
  reading.state.unread = 0
  reading.poke()
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  reading.state.unread = 2
  reading.poke()
  assert.equal(sheet.querySelector('.fp-finish-reading')!.textContent, 'Finding objects in 2 photos. Save will include the results.')
  const primary = sheet.querySelectorAll('.fp-sheet-actions button')[0]!
  primary.click()
  primary.click()
  assert.deepEqual(reading.saved, [{ name: 'Living room' }])
  finish.saving('Living room', 'beta-red')
  finish.processing(2, ['Lamp'], () => {})
  assert.equal(sheet.querySelector('.fp-finish-queue')!.textContent, 'Finding objects · 2 photos left')
  assert.deepEqual(buttonsOf(sheet), ['Return to scan'])
  finish.processing(1, ['Lamp', 'Desk', 'Desk'], () => {})
  assert.equal(sheet.querySelector('.fp-finish-queue')!.textContent, 'Finding objects · 1 photo left')
  assert.equal(sheet.querySelector('.fp-finish-labels')!.textContent, 'Lamp, Desk')
  stack.back()
  history.flush()
  assert.equal(finish.open, true, 'Back while the queue is active cannot lose photos')
  assert.equal(reading.state.discarded, 0)
  finish.saving('Living room', 'beta-red')
  assert.equal(sheet.querySelector('.fp-finish-queue'), null)
  assert.deepEqual(buttonsOf(sheet), [])

  const second = page()
  const empty = deps({ emptyNow: true })
  openFinishSheet(second.doc, facts({ ready: false, things: 0, labels: [] }), empty.d, second.stack)
  sheet = sheetOf(second.fakeDoc)
  const save = sheet.querySelectorAll('.fp-sheet-actions button')[0]!
  assert.equal(save.getAttribute('aria-disabled'), 'true')
  assert.equal(sheet.querySelector('.fp-btn-reason')!.textContent, 'Nothing to save yet. Walk a little further or discard the scan.')
  save.click()
  assert.deepEqual(empty.saved, [], 'an unavailable Save room saves nothing')
})

test('the LiDAR line is said under the 3D line only when the walk kept LiDAR points (PRIVACY.md section 10)', () => {
  const kept = page()
  openFinishSheet(kept.doc, facts({ lidarLine: 'LiDAR depth: 1,250 points, saved in the 3D model on your server. Sharing the model shares them.' }), deps().d, kept.stack)
  assert.deepEqual(texts(sheetOf(kept.fakeDoc).querySelectorAll('.fp-finish-3d')), [
    'beta-red builds the 3D model after you save.',
    'LiDAR depth: 1,250 points, saved in the 3D model on your server. Sharing the model shares them.',
  ])
  const none = page()
  openFinishSheet(none.doc, facts({ lidarLine: null }), deps().d, none.stack)
  assert.equal(sheetOf(none.fakeDoc).querySelector('.fp-finish-lidar'), null)
})

test('trouble lines show only for what happened, and a walk moved off the place it lined up with says so', async () => {
  const { fakeDoc, doc, stack } = page()
  openFinishSheet(doc, facts({ frameShifts: 1, lowLightFrames: 3, place: 'Home', linedUpWith: 'Home' }), deps({ changePlace: async () => 'Workshop' }).d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.deepEqual(texts(sheet.querySelectorAll('.fp-finish-trouble')), ['The phone lost its place once, so parts may be out of place.', 'It was too dark in places.'])
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-moved')!), true)
  sheet.querySelector('.fp-finish-place button')!.click()
  await settle()
  assert.equal(sheet.querySelector('.fp-finish-place .fp-row-title')!.textContent, 'Workshop')
  assert.equal(sheet.querySelector('.fp-finish-moved')!.textContent, 'This walk was lined up with Home. In Workshop it saves as Not lined up.')
})

test('an object save names the object without room prompts or chips and preserves the typed name', () => {
  const one = page()
  const { d, saved } = deps()
  openFinishSheet(one.doc, facts({ kind: 'object', ready: false, sweep: 'both', roomName: 'Office' }), d, one.stack)
  const sheet = sheetOf(one.fakeDoc)
  assert.match(sheet.querySelector('.fp-sheet-title')!.textContent, /object from all sides/)
  assert.equal(sheet.querySelector('.fp-field-label')!.textContent, 'Object name')
  assert.equal(sheet.querySelectorAll('.fp-chip').length, 0)
  const input = sheet.querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
  assert.equal(input.value, '')
  input.value = 'Vase'
  assert.deepEqual(buttonsOf(sheet), ['Save object', 'Keep scanning', 'Discard scan'])
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.deepEqual(saved, [{ name: 'Vase' }])
})

test('a whole-home walk saves as Whole home', () => {
  const two = page()
  openFinishSheet(two.doc, facts({ kind: 'whole-home' }), deps().d, two.stack)
  const sheet = sheetOf(two.fakeDoc)
  assert.equal(sheet.querySelector('.fp-field-label')!.textContent, 'Room name')
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  assert.equal((sheet.querySelector('.fp-finish-name input') as unknown as { value: string }).value, 'Whole home')
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-hint')!), true)
})

test('saving keeps the picture, shows the bytes and, after 20 s, the way out; Back does not drop the save', () => {
  const { fakeDoc, doc, stack, history } = page()
  const finish = openFinishSheet(doc, facts(), deps().d, stack)
  finish.saving('Living room', 'beta-red')
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, 'Saving Living room')
  assert.ok(sheet.querySelector('.fp-finish-hero'))
  assert.equal(sheet.querySelector('.fp-progress-meta')!.textContent, 'Sending to beta-red.')
  finish.progress(3e6, 5e6)
  assert.equal(sheet.querySelector('.fp-progress-meta')!.textContent, 'Sending to beta-red. 3 of 5 MB')
  assert.equal(sheet.querySelector('.fp-progress')!.getAttribute('aria-valuetext'), '3 of 5 MB')
  finish.progress(5e6, 5e6)
  assert.equal(sheet.querySelector('.fp-progress')!.getAttribute('aria-valuetext'), 'Waiting for beta-red to confirm the save.')
  assert.match(sheet.querySelector('.fp-progress-meta')!.textContent, /Waiting for confirmation/)
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, 'Saving Living room')
  assert.equal(sheet.querySelectorAll('.fp-sheet-actions button').length, 0)
  stack.back()
  history.flush()
  assert.equal(finish.open, true, 'the save goes on')
  let home = 0
  finish.slow(() => { home++ })
  assert.equal(sheet.querySelector('.fp-finish-slow')!.textContent, 'Still sending. You can leave this screen and it carries on.')
  assert.deepEqual(buttonsOf(sheet), ['Go to Home'])
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.equal(home, 1)
})

test('each ending says what happened with its own buttons: on this phone, refused, too large and no copy kept', () => {
  const ended = (ending: Parameters<ReturnType<typeof openFinishSheet>['ended']>[0]) => {
    const { fakeDoc, doc, stack } = page()
    const finish = openFinishSheet(doc, facts(), deps().d, stack)
    finish.saving('Living room', 'beta-red')
    finish.ended(ending)
    return sheetOf(fakeDoc)
  }
  let opened = 0
  let sheet = ended({ kind: 'offline', name: 'Living room', server: 'beta-red', signIn: false, open: () => { opened++ } })
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, 'Saved on this phone')
  assert.equal(sheet.querySelector('.fp-finish-state-line')!.textContent, "It goes to beta-red when you're back online.")
  assert.deepEqual(buttonsOf(sheet), ['Open Living room'])

  const hold = 'Original server or account unknown. This scan stays on this device.'
  sheet = ended({ kind: 'offline', name: 'Living room', server: 'beta-red', signIn: false, hold, open: () => {} })
  assert.equal(sheet.querySelector('.fp-finish-state-line')!.textContent, hold)

  sheet = ended({ kind: 'refused', server: 'beta-red', tooBig: false, details: 'the server did not take it (500)', tryAgain: () => {}, scans: () => {} })
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, "beta-red didn't take the scan")
  assert.deepEqual(buttonsOf(sheet), ['Try again', 'Scans on this phone', 'Details'])
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-details')!), true)
  sheet.querySelectorAll('.fp-sheet-actions button')[2]!.click()
  assert.equal(hiddenOf(sheet.querySelector('.fp-finish-details')!), false)
  assert.equal(sheet.querySelector('.fp-finish-details')!.textContent, 'the server did not take it (500)')

  sheet = ended({ kind: 'refused', server: 'beta-red', tooBig: true, details: null, tryAgain: () => {}, scans: () => {} })
  assert.equal(sheet.querySelector('.fp-finish-state-line')!.textContent, "beta-red can't take a scan this size. It's kept on this phone, where you can delete it.")
  assert.deepEqual(buttonsOf(sheet), ['Scans on this phone'])

  sheet = ended({ kind: 'no-copy', server: 'beta-red', tryAgain: () => {}, keepOpen: () => {} })
  assert.equal(sheet.querySelector('.fp-finish-state-line')!.textContent, 'The scan stays open, because ending it would lose its 3D dots.')
  assert.deepEqual(buttonsOf(sheet), ['Try again', 'Keep the scan open'])
  assert.equal(opened, 0)
})

// ── Scans on this phone ──────────────────────────────────────────────────────────────────────────────────────────────

const row = (over: Partial<ScanOutboxRecord>): ScanOutboxRecord => ({
  localId: 'scan-1',
  filename: 'room-scan.glb',
  createdAt: new Date(2026, 11, 15, 21, 20).getTime(),
  updatedAt: 0,
  sizeBytes: 5e6,
  objectIds: [],
  scanKey: 'entry-1',
  autoSaved: false,
  uploadKey: 'k',
  state: 'queued',
  attempts: 1,
  nextAttemptAt: 0,
  reason: null,
  serverFilename: null,
  syncedAt: null,
  ...over,
})

test("a waiting scan's state is said in the design's words", () => {
  assert.equal(outboxRowState(row({ reason: 'the server did not take it (500)' }), 'beta-red'), 'Waiting to send. beta-red refused it (500).')
  assert.equal(outboxRowState(row({ state: 'failed', reason: 'the server refused it (422)' }), 'beta-red'), 'Waiting to send. beta-red refused it (422).')
  assert.equal(outboxRowState(row({ reason: 'waiting for a connection' }), 'beta-red'), 'Waiting to send.')
  assert.equal(outboxRowState(row({ state: 'failed', reason: 'too large to send: 300 MB' }), 'beta-red'), 'Too large to send.')
  for (const reason of ['Return to the original Scan server and account to send this scan.', 'Original server or account unknown. This scan stays on this device.']) {
    assert.equal(outboxRowState(row({ reason }), 'beta-red'), reason)
  }
  assert.equal(outboxRowState(row({ state: 'uploading' }), 'beta-red'), 'Sending.')
  assert.deepEqual(waitingRows([row({ localId: 'a', createdAt: 1 }), row({ localId: 'b', createdAt: 2 }), row({ localId: 'c', state: 'synced' })]).map((r) => r.localId), ['b', 'a'])
})

test('Home counts a scan with no server and account as staying on this phone, never as waiting to send', () => {
  const home = { server: 'https://home.example', subject: null }
  for (const state of ['local', 'queued', 'uploading', 'failed'] as const) {
    assert.equal(rowGoesLater(row({ state, destination: home })), true, state)
    assert.equal(rowGoesLater(row({ state, reason: 'Original server or account unknown. This scan stays on this device.' })), false, state)
  }
  assert.equal(rowGoesLater(row({ state: 'synced', destination: home })), false)
  assert.deepEqual(waitingRows([row({ localId: 'kept' }), row({ localId: 'bound', destination: home })]).map((r) => r.localId).sort(), ['bound', 'kept'], 'this page still lists both')
})

test('a save the server answered and refused ends on A17e; one waiting for a connection, a sign-in or an answer on A17d', () => {
  for (const reason of ['the server did not take it (500)', 'the server refused it (422)', 'too large for the server (it takes up to 512 MB)', 'too large to send: 600 MB']) {
    assert.equal(rowRefused(row({ reason })), true, reason)
  }
  assert.equal(rowRefused(row({ state: 'failed', reason: 'gave up after 8 tries: could not reach the server' })), true, 'a scan the outbox gave up on')
  for (const reason of [null, 'waiting for a connection', 'the server wants a sign-in', 'could not reach the server', 'the app stopped while sending it']) {
    assert.equal(rowRefused(row({ reason })), false, String(reason))
  }
  assert.equal(rowRefused(row({ state: 'uploading', reason: 'the server did not take it (500)' })), false, 'being sent again')
  assert.equal(rowTooLarge(row({ reason: 'too large for the server (it takes up to 512 MB)' })), true)
  assert.equal(rowTooLarge(row({ reason: 'the server refused it (413)' })), false, 'the outbox names a 413 itself')
})

test('Scans on this phone lists each waiting scan with Try again and Delete, and Delete asks first', async () => {
  const { fakeDoc, doc, stack } = page()
  const rows = [row({ reason: 'the server did not take it (500)' })]
  const retried: string[] = []
  const removed: string[] = []
  let listener = () => {}
  openScansOnPhone(doc, {
    list: async () => rows,
    retry: async (id) => { retried.push(id); return true },
    remove: async (id) => { removed.push(id); rows.splice(0); return 'removed' },
    subscribe: (l) => { listener = l; return () => {} },
    nameOf: async () => 'Living room',
    server: () => 'beta-red',
    now: () => new Date(2026, 11, 15, 23, 0).getTime(),
    back: 'Back',
  }, stack)
  await settle()
  const pageEl = fakeDoc.body.querySelector('.fp-outbox')!
  assert.equal(pageEl.querySelector('.fp-page-title')!.textContent, 'Scans on this phone')
  assert.equal(pageEl.querySelector('.fp-row-title')!.textContent, 'Living room, today at 21:20')
  assert.equal(pageEl.querySelector('.fp-row-meta')!.textContent, 'Waiting to send. beta-red refused it (500).')
  const [again, del] = pageEl.querySelectorAll('.fp-outbox-acts button')
  again!.click()
  await settle()
  assert.deepEqual(retried, ['scan-1'])
  del!.click()
  const confirm = fakeDoc.body.querySelector('dialog.fp-confirm')!
  assert.equal(confirm.querySelector('.fp-sheet-title')!.textContent, 'Delete this scan?')
  assert.deepEqual(texts(confirm.querySelectorAll('.fp-btn-label')), ['Delete', 'Keep it'])
  confirm.querySelectorAll('button')[0]!.click()
  await settle()
  assert.deepEqual(removed, ['scan-1'])
  listener()
  await settle()
  assert.equal(pageEl.querySelector('.fp-outbox-none')!.textContent, 'No scan is kept on this phone.')
})

test('a pose-only headset preview describes the path and preserves the choice to keep it', () => {
  const { fakeDoc, doc, stack } = page()
  const finish = openFinishSheet(doc, facts({ headset: true, pathOnly: true, things: 0, photosSent: 0, frameShifts: 1 }), deps().d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.match(sheet.textContent, /Only the headset path/)
  assert.match(sheet.textContent, /path may have gaps/)
  assert.deepEqual(buttonsOf(sheet), ['Save preview', 'Keep scanning', 'Discard scan'])
  finish.ended({ kind: 'kept-model', name: 'Preview', open: () => {} })
  assert.match(sheet.textContent, /Saved on this headset/)
  assert.doesNotMatch(sheet.textContent, /phone|saved model/i)
})

test('Finish suggests an alternate camera angle, still allows saving, and leaves object scans alone', () => {
  for (const kind of ['room', 'object'] as const) {
    const { fakeDoc, doc, stack } = page()
    const photos = { next: 'side' as const, count: { down: 2, up: 2, level: 8 } }
    openFinishSheet(doc, facts({ ready: true, kind, photos, headset: true }), deps().d, stack)
    const sheet = sheetOf(fakeDoc)
    const title = sheet.querySelector('.fp-sheet-title')!.textContent
    if (kind === 'object') assert.doesNotMatch(title, /sideways|floor|ceiling|Looks complete/)
    else {
      assert.match(title, /sideways/)
      assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
    }
  }
})

test('a blurry or head-on pass offers another angle without blocking Save', () => {
  for (const next of ['steady', 'landmark'] as const) {
    const { fakeDoc, doc, stack } = page()
    const photos = { next, count: { down: 1, up: 1, level: 1 } }
    openFinishSheet(doc, facts({ ready: true, photos }), deps().d, stack)
    const sheet = sheetOf(fakeDoc)
    const title = sheet.querySelector('.fp-sheet-title')!.textContent
    assert.match(title, next === 'steady' ? /Pause.*turn slowly/ : /side wall.*corner/)
    assert.match(title, /Or save as it is/)
    assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  }
})

test('Finish explains a short object baseline without blocking save or asking for smaller steps', () => {
  const { fakeDoc, doc, stack } = page()
  const photos = { next: 'arc' as const, object: true, count: { down: 0, up: 0, level: 1 },
    arc: { views: 7, complete: false, retry: false, resample: true, correction: 'wider' as const } }
  openFinishSheet(doc, facts({ ready: true, kind: 'object', photos }), deps().d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.match(sheet.querySelector('.fp-sheet-title')!.textContent, /farther sideways.*save as it is/)
  assert.deepEqual(buttonsOf(sheet), ['Save object', 'Keep scanning', 'Discard scan'])
})

test('the optional furniture edge pass never blocks Finish', () => {
  const { fakeDoc, doc, stack } = page()
  const photos = { next: 'shallow' as const, count: { down: 2, up: 2, level: 8 } }
  openFinishSheet(doc, facts({ ready: true, photos }), deps().d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.match(sheet.querySelector('.fp-sheet-title')!.textContent, /Tilt down slightly.*save as it is/)
  assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
})

test('Finish reports the actual sync state, keeps the draft name and returns to floor placement', async () => {
  const { doc, fakeDoc, stack } = page()
  const events: string[] = []
  const { d, saved } = deps({
    sync: { status: () => 'unchecked', place: name => events.push(name) },
    closed: () => events.push('closed'),
  })
  openFinishSheet(doc, facts({ roomName: 'Kitchen' }), d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-finish-sync-heading')!.textContent, 'Floor marks unverified')
  sheet.querySelector('.fp-finish-sync button')!.click()
  await settle()
  assert.deepEqual(events, ['closed', 'Kitchen'])
  assert.deepEqual(saved, [])
})

test('Finish catches a sync loss even between a refresh and the save press, without blocking a solo save', () => {
  const { doc, fakeDoc, stack } = page()
  let ready = true
  const { d, saved } = deps({ sync: { status: () => ready ? 'ready' : 'missing' } })
  openFinishSheet(doc, facts({ roomName: 'Office' }), d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelector('.fp-finish-sync-heading')!.textContent, 'Sync point ready')
  ready = false
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.equal(sheet.querySelector('.fp-finish-sync-heading')!.textContent, 'No sync point')
  assert.equal(saved.length, 0)
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.equal(saved.length, 1)
})

test('Finish explicitly labels an unaligned save and carries the reviewed intent only when ready', () => {
  for (const status of ['ready', 'lost', 'unchecked', 'missing'] as const) {
    const { doc, fakeDoc, stack } = page()
    const { d, saved } = deps({ sync: { status: () => status } })
    openFinishSheet(doc, facts({ roomName: 'Kitchen' }), d, stack)
    const sheet = sheetOf(fakeDoc)
    const save = sheet.querySelectorAll('.fp-sheet-actions button')[0]!
    assert.equal(save.textContent, status === 'ready' ? 'Save with sync point' : 'Save without sync')
    save.click()
    assert.deepEqual(saved, [{ name: 'Kitchen', ...(status === 'ready' ? { includeSync: true } : {}) }])
  }
})

test('Finish points to a measured photo gap, keeps Save available and prioritizes a tracking loss', () => {
  const photos = { next: 'surface' as const, count: { up: 2, down: 2, level: 8 },
    framingHint: 'Aim up at the ceiling. Overlap the edge.' }
  for (const lost of [false, true]) {
    const { fakeDoc, doc, stack } = page()
    openFinishSheet(doc, facts({ ready: !lost, photos, guidanceCodes: lost ? ['tracking-lost'] : [] }), deps().d, stack)
    const sheet = sheetOf(fakeDoc)
    const title = sheet.querySelector('.fp-sheet-title')!.textContent
    assert.match(title, lost ? /Hold still.*tracking/ : /Aim up at the ceiling/)
    assert.doesNotMatch(title, /Looks complete/)
    assert.deepEqual(buttonsOf(sheet), ['Save room', 'Keep scanning', 'Discard scan'])
  }
})

test('fast motion alone does not claim a tracking reset or an unseen floor', () => {
  const { fakeDoc, doc, stack } = page()
  openFinishSheet(doc, facts({ ready: false, frameShifts: 0, guidanceCodes: ['fast-motion'] }), deps().d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.equal(sheet.querySelectorAll('.fp-finish-trouble').length, 0)
  assert.match(sheet.querySelector('.fp-sheet-title')!.textContent, /more slowly/)
  assert.match(verdictLine(false, 1, 1000, ['no-uploaded-keyframe']), /connection/)
  assert.match(verdictLine(false, 1, 1000, ['tracking-interrupted']), /walls line up/)
  assert.doesNotMatch(verdictLine(false, 1, 1000, []), /floor/)
})

test('Keep scanning and Back hand over the name typed on Finish; a name still suggested is not kept', async () => {
  const drafts: unknown[] = []
  const { d } = deps({ closed: (draft) => drafts.push(draft) })
  const keepScanning = (fakeDoc: FakeDocument) => sheetOf(fakeDoc).querySelectorAll('.fp-sheet-actions button')[1]!.click()

  const one = page()
  openFinishSheet(one.doc, facts(), d, one.stack)
  assert.equal((sheetOf(one.fakeDoc).querySelector('.fp-finish-name input') as unknown as { value: string }).value, 'Living room')
  keepScanning(one.fakeDoc)
  assert.deepEqual(drafts, [{ name: null }], 'the suggested name stays a suggestion')

  const two = page()
  openFinishSheet(two.doc, facts(), d, two.stack)
  const input = sheetOf(two.fakeDoc).querySelector('.fp-finish-name input') as unknown as FakeElement & { value: string }
  input.value = '  Test room '
  input.dispatchEvent(new FakeEvent('input'))
  assert.deepEqual(buttonsOf(sheetOf(two.fakeDoc)), ['Save room', 'Keep scanning', 'Discard scan'])
  keepScanning(two.fakeDoc)
  assert.deepEqual(drafts[1], { name: 'Test room' })

  // A name the walk already had (Scan again, or the draft itself) is kept as it is. Back hands it over too.
  const three = page()
  openFinishSheet(three.doc, facts({ roomName: 'Test room' }), d, three.stack)
  // Back asks the sheet first, then takes its entry off the history.
  three.stack.back()
  three.history.flush()
  await settle()
  three.history.flush()
  assert.deepEqual(drafts[2], { name: 'Test room' })
})

test("the walk keeps the Finish sheet's name and Place when it closes without a save", () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /closed: \(draft\) => \{\s*if \(finishSheet === sheet\) finishSheet = null\s*(\/\/[^\n]*\s*)?if \(!endingScan && draft\) finishDraft = \{ name: draft\.name, place \}/)
  // The next Finish reads it back: the place picked with Change and the name unless it was still a suggestion.
  assert.match(main, /let place = finishDraft \? finishDraft\.place : selectedProject/)
  assert.match(main, /roomName: finishDraft\?\.name \?\? walkRoomName,/)
})

test('an offline room without usable geometry offers a partial save and a way back to scanning', () => {
  const { fakeDoc, doc, stack } = page()
  const { d, saved } = deps()
  const finish = openFinishSheet(doc, facts({ partialRoom: true, ready: true, things: 0, server: null, photosSent: 0 }), d, stack)
  const sheet = sheetOf(fakeDoc)
  assert.match(sheet.textContent, /Move around the room/)
  assert.deepEqual(buttonsOf(sheet), ['Save partial scan', 'Keep scanning', 'Discard scan'])
  sheet.querySelectorAll('.fp-sheet-actions button')[0]!.click()
  assert.equal((saved[0] as { partialRoom?: boolean }).partialRoom, true)
  finish.ended({ kind: 'kept-model', partialRoom: true, name: 'Hall', open: () => {} })
  assert.match(sheet.textContent, /Partial scan saved/)
  assert.doesNotMatch(sheet.textContent, /saved model/i)
})
